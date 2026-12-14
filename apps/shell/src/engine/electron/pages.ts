/**
 * Chromium's pages, by way of Electron's `WebContents`: each is wrapped once as the engine's `Page`, its
 * events as a stream and its handlers kept for the listeners Electron calls synchronously.
 */
import { Effect, Match, Option, Queue, Stream } from "effect"
import { nativeImage, type WebContents, webFrameMain, type WebFrameMain } from "electron"
import { join } from "node:path"
import {
	CaptureFailed,
	type ContextMenuRequest,
	type DevTools,
	DevToolsEvent,
	DevToolsFailed,
	type Frame,
	type OpenDisposition,
	openWindowAnswer,
	type Page,
	type PageHistory,
	type PageHandlers,
	PageEvent,
	PageId,
	ScriptFailed,
} from "@bark/engine"
import { Channel } from "@bark/protocol/channels"
import { knownPage, registerPage } from "./natives.ts"

/** ERR_ABORTED: the load was stopped, or became a download. */
const ERR_ABORTED = -3
/** What a drag out of the window carries under the pointer when the file has no picture yet. */
const DRAG_ICON_SIZE = 64
const APP_ICON = join(import.meta.dirname, "../../../assets/brand/app-icon.png")

/** The Electron menu's parameters behind each request, for the extensions' items (`Extensions.menuItems`). */
const menuParams = new WeakMap<ContextMenuRequest, Electron.ContextMenuParams>()
export const nativeMenuParams = (request: ContextMenuRequest) => menuParams.get(request)

const dispositionOf = (disposition: string): OpenDisposition =>
	disposition === "new-window"
		? "NewWindow"
		: disposition === "foreground-tab"
			? "ForegroundTab"
			: disposition === "background-tab"
				? "BackgroundTab"
				: "Other"

const requestOf = (params: Electron.ContextMenuParams): ContextMenuRequest => {
	const request: ContextMenuRequest = {
		x: params.x,
		y: params.y,
		linkUrl: params.linkURL,
		sourceUrl: params.srcURL,
		image: params.mediaType === "image" && params.hasImageContents,
		editable: params.isEditable,
		misspelledWord: params.misspelledWord,
		suggestions: params.dictionarySuggestions,
		selection: params.selectionText,
	}
	menuParams.set(request, params)
	return request
}

/**
 * The engine's frame for `frame`. With `ready`, the frame has a new document whose `dom-ready` was
 * listened for as it committed, so a document ready before anyone waits is not missed.
 */
const frameOf = (frame: WebFrameMain, ready?: Promise<void>): Frame => ({
	url: () => (frame.isDestroyed() ? "" : frame.url),
	isDestroyed: () => frame.isDestroyed(),
	run: (code, userGesture = false) =>
		Effect.tryPromise({
			// BOUNDARY: what the frame's script evaluated to.
			try: (): Promise<unknown> =>
				frame.isDestroyed()
					? Promise.reject(new Error("The frame is gone"))
					: frame.executeJavaScript(code, userGesture),
			catch: (cause) => new ScriptFailed({ cause }),
		}),
	domReady:
		ready === undefined
			? Effect.callback<void>((resume) => {
					const done = () => resume(Effect.void)
					frame.once("dom-ready", done)
					return Effect.sync(() => {
						frame.off("dom-ready", done)
					})
				})
			: Effect.promise(() => ready),
})

/** Listens on `contents` until the stream's scope closes. */
const listen = <Args extends ReadonlyArray<never>>(
	contents: WebContents,
	event: string,
	listener: (...args: Args) => void,
) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			// SAFETY: each listener below is written for the arguments Electron gives its event.
			contents.on(event as "destroyed", listener as () => void)
		}),
		() =>
			Effect.sync(() => {
				// SAFETY: as above.
				contents.off(event as "destroyed", listener as () => void)
			}),
	)

