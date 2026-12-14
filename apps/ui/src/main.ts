import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { LittleArcId } from "@bark/protocol"
import { ShellBridge } from "./ShellBridge.ts"
import "./styles.css"
import "./arc-sidebar.css"
import "./arc-popups.css"
import "./arc-toasts-theme.css"

const root = document.getElementById("app")
if (root === null) throw new Error("index.html has no #app element")

// Each window loads just its own entry point. The shell sets the query for an overlay, Little Arc
// toolbar, or detached mod command. The main window loads without a view parameter.
const search = new URLSearchParams(location.search)
const view = search.get("view")
if (view !== null) document.documentElement.dataset.view = view

const mount = Effect.gen(function* () {
	if (view === "overlay") {
		const { Overlay } = yield* Effect.promise(() => import("./Overlay.ts"))
		const { IntroSound } = yield* Effect.promise(() => import("./IntroSound.ts"))
		return yield* Layer.launch(BrowserHost.mount(Overlay, {}, root).pipe(Layer.provide(IntroSound.layer)))
	}
	if (view === "mod") {
		const { ModWindow } = yield* Effect.promise(() => import("./ModWindow.ts"))
		return yield* Layer.launch(
			BrowserHost.mount(
				ModWindow,
				{ id: search.get("id") ?? "", command: search.get("command") ?? "" },
				root,
			),
		)
	}
	if (view === "little") {
		const { LittleArc } = yield* Effect.promise(() => import("./LittleArc.ts"))
		return yield* Layer.launch(
			BrowserHost.mount(LittleArc, { id: LittleArcId.make(search.get("id") ?? "") }, root),
		)
	}
	const { App } = yield* Effect.promise(() => import("./App.ts"))
	return yield* Layer.launch(BrowserHost.mount(App, {}, root))
})

Effect.runFork(mount.pipe(Effect.provide(ShellBridge.layer)))
