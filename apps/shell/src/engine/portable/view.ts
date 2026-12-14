import { Deferred, Effect, Option } from "effect"
import { Channel } from "@bark/protocol/channels"
import {
	CaptureFailed,
	type Frame,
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
import { events, type Command, Event, type Transport } from "./transport.ts"

export const makeView = (
	transport: Transport,
	id: number,
	profile: string | null,
	deliver: (channel: string, message: PageMessage) => void,
	forget: () => void,
) => {
	const bus = events<PageEvent>()
	const ready = Deferred.makeUnsafe<void, ViewFailed>()
	const queued: Command[] = []
	let created = false
	let creationFailed = false
	const disposed = Deferred.makeUnsafe<never, ViewFailed>()
	let closed = false
	let loading = false
	let muted = false
	let zoom = 1
	let title = ""
	let url = ""
	let handlers: PageHandlers = {}
	let history: PageHistory = { entries: [], index: -1 }
	let pending: { index: number | undefined } | undefined
	let findId = 0
	let loaded = Deferred.makeUnsafe<void>()
	const send = (command: Command) => {
		if (closed || creationFailed) return
		if (created) transport.send(command)
		else queued.push(command)
	}
	const settled = () => {
		loading = false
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
		forget()
		bus.end(PageEvent.Destroyed())
	}
	const navigate = (next: string, index?: number) => {
		if (closed || creationFailed) return
		Deferred.doneUnsafe(loaded, Effect.void)
		loaded = Deferred.makeUnsafe()
		pending = { index }
		loading = true
		send({
			op: "navigate",
			id,
			url: next,
			offset: index === undefined ? undefined : index - history.index,
		})
	}
	const record = (at?: number) => {
		const index = at ?? history.index + 1
		const entries = at === undefined ? history.entries.slice(0, index) : [...history.entries]
		entries[index] = { url, title }
		history = { entries, index }
	}
	const travel = (index: number) => {
		const entry = history.entries[index]
		if (entry) navigate(entry.url, index)
	}
	// Even a query issued in the same tick as create must wait for the native handle.
	const request = (payload: Parameters<Transport["request"]>[0]) =>
		Deferred.await(ready).pipe(
			Effect.andThen(() =>
				closed
					? Deferred.await(disposed)
					: Effect.raceFirst(transport.request(payload), Deferred.await(disposed)),
			),
		)
	const run = (code: string, world?: number) =>
		request({ op: "script", id, code, world }).pipe(
			Effect.mapError((cause) => new ScriptFailed({ cause })),
		)
	const capture = (maxWidth?: number) =>
		request({ op: "capture", id, maxWidth }).pipe(
			Effect.mapError((cause) => new CaptureFailed({ cause })),
			Effect.map((value) =>
				typeof value === "string"
					? Option.some(new Uint8Array(Buffer.from(value, "base64")))
					: Option.none(),
			),
		)
	const frame: Frame = {
		url: () => url,
		isDestroyed: () => closed,
		run: (code) => run(code),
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
		isAudible: () => false,
		isMuted: () => muted,
		setMuted: (value) => {
			muted = value
			send({ op: "mute", id, value })
		},
		zoom: () => zoom,
		setZoom: (value) => {
			zoom = value
			send({ op: "zoom", id, value })
		},
		load: navigate,
		loadAndWait: (next) =>
			Effect.suspend(() => {
				navigate(next)
				return Deferred.await(loaded)
			}),
		history: () => history,
		restore: (saved) => {
			history = saved
			travel(saved.index)
		},
		forgetHistory: () => {
			history = { entries: [{ url, title }], index: 0 }
			pending = undefined
		},
		canGoBack: () => history.index > 0,
		canGoForward: () => history.index + 1 < history.entries.length,
		goBack: () => travel(history.index - 1),
		goForward: () => travel(history.index + 1),
		reload: () => {
			pending = { index: history.index >= 0 ? history.index : undefined }
			send({ op: "reload", id })
		},
		reloadIgnoringCache: () => navigate(url, history.index),
		forceReload: () => navigate(url, history.index),
		focus: () => send({ op: "focus", id }),
		close,
		send: (channel, payload) => {
			if (profile === null) send({ op: "message", id, channel, payload })
		},
		find: (text, forward) => {
			findId++
			send({ op: "find", id, text, backwards: !forward, request: findId })
			return findId
		},
		stopFinding: () => {},
		print: () => send({ op: "print", id }),
		frames: () => (closed ? [] : [frame]),
		run: frame.run,
		runIsolated: (world, code) => run(code, world),
		capture: capture(),
		snapshot: capture,
		devTools: Option.none(),
		// Native page tools outside the portable host's current capabilities.
		setBackgroundThrottling: () => {},
		isDevToolsOpen: () => false,
		openDevTools: () => {},
		inspectElement: () => {},
		copyImageAt: () => {},
		replaceMisspelling: () => {},
		learnSpelling: () => {},
		startDrag: () => {},
		invalidate: () => {},
	}
	const view: View = {
		page,
		ready: Deferred.await(ready),
		setBounds: (rect) => send({ op: "bounds", id, rect }),
		setVisible: (value) => send({ op: "visible", id, value }),
		setBorderRadius: (value) => send({ op: "radius", id, value }),
		setBackgroundColor: (value) => send({ op: "background", id, value }),
		captureTop: () => Effect.succeedNone,
	}
	const receive = (event: Event) => {
		if (closed || creationFailed) return
		Event.match(event, {
			Ready: () => {
				if (created) return
				created = true
				for (const command of queued.splice(0)) transport.send(command)
				Deferred.doneUnsafe(ready, Effect.void)
			},
			Start: () => {
				loading = true
				bus.emit(PageEvent.StartedNavigation({ mainFrame: true, sameDocument: false }))
				bus.emit(PageEvent.StartedLoading())
			},
			Commit: (event) => {
				url = event.url
				title = ""
				record(pending?.index)
				pending = undefined
				bus.emit(PageEvent.Navigated({ url }))
			},
			InPage: ({ url: next, change }) => {
				if (!url || (change === undefined && loading)) return
				const replace = change === undefined || change === "replace"
				if (replace && next === url) return
				url = next
				if (typeof change === "object") {
					const index = history.index + change.offset
					// WebKit can still hold entries that Bark has forgotten.
					if (history.entries[index]?.url === url) history = { ...history, index }
					else record()
				} else record(replace ? history.index : undefined)
				// A burst of changes can advance history again before the shell handles this event.
				bus.emit(PageEvent.NavigatedInPage({ url, mainFrame: true, replace }))
				// Native same-document travel has no Commit or Finish. A push during document
				// load, however, must leave that document's own Finish outstanding.
				if (pending) {
					pending = undefined
					settled()
				}
			},
			Title: (event) => {
				title = event.title
				history = {
					...history,
					entries: history.entries.map((entry, i) =>
						i === history.index ? { url, title } : entry,
					),
				}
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
				pending = undefined
				bus.emit(
					PageEvent.LoadFailed({
						mainFrame: true,
						code: -2,
						description: event.message,
						aborted: false,
					}),
				)
				settled()
			},
			Crash: () => {
				pending = undefined
				bus.emit(PageEvent.RendererGone({ crashed: true }))
				settled()
			},
			Focus: () => bus.emit(PageEvent.Focused()),
			Open: (event) => {
				if (profile !== null) handlers.openWindow?.(event.url, "ForegroundTab")
			},
			Found: (event) =>
				bus.emit(
					PageEvent.FoundInPage({
						requestId: event.request,
						active: Number(event.found),
						matches: Number(event.found),
					}),
				),
			Message: (event) => {
				if (
					profile === null &&
					(event.channel === Channel.command || event.channel === Channel.ready)
				)
					deliver(event.channel, {
						page,
						fromMainFrame: true,
						fromUiDocument: true,
						payload: event.payload,
					})
			},
			Close: close,
			Key: () => {},
			Size: () => {},
			FullScreen: () => {},
			Resource: () => {},
			Result: () => {},
			Shortcut: () => {},
			// The page has the key already: WebKit cannot hold it back for the handler, as Chromium can.
			KeyDown: ({ key }) => {
				if (profile !== null) handlers.keyDown?.(key)
			},
		})
	}
	return { view, receive, loadUi: (url: string) => send({ op: "ui", id, url }) }
}
