/**
 * The browser's windows on a portable host (`WindowHost`), which its chrome draws (`ChromeTransport`):
 * each is a frame of views, stacked back to front, that the chrome tells of its size, its focus and its
 * closing.
 */
import { Effect, Layer } from "effect"
import { type HostWindow, type View, WindowEvent, WindowHost } from "@bark/engine"
import { constVoid } from "effect/Function"
import { ChromeTransport, events, Event } from "./transport.ts"
import { HostViews, isViewEvent } from "./views.ts"

export const portableWindows = Layer.effect(
	WindowHost,
	Effect.gen(function* () {
		const chrome = yield* ChromeTransport
		const views = yield* HostViews
		const windows = new Map<number, (event: Event) => void>()
		const stop = chrome.listen((event) => {
			if (isViewEvent(event)) windows.get(event.id)?.(event)
		})
		yield* Effect.addFinalizer(() => Effect.sync(stop))
		let focused: HostWindow | undefined
		return WindowHost.of({
			focusedWindow: () => focused,
			hasFocus: () => focused !== undefined,
			createWindow: (options) => {
				const id = views.nextId()
				let shortcuts = options.shortcuts
				const bus = events<WindowEvent>()
				const shown: View[] = []
				let bounds = { x: 0, y: 0, ...options.size }
				let visible = false
				let closed = false
				let full = false
				let minimized = false
				const guards: Array<() => boolean> = []
				const closing: Array<() => void> = []
				const resizing: Array<() => void> = []
				const stack = () => chrome.send({ op: "stack", id, pages: shown.map((v) => v.page.id) })
				const close = () => {
					if (closed || !guards.every((guard) => guard())) return
					closing.forEach((listener) => listener())
					closed = true
					windows.delete(id)
					chrome.send({ op: "close", id })
					if (focused === host) focused = undefined
					bus.end(WindowEvent.Closed())
				}
				const show = (op: "show" | "showInactive") => {
					visible = true
					chrome.send({ op, id })
				}
				const host: HostWindow = {
					events: bus.stream,
					setShortcuts: (keys) => {
						shortcuts = keys
						chrome.send({ op: "shortcuts", id, shortcuts: Array.from(keys.keys()) })
					},
					guardClose: (fn) => guards.push(fn),
					beforeClose: (fn) => closing.push(fn),
					onResize: (fn) => resizing.push(fn),
					addView: (view, index) => {
						const at = shown.indexOf(view)
						if (at >= 0) shown.splice(at, 1)
						shown.splice(index ?? shown.length, 0, view)
						stack()
					},
					removeView: (view) => {
						const at = shown.indexOf(view)
						if (at >= 0) {
							shown.splice(at, 1)
							stack()
						}
					},
					views: () => [...shown],
					contentSize: () => bounds,
					contentBounds: () => bounds,
					setContentBounds: (rect) => {
						bounds = rect
						chrome.send({ op: "frame", id, rect })
					},
					isMinimized: () => minimized,
					isFullScreen: () => full,
					setFullScreen: (value) => chrome.send({ op: "fullscreen", id, value }),
					setButtonsVisible: (value) => chrome.send({ op: "buttons", id, value }),
					// The host's window is always clear; this puts the desktop's blur behind it or not.
					setTranslucent: (value) => chrome.send({ op: "translucent", id, value }),
					translucency: () => "Live",
					minimize: () => chrome.send({ op: "minimize", id }),
					toggleMaximized: () => chrome.send({ op: "maximize", id }),
					setProgress: (progress) =>
						chrome.send({
							op: "dockProgress",
							id,
							shown: progress !== null,
							value: typeof progress === "number" ? progress : null,
						}),
					show: () => show("show"),
					showInactive: () => show("showInactive"),
					activate: () => show("show"),
					focus: () => chrome.send({ op: "focusWindow", id }),
					close,
					isDestroyed: () => closed,
					isVisible: () => visible && !closed,
				}
				const onWindow = Event.matchOrElse(
					{
						Close: close,
						Key: ({ active }) => {
							if (active) focused = host
							else if (focused === host) focused = undefined
							bus.emit(active ? WindowEvent.Focused() : WindowEvent.Blurred())
						},
						Maximized: () => bus.emit(WindowEvent.Maximized()),
						Minimized: ({ value }) => {
							minimized = value
							if (value) bus.emit(WindowEvent.Minimized())
						},
						FullScreen: ({ value }) => {
							full = value
							bus.emit(full ? WindowEvent.EnteredFullScreen() : WindowEvent.LeftFullScreen())
						},
						Size: ({ width, height, x, y }) => {
							const changed = width !== bounds.width || height !== bounds.height
							bounds = { x: x ?? bounds.x, y: y ?? bounds.y, width, height }
							if (!changed) return
							resizing.forEach((listener) => listener())
						},
						Shortcut: ({ key }) => shortcuts?.get(key)?.(),
					},
					constVoid,
				)
				windows.set(id, onWindow)
				chrome.send({
					op: "window",
					role: options.role,
					shortcuts: Array.from(options.shortcuts?.keys() ?? []),
					id,
					...options.size,
					minWidth: options.minimumSize.width,
					minHeight: options.minimumSize.height,
					fullScreenable: options.fullScreenable ?? true,
					translucent: options.translucent === true,
				})
				return host
			},
		})
	}),
)