const eventsOf = (contents: WebContents): Stream.Stream<PageEvent> =>
	Stream.callback<PageEvent>((queue) =>
		Effect.gen(function* () {
			const emit = (event: PageEvent) => void Queue.offerUnsafe(queue, event)
			if (contents.isDestroyed()) {
				emit(PageEvent.Destroyed())
				return yield* Queue.end(queue)
			}
			yield* listen(contents, "did-start-loading", () => emit(PageEvent.StartedLoading()))
			yield* listen(contents, "did-stop-loading", () => emit(PageEvent.StoppedLoading()))
			yield* listen(contents, "did-finish-load", () => emit(PageEvent.FinishedLoad()))
			yield* listen(contents, "dom-ready", () => emit(PageEvent.DomReady()))
			yield* listen(
				contents,
				"page-title-updated",
				(_event: Electron.Event, title: string, explicit: boolean) =>
					emit(PageEvent.TitleChanged({ title, explicit })),
			)
			// Snapshot synchronously. A queued event can be processed after a second pushState.
			const position = () =>
				[contents.navigationHistory.getActiveIndex(), contents.navigationHistory.length()].join("/")
			let lastPosition = position()
			yield* listen(contents, "did-navigate", (_event: Electron.Event, url: string) => {
				lastPosition = position()
				emit(PageEvent.Navigated({ url }))
			})
			yield* listen(
				contents,
				"did-navigate-in-page",
				(_event: Electron.Event, url: string, mainFrame: boolean) => {
					const next = position()
					const replace = next === lastPosition
					if (mainFrame) lastPosition = next
					emit(PageEvent.NavigatedInPage({ url, mainFrame, replace }))
				},
			)
			yield* listen(
				contents,
				"did-start-navigation",
				(details: Electron.WebContentsDidStartNavigationEventParams) =>
					emit(
						PageEvent.StartedNavigation({
							mainFrame: details.isMainFrame,
							sameDocument: details.isSameDocument,
						}),
					),
			)
			yield* listen(
				contents,
				"did-frame-navigate",
				(
					_event: Electron.Event,
					url: string,
					_code: number,
					_text: string,
					mainFrame: boolean,
					processId: number,
					routingId: number,
				) => {
					const frame = webFrameMain.fromId(processId, routingId)
					emit(
						PageEvent.FrameNavigated({
							url,
							mainFrame,
							frame:
								frame === undefined
									? undefined
									: frameOf(
											frame,
											new Promise<void>((resolve) =>
												frame.once("dom-ready", () => resolve()),
											),
										),
						}),
					)
				},
			)
			yield* listen(
				contents,
				"did-fail-load",
				(
					_event: Electron.Event,
					code: number,
					description: string,
					_url: string,
					mainFrame: boolean,
				) =>
					emit(
						PageEvent.LoadFailed({ code, description, mainFrame, aborted: code === ERR_ABORTED }),
					),
			)
			yield* listen(
				contents,
				"render-process-gone",
				(_event: Electron.Event, details: Electron.RenderProcessGoneDetails) =>
					emit(PageEvent.RendererGone({ crashed: details.reason !== "clean-exit" })),
			)
			yield* listen(contents, "unresponsive", () => emit(PageEvent.Unresponsive()))
			yield* listen(contents, "responsive", () => emit(PageEvent.Responsive()))
			yield* listen(contents, "audio-state-changed", (event: { readonly audible: boolean }) =>
				emit(PageEvent.AudioChanged({ audible: event.audible })),
			)
			yield* listen(
				contents,
				"page-favicon-updated",
				(_event: Electron.Event, favicons: ReadonlyArray<string>) =>
					emit(PageEvent.FaviconsChanged({ favicons })),
			)
			yield* listen(contents, "found-in-page", (_event: Electron.Event, result: Electron.Result) =>
				emit(
					PageEvent.FoundInPage({
						requestId: result.requestId,
						matches: result.matches,
						active: result.activeMatchOrdinal,
					}),
				),
			)
			yield* listen(
				contents,
				"context-menu",
				(_event: Electron.Event, params: Electron.ContextMenuParams) =>
					emit(PageEvent.ContextMenu({ request: requestOf(params) })),
			)
			yield* listen(contents, "did-create-window", (popup: Electron.BrowserWindow) =>
				emit(PageEvent.OpenedWindow({ popup: pageOf(popup.webContents) })),
			)
			yield* listen(
				contents,
				"before-mouse-event",
				(_event: Electron.Event, mouse: Electron.MouseInputEvent) => {
					if (mouse.type === "mouseDown") emit(PageEvent.MouseDown())
				},
			)
			yield* listen(contents, "focus", () => emit(PageEvent.Focused()))
			yield* listen(contents, "enter-html-full-screen", () => emit(PageEvent.EnteredFullScreen()))
			yield* listen(contents, "leave-html-full-screen", () => emit(PageEvent.LeftFullScreen()))
			yield* listen(contents, "destroyed", () => {
				emit(PageEvent.Destroyed())
				Queue.endUnsafe(queue)
			})
		}),
	)

