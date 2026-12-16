import { Deferred, Effect, Match, Option, Schema } from "effect"
import { MediaAction } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import {
	CaptureFailed,
	type Frame,
	openWindowAnswer,
	type Page,
	PageEvent,
	type PageHandlers,
	type PageHistory,
	PageId,
	type PageMessage,
	ScriptFailed,
	type View,
	ViewFailed,
} from "@bark/engine"
import {
	type AgentFields,
	events,
	Event,
	PAGE_CHANNELS,
	type PageTransportDefinition,
	RequestFailed,
	type ViewCommand,
} from "./transport.ts"
import type { SiteZooms } from "./zoom.ts"
import { sessionAction } from "./media.ts"

/** Chromium's `ERR_FAILED` and `ERR_ABORTED`, as `PageEvent.LoadFailed` names a failure. */
const FAILED = -2
const ABORTED = -3

const decodeMediaAction = Schema.decodeUnknownOption(MediaAction)
const decodeSeconds = Schema.decodeUnknownOption(Schema.Finite)

/** What the browser's own UI tells the shell. */
const UI_CHANNELS: ReadonlySet<string> = new Set([Channel.command, Channel.ready, Channel.sync])

/** What marks an entry's `state` as a page this host kept, and not another engine's own. */
const KEPT = "portable:"

/** The history with the entry the page is on named `title`. */
const retitled = (history: PageHistory, title: string): PageHistory => {
	const entry = history.entries[history.index]
	return entry === undefined || entry.title === title
		? history
		: { ...history, entries: history.entries.with(history.index, { url: entry.url, title }) }
}

/** The history with the page at `url` on entry `index`. An entry that was that address keeps its title. */
const placed = (history: PageHistory, index: number, url: string): PageHistory => {
	const entries = [...history.entries]
	const before = entries[index]
	entries[index] = before?.url === url ? { url, title: before.title } : { url, title: "" }
	return { entries, index }
}

/**
 * The history once the page is at `url`, having got there as its host says (`step` in `transport.ts`). A
 * move the history has no entry for, which is the host's list knowing more than this one, stops at its end.
 */
const stepped = (
	history: PageHistory,
	url: string,
	entry: "Push" | "Replace" | "Move",
	by: number,
): PageHistory => {
	const { entries, index } = history
	const pushed = () => ({ entries: [...entries.slice(0, index + 1), { url, title: "" }], index: index + 1 })
	if (entries.length === 0 || index < 0) return pushed()
	return Match.value(entry).pipe(
		Match.when("Push", pushed),
		Match.when("Replace", () => placed(history, index, url)),
		Match.when("Move", () => placed(history, Math.min(Math.max(index + by, 0), entries.length - 1), url)),
		Match.exhaustive,
	)
}

/**
 * Who draws a view: the engine, for a page (`PageTransport`), or the chrome, for the browser's own UI,
 * which asks nothing of a page and keeps none.
 */
export type ViewHost = Pick<PageTransportDefinition, "request" | "keepsPages" | "drive"> & {
	readonly uiDevTools?: boolean
	readonly send: (command: ViewCommand) => void
}