const devToolsOf = (contents: WebContents): DevTools => {
	const client = contents.debugger
	return {
		isAttached: () => !contents.isDestroyed() && client.isAttached(),
		attach: Effect.try({
			try: () => client.attach("1.3"),
			catch: (error) => new DevToolsFailed({ method: "attach", message: String(error) }),
		}),
		detach: () => {
			if (!contents.isDestroyed() && client.isAttached()) client.detach()
		},
		send: (method, params, sessionId) =>
			Effect.tryPromise({
				// BOUNDARY: the protocol's answer, decoded by the caller.
				try: (): Promise<unknown> =>
					sessionId === undefined
						? client.sendCommand(method, params)
						: client.sendCommand(method, params, sessionId),
				catch: (error) => new DevToolsFailed({ method, message: String(error) }),
			}),
		events: Stream.callback<DevToolsEvent>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					// BOUNDARY: the protocol's event parameters arrive untyped; listeners decode them.
					const message = (
						_event: Electron.Event,
						method: string,
						params: unknown,
						sessionId: string,
					) =>
						void Queue.offerUnsafe(
							queue,
							DevToolsEvent.Message({
								method,
								params,
								sessionId: sessionId === "" ? undefined : sessionId,
							}),
						)
					const detach = () => void Queue.offerUnsafe(queue, DevToolsEvent.Detached())
					const destroyed = () => Queue.endUnsafe(queue)
					client.on("message", message)
					client.on("detach", detach)
					contents.once("destroyed", destroyed)
					return { message, detach, destroyed }
				}),
				({ message, detach, destroyed }) =>
					Effect.sync(() => {
						client.off("message", message)
						client.off("detach", detach)
						contents.off("destroyed", destroyed)
					}),
			),
		),
	}
}

/** Activity can come from an embedded frame, even when the tab itself is muted. Only frames
 * still in this document count, so a detached editor or an old call cannot pin the tab forever. */
const observeActivity = (contents: WebContents) => {
	let busy: WeakSet<WebFrameMain> | undefined
	let playing = 0
	// Chromium may reuse a frame for the next document. A same-document change keeps the edits.
	contents.on("did-frame-navigate", (_event, _url, _code, _text, main, processId, routingId) => {
		if (main) {
			playing = 0
			busy = undefined
		}
		if (!busy) return
		const frame = webFrameMain.fromId(processId, routingId)
		if (frame) busy.delete(frame)
	})
	contents.on("media-started-playing", () => {
		playing++
	})
	contents.on("media-paused", () => {
		playing = Math.max(0, playing - 1)
	})
	// BOUNDARY: accept a boolean only, scoped to the frame that sent it.
	contents.ipc.on(Channel.frameInUse, (event, inUse: unknown) => {
		const frame = event.senderFrame
		if (!frame) return
		if (inUse === true) (busy ??= new WeakSet()).add(frame)
		if (inUse === false) busy?.delete(frame)
	})
	return () =>
		!contents.isDestroyed() &&
		(playing > 0 ||
			contents.isBeingCaptured() ||
			(busy !== undefined && contents.mainFrame.framesInSubtree.some((frame) => busy?.has(frame))))
}

/** The application menu lives for the browser scope. Views created before the menu or
 * after a profile change all consult the same handler, but only when they have focus. */