export const makeView = (
	transport: ViewHost,
	id: number,
	profile: string | null,
	deliver: (channel: string, message: PageMessage) => void,
	forget: () => void,
	/** The zoom of each site in the page's profile, for a host whose zoom is the view's (`zoom.ts`). */
	zooms?: SiteZooms,
) => {
	const bus = events<PageEvent>()
	const ready = Deferred.makeUnsafe<void, ViewFailed>()
	/** What waits for the host to have the view: what is said of it, in order. */
	const queued: Array<() => void> = []
	let created = false
	let creationFailed = false
	const disposed = Deferred.makeUnsafe<never, ViewFailed>()
	let closed = false
	let loading = false
	let muted = false
	let audible = false
	/** An element of the page is full screen, as its host last said (`FullScreen`). */
	let fullScreen = false
	let zoom = 1
	/** The size of the pages this view shows that are no site's (`zoom.ts`), each made so here alone. */
	let own = 1
	let title = ""
	let url = ""
	/** The process the page renders in, as its host last said (`Commit`). */
	let pid: number | undefined
	let handlers: PageHandlers = {}
	let history: PageHistory = { entries: [], index: -1 }
	/** `history` as its owner reads it, and the `history` that was made from. */
	let told: { readonly of: PageHistory; readonly as: PageHistory } | undefined
	let target: number | undefined
	/** The shell sent the page somewhere, and its host has not started a load for it yet. */
	let asked = false
	let findId = 0
	let loaded = Deferred.makeUnsafe<void>()
	/** Does `say` once the host has the view, or now if it has; nothing once it is gone. */
	const later = (say: () => void) => {
		if (closed || creationFailed) return
		if (created) say()
		else queued.push(say)
	}
	const send = (command: ViewCommand) => later(() => transport.send(command))
	/**
	 * Makes the page as large as its site is kept: it came to another site, or the site was resized. A page
	 * that is no site's is as large as this view last made one.
	 */
	const resize = () => {
		if (zooms === undefined) return
		const kept = zooms.of(url) ?? own
		if (kept === zoom) return
		zoom = kept
		send({ op: "zoom", id, value: kept })
	}
	const settled = () => {
		loading = false
		asked = false
		Deferred.doneUnsafe(loaded, Effect.void)
		bus.emit(PageEvent.StoppedLoading())
	}
	const close = () => {
		if (closed) return
		closed = true
		loading = false
		Deferred.doneUnsafe(disposed, Effect.fail(new ViewFailed({ cause: "Page closed" })))
		queued.length = 0
		Deferred.doneUnsafe(ready, Effect.fail(new ViewFailed({ cause: "Closed before ready" })))
		Deferred.doneUnsafe(loaded, Effect.void)
		transport.send({ op: "dispose", id })
		driver?.close()
		forget()
		bus.end(PageEvent.Destroyed())
	}
	const navigate = (next: string, index?: number, state?: string) => {
		if (closed || creationFailed) return
		Deferred.doneUnsafe(loaded, Effect.void)
		loaded = Deferred.makeUnsafe()
		target = index
		loading = true
		asked = true
		send({
			op: "navigate",
			id,
			url: next,
			offset: index === undefined ? undefined : index - history.index,
			...(state !== undefined && { state }),
		})
	}
	const travel = (index: number, state?: string) => {
		const entry = history.entries[index]
		if (entry) navigate(entry.url, index, state)
	}
	/**
	 * The history with what the host keeps of this page on the entry it shows, for a host that does: a
	 * token only, since the page's scroll and form stay with the host (`keepsPages`).
	 */
	const readHistory = (): PageHistory => {
		if (transport.keepsPages !== true || profile === null) return history
		if (told?.of !== history)
			told = {
				of: history,
				as: {
					index: history.index,
					entries: history.entries.map((entry, at) =>
						at === history.index ? { ...entry, state: KEPT + id } : entry,
					),
				},
			}
		return told.as
	}
	// Even a query issued in the same tick as create must wait for the native handle.
	const request = (payload: Parameters<ViewHost["request"]>[0]) =>
		Deferred.await(ready).pipe(
			Effect.andThen(() =>
				closed
					? Deferred.await(disposed)
					: Effect.raceFirst(transport.request(payload), Deferred.await(disposed)),
			),
		)
	/** With `gesture`, as if the person had clicked, waiting for the promise the expression may give. */
	const run = (code: string, world?: number, gesture?: boolean) =>
		request({
			op: "script",
			id,
			code: gesture === true ? code.trim().replace(/;+$/, "") : code,
			world,
			...(gesture === true && { gesture }),
		}).pipe(Effect.mapError((cause) => new ScriptFailed({ cause })))
	/** Bytes the host sent as base64, or none when it sent nothing (a page that shows nothing). */
	const bytesOf = (value: unknown) =>
		typeof value === "string" && value !== ""
			? Option.some(new Uint8Array(Buffer.from(value, "base64")))
			: Option.none()
	const capture = (maxWidth?: number) =>
		request({ op: "capture", id, maxWidth }).pipe(
			Effect.mapError((cause) => new CaptureFailed({ cause })),
			Effect.map(bytesOf),
		)
	/** A request of agent control's (`Agent.swift`), once the page's host has it. */
	const agent = (fields: AgentFields) =>
		request({ ...fields, op: "agent", id }).pipe(
			// A page that closed, or never was, answers nothing.
			Effect.catchTag("ViewFailed", ({ cause }) => Effect.fail(new RequestFailed({ cause }))),
		)
	/** What drives the page for agent control, on a host that can; never the browser's own UI. */
	const driver =
		profile === null
			? undefined
			: transport.drive?.(id, agent, () => send({ op: "agent", id, action: "watch", value: false }))
	const frame: Frame = {
		url: () => url,
		isDestroyed: () => closed,
		run: (code, userGesture) => run(code, undefined, userGesture),
		domReady: Effect.suspend(() => Deferred.await(loaded)),
	}
	const page: Page = {
		id: PageId.make(id),
		events: bus.stream,
		handle: (next) => {
			handlers = next
		},
		url: frame.url,
		title: () => title,
		isDestroyed: frame.isDestroyed,
		isLoading: () => loading,
		isAudible: () => audible,
		processId: () => pid,
		isMuted: () => muted,
		setMuted: (value) => {
			muted = value
			send({ op: "mute", id, value })
		},
		zoom: () => zoom,
		setZoom: (value) => {
			zoom = value
			send({ op: "zoom", id, value })
			if (zooms?.site(url) === undefined) own = value
			else zooms.set(url, value)
		},
		load: navigate,
		loadAndWait: (next) =>
			Effect.suspend(() => {
				navigate(next)
				return Deferred.await(loaded)
			}),
		history: readHistory,
		restore: (saved) => {
			// Another page's entries, with what its host kept of it: the token goes back to the host, and
			// this page's own entries carry none until it is read.
			const kept = saved.entries[saved.index]?.state
			history = { index: saved.index, entries: saved.entries.map(({ url, title }) => ({ url, title })) }
			travel(saved.index, kept?.startsWith(KEPT) === true ? kept.slice(KEPT.length) : undefined)
		},
		forgetHistory: () => {
			history = { entries: [{ url, title }], index: 0 }
			target = undefined
		},
		canGoBack: () => history.index > 0,
		canGoForward: () => history.index + 1 < history.entries.length,
		goBack: () => travel(history.index - 1),
		goForward: () => travel(history.index + 1),
		reload: () => {
			target = history.index >= 0 ? history.index : undefined
			send({ op: "reload", id })
		},
		reloadIgnoringCache: () => {
			target = history.index >= 0 ? history.index : undefined
			send({ op: "reload", id, fromOrigin: true })
		},
		forceReload: () => navigate(url, history.index),
		focus: () => send({ op: "focus", id }),
		close,
		// A web page hears only the media player's buttons and seeks, which its host runs in it
		// (`media-page.ts`).
		send: (channel, payload) => {
			if (profile === null) return send({ op: "message", id, channel, payload })
			if (channel === Channel.mediaAction)
				Option.map(decodeMediaAction(payload), (action) =>
					send({ op: "mediaAction", id, value: sessionAction(action) }),
				)
			if (channel === Channel.mediaSeek)
				Option.map(decodeSeconds(payload), (value) => send({ op: "mediaSeek", id, value }))
		},
		find: (text, forward) => {
			findId++
			send({ op: "find", id, text, backwards: !forward, request: findId })
			return findId
		},
		stopFinding: (selection) => send({ op: "stopFind", id, clear: selection === "Clear" }),
		print: () => send({ op: "print", id }),
		frames: () => (closed ? [] : [frame]),
		run: frame.run,
		runIsolated: (world, code) => run(code, world),
		capture: capture(),
		snapshot: capture,
		devTools: driver === undefined ? Option.none() : Option.some(driver.devTools),
		// The engine's own inspector, where its host has one (`Transport.features`). Whether it is open is
		// the inspector's to know: it closes itself.
		isDevToolsOpen: () => false,
		openDevTools: () => {
			if (profile !== null || transport.uiDevTools) send({ op: "devtools", id })
		},
		inspectElement: () => {
			if (profile !== null) send({ op: "devtools", id })
		},
		// Native page tools outside the portable host's current capabilities.
		setBackgroundThrottling: () => {},
		copyImageAt: () => {},
		replaceMisspelling: () => {},
		learnSpelling: () => {},
		// The host draws the file's own icon under the pointer, so the picture is not sent.
		startDrag: (file) => {
			if (!closed) transport.send({ op: "dragFile", id, value: file })
		},
		invalidate: () => {},
	}
	const view: View = {
		page,
		ready: Deferred.await(ready),
		setBounds: (rect) => send({ op: "bounds", id, rect }),
		setVisible: (value) => send({ op: "visible", id, value }),
		setBorderRadius: (value) => send({ op: "radius", id, value }),
		setBackgroundColor: (value) => send({ op: "background", id, value }),
		// The browser's own UI is no page's: its colour is the theme's.
		captureTop: (height) =>
			profile === null
				? Effect.succeedNone
				: request({ op: "captureTop", id, height }).pipe(
						Effect.mapError((cause) => new CaptureFailed({ cause })),
						Effect.map(bytesOf),
					),
	}
	const receive = (event: Event) => {
		if (closed || creationFailed) return
		Event.match(event, {
			Ready: () => {
				if (created) return
				created = true
				for (const say of queued.splice(0)) say()
				Deferred.doneUnsafe(ready, Effect.void)
			},
			Start: () => {
				loading = true
				asked = false
				bus.emit(PageEvent.StartedNavigation({ mainFrame: true, sameDocument: false }))
				bus.emit(PageEvent.StartedLoading())
			},
			// Where the shell sent the page is where it is. Anywhere else it went itself, and its host says
			// how; one that cannot say went to a new entry.
			Commit: (event) => {
				url = event.url
				if (event.pid !== undefined) pid = event.pid
				title = ""
				history =
					target === undefined
						? stepped(history, url, event.entry ?? "Push", event.by ?? 0)
						: placed(history, target, url)
				target = undefined
				resize()
				bus.emit(PageEvent.Navigated({ url }))
			},
			InPage: (event) => {
				if (!url) return
				// Where the shell sent the page was in the document it is on (a fragment, or Back or Forward
				// to an entry of the document's): the load ends here, as no other follows it.
				const arrived = asked
				if (event.entry === undefined) {
					// A host that cannot say how: the address was rewritten where the page is.
					if (url === event.url || (loading && !arrived)) return
					url = event.url
					history = retitled(placed(history, history.index, url), title)
					bus.emit(PageEvent.NavigatedInPage({ url, mainFrame: true, replace: true }))
				} else {
					url = event.url
					const travelled = target !== undefined && event.entry === "Move"
					history =
						travelled && target !== undefined
							? placed(history, target, url)
							: stepped(history, url, event.entry, event.by ?? 0)
					// A new entry of the document's is named as the document is, until it says otherwise.
					if (event.entry !== "Move") history = retitled(history, title)
					bus.emit(
						PageEvent.NavigatedInPage({
							url,
							mainFrame: true,
							replace: event.entry === "Replace",
						}),
					)
				}
				if (arrived) {
					target = undefined
					settled()
				}
			},
			// No icon is said too, so the tab does not keep the one of the page it left.
			Favicon: ({ icon }) => {
				if (profile !== null)
					bus.emit(PageEvent.FaviconsChanged({ favicons: icon === "" ? [] : [icon] }))
			},
			Title: (event) => {
				title = event.title
				history = retitled(history, title)
				bus.emit(PageEvent.TitleChanged({ title, explicit: true }))
			},
			Finish: () => {
				bus.emit(PageEvent.FrameNavigated({ mainFrame: true, url, frame }))
				bus.emit(PageEvent.DomReady())
				bus.emit(PageEvent.FinishedLoad())
				settled()
			},
			Failed: (event) => {
				if (!created) {
					creationFailed = true
					queued.length = 0
					Deferred.doneUnsafe(ready, Effect.fail(new ViewFailed({ cause: event.message })))
				}
				target = undefined
				bus.emit(
					PageEvent.LoadFailed({
						mainFrame: true,
						code: event.code ?? FAILED,
						description: event.message,
						aborted: event.code === ABORTED,
					}),
				)
				settled()
			},
			Crash: () => {
				pid = undefined
				if (audible) {
					audible = false
					bus.emit(PageEvent.AudioChanged({ audible }))
				}
				if (fullScreen) {
					fullScreen = false
					bus.emit(PageEvent.LeftFullScreen())
				}
				bus.emit(PageEvent.RendererGone({ crashed: true }))
				settled()
			},
			Focus: () => bus.emit(PageEvent.Focused()),
			// The page stays where it is. Its owner opens a tab for the link, or lets it be a window, which
			// the host then opens: the host opened nothing for a link it asked about.
			Open: (event) => {
				if (
					profile !== null &&
					openWindowAnswer(handlers, event.url, event.disposition ?? "ForegroundTab") === "Allow"
				)
					send({ op: "popup", id, url: event.url })
			},
			Audio: (event) => {
				if (profile === null || audible === event.audible) return
				audible = event.audible
				bus.emit(PageEvent.AudioChanged({ audible }))
			},
			// A host that could not count says only whether the text is there.
			Found: (event) =>
				bus.emit(
					PageEvent.FoundInPage(
						event.found && event.matches !== undefined && event.active !== undefined
							? { requestId: event.request, active: event.active, matches: event.matches }
							: {
									requestId: event.request,
									active: 0,
									matches: Number(event.found),
									uncounted: true,
								},
					),
				),
			// The host drops a page's media report from any frame but its main one in the page adapter.
			Message: (event) => {
				if ((profile === null ? UI_CHANNELS : PAGE_CHANNELS).has(event.channel))
					deliver(event.channel, {
						page,
						fromMainFrame: true,
						fromUiDocument: profile === null,
						payload: event.payload,
					})
			},
			Close: close,
			Key: () => {},
			Size: () => {},
			/**
			 * An element of the page went full screen, or came back, on a host whose engine leaves the page's
			 * place to the shell (Chromium's): the browser fills the window with the page, and puts it back.
			 * WebKit shows its element in a window of its own, and says nothing.
			 */
			FullScreen: (event) => {
				if (profile === null || fullScreen === event.value) return
				fullScreen = event.value
				bus.emit(fullScreen ? PageEvent.EnteredFullScreen() : PageEvent.LeftFullScreen())
			},
			Maximized: () => {},
			Resource: () => {},
			Result: () => {},
			Shortcut: () => {},
			// What it runs is the session's (`page-menu.ts`).
			MenuItem: () => {},
			// A download is its profile's session's, whichever page it came from (`downloads.ts`).
			// What a page asks its session or the browser is answered where those are known (`platform.ts`).
			SignIn: () => {},
			Certificate: () => {},
			External: () => {},
			Permission: () => {},
			Navigating: () => {},
			CookiesChanged: () => {},
			// A window's and the app's, which `platform.ts` hears.
			Minimized: () => {},
			Resigned: () => {},
			Download: () => {},
			DownloadProgress: () => {},
			DownloadDone: () => {},
			// The page has the key already: WebKit cannot hold it back for the handler, as Chromium can.
			KeyDown: ({ key }) => {
				if (profile !== null) handlers.keyDown?.(key)
			},
			// A dialog that waits for an agent is the driver's to tell of (`devtools.ts`).
			Dialog: (event) => driver?.receive(event),
			DialogClosed: (event) => driver?.receive(event),
			// A page that speaks the protocol itself tells its driver its events (`chromium/devtools.ts`).
			Protocol: (event) => driver?.receive(event),
			// An agent's script's page, which `automation.ts` hears.
			Call: () => {},
			Console: () => {},
		})
	}
	return {
		view,
		receive,
		resize,
		/** Does `say` once the host has the view (the UI's query, on the chrome's line). */
		later,
		agent,
	}
}