let shortcut: ((input: Electron.Input) => boolean) | undefined
export const onPageShortcut = (run: (input: Electron.Input) => boolean) => {
	shortcut = run
	return () => {
		if (shortcut === run) shortcut = undefined
	}
}

/** The page for `contents`, made the first time it is asked for. */
export const pageOf = (contents: WebContents): Page => {
	const known = knownPage(contents)
	if (known !== undefined) return known
	let handlers: PageHandlers = {}
	contents.on("will-navigate", (event) => {
		if (handlers.navigate?.(event.url) === "Deny") event.preventDefault()
	})
	contents.on("will-redirect", (event) => {
		if (event.isMainFrame && handlers.navigate?.(event.url) === "Deny") event.preventDefault()
	})
	contents.setWindowOpenHandler(({ url, disposition }) => ({
		action: openWindowAnswer(handlers, url, dispositionOf(disposition)) === "Allow" ? "allow" : "deny",
	}))
	contents.on("before-input-event", (event, input) => {
		// The Control release can still arrive on the previous view after the overlay takes focus.
		if (shortcut && (input.type === "keyUp" || contents.isFocused()) && shortcut(input)) {
			event.preventDefault()
			return
		}
		if (input.type === "keyDown" && handlers.keyDown?.(input.key) === true) event.preventDefault()
	})
	// Electron cancels the leaving unless it is let go.
	contents.on("will-prevent-unload", (event) => {
		if (handlers.beforeUnload?.() === true) event.preventDefault()
	})
	const history = contents.navigationHistory
	/** A command on a destroyed page does nothing, where Electron would throw. */
	const alive =
		<Args extends ReadonlyArray<unknown>>(command: (...args: Args) => void) =>
		(...args: Args) => {
			if (!contents.isDestroyed()) command(...args)
		}
	const page: Page = {
		id: PageId.make(contents.id),
		events: eventsOf(contents),
		handle: (next) => {
			handlers = next
		},
		isDestroyed: () => contents.isDestroyed(),
		url: () => (contents.isDestroyed() ? "" : contents.getURL()),
		title: () => (contents.isDestroyed() ? "" : contents.getTitle()),
		isLoading: () => !contents.isDestroyed() && contents.isLoading(),
		isInUse: observeActivity(contents),
		processId: () => (contents.isDestroyed() ? undefined : contents.getOSProcessId()),
		isAudible: () => !contents.isDestroyed() && contents.isCurrentlyAudible(),
		isMuted: () => !contents.isDestroyed() && contents.isAudioMuted(),
		setMuted: alive((muted) => contents.setAudioMuted(muted)),
		zoom: () => (contents.isDestroyed() ? 1 : contents.getZoomFactor()),
		setZoom: alive((factor) => contents.setZoomFactor(factor)),
		// A load that fails says so in `did-fail-load`, which the page's events carry.
		load: alive((url: string) => void contents.loadURL(url).catch(() => undefined)),
		loadAndWait: (url) =>
			Effect.suspend(() =>
				contents.isDestroyed()
					? Effect.void
					: Effect.promise(() => contents.loadURL(url).catch(() => undefined)),
			),
		restore: alive(
			(saved: PageHistory) =>
				void history
					.restore({
						entries: saved.entries.map(({ url, title, state }) =>
							state === undefined ? { url, title } : { url, title, pageState: state },
						),
						index: saved.index,
					})
					.catch(() => undefined),
		),
		history: () =>
			contents.isDestroyed()
				? { entries: [], index: 0 }
				: {
						entries: history
							.getAllEntries()
							.map(({ url, title, pageState }) =>
								pageState === undefined ? { url, title } : { url, title, state: pageState },
							),
						index: history.getActiveIndex(),
					},
		forgetHistory: alive(() => history.clear()),
		canGoBack: () => !contents.isDestroyed() && history.canGoBack(),
		canGoForward: () => !contents.isDestroyed() && history.canGoForward(),
		goBack: alive(() => history.goBack()),
		goForward: alive(() => history.goForward()),
		reload: alive(() => contents.reload()),
		reloadIgnoringCache: alive(() => contents.reloadIgnoringCache()),
		// A stuck renderer never runs the reload, so it is ended first, as Chrome's Exit page does. The page
		// loads again once it has gone: a reload asked for while it goes is dropped.
		forceReload: alive(() => {
			contents.once("render-process-gone", () => {
				if (!contents.isDestroyed()) contents.reload()
			})
			contents.forcefullyCrashRenderer()
		}),
		focus: alive(() => contents.focus()),
		close: (askFirst = false) => {
			if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: askFirst })
		},
		setBackgroundThrottling: alive((throttled) => contents.setBackgroundThrottling(throttled)),
		send: (channel, payload) => {
			if (!contents.isDestroyed()) contents.send(channel, payload)
		},
		find: (text, forward, findNext) =>
			contents.isDestroyed() ? -1 : contents.findInPage(text, { forward, findNext }),
		stopFinding: alive((selection: "Keep" | "Clear") =>
			contents.stopFindInPage(
				Match.value(selection).pipe(
					Match.when("Keep", () => "keepSelection" as const),
					Match.when("Clear", () => "clearSelection" as const),
					Match.exhaustive,
				),
			),
		),
		print: alive(() => contents.print()),
		isDevToolsOpen: () => !contents.isDestroyed() && contents.isDevToolsOpened(),
		openDevTools: alive((detached = false) =>
			detached ? contents.openDevTools({ mode: "detach" }) : contents.openDevTools(),
		),
		inspectElement: alive((x, y) => contents.inspectElement(x, y)),
		copyImageAt: alive((x, y) => contents.copyImageAt(x, y)),
		replaceMisspelling: alive((word) => contents.replaceMisspelling(word)),
		learnSpelling: alive((word) => void contents.session.addWordToSpellCheckerDictionary(word)),
		startDrag: alive((file, icon) => {
			const picture =
				icon === undefined
					? nativeImage.createFromPath(APP_ICON)
					: nativeImage.createFromBuffer(Buffer.from(icon))
			const { width, height } = picture.getSize()
			const scale = DRAG_ICON_SIZE / Math.max(width, height, 1)
			contents.startDrag({
				file,
				icon: picture.resize({
					width: Math.round(width * scale),
					height: Math.round(height * scale),
				}),
			})
		}),
		invalidate: alive(() => contents.invalidate()),
		capture: Effect.tryPromise({
			try: () => contents.capturePage(),
			catch: (cause) => new CaptureFailed({ cause }),
		}).pipe(
			Effect.map((image) =>
				image.isEmpty() ? Option.none() : Option.some(new Uint8Array(image.toPNG())),
			),
		),
		snapshot: (maxWidth) =>
			Effect.tryPromise({
				try: () => contents.capturePage(),
				catch: (cause) => new CaptureFailed({ cause }),
			}).pipe(
				Effect.map((image) => {
					if (image.isEmpty()) return Option.none()
					const { width } = image.getSize()
					const fitted =
						width > maxWidth ? image.resize({ width: maxWidth, quality: "good" }) : image
					return Option.some(new Uint8Array(fitted.toJPEG(80)))
				}),
			),
		frames: () =>
			contents.isDestroyed() ? [] : contents.mainFrame.framesInSubtree.map((frame) => frameOf(frame)),
		run: (code, userGesture = false) =>
			Effect.tryPromise({
				// BOUNDARY: what the script evaluated to.
				try: (): Promise<unknown> => contents.executeJavaScript(code, userGesture),
				catch: (cause) => new ScriptFailed({ cause }),
			}),
		runIsolated: (world, code) =>
			Effect.tryPromise({
				// BOUNDARY: what the script evaluated to.
				try: (): Promise<unknown> => contents.executeJavaScriptInIsolatedWorld(world, [{ code }]),
				catch: (cause) => new ScriptFailed({ cause }),
			}),
		devTools: Option.some(devToolsOf(contents)),
	}
	registerPage(page, contents)
	return page
}
