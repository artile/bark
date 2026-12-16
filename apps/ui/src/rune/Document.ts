import { LittleArcId, type BrowserState, type ShellCommand, type SyncRequest } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Renderer } from "@effect/ui"
import { Deferred, Effect, Exit, FiberHandle, Scope } from "effect"
import { PALETTE_EXIT_MS, TAB_SWITCHER_EXIT_MS } from "../overlay-exit.ts"
import { INTRO_BEATS } from "../introBeats.ts"
import { IntroSound } from "../IntroSound.ts"
import { LittleArc } from "../LittleArc.ts"
import { ModWindow } from "../ModWindow.ts"
import { Overlay } from "../Overlay.ts"
import { bridgeFrom, ShellBridge, type BarkPreload } from "../ShellBridge.ts"
import { runeHost, type Patch } from "./Host.ts"
import type { PictureStream } from "./Pictures.ts"
import type { Launch } from "./Widgets.ts"
import { offscreenInput } from "./offscreen.ts"

/** What a document says to the shell, as the web UI's preload does over IPC. */
type Outgoing =
	| [channel: typeof Channel.ready, payload: null]
	| [channel: typeof Channel.command, payload: typeof ShellCommand.Encoded]
	| [channel: typeof Channel.sync, payload: SyncRequest]

// The overlays that draw in a `.palette-layer`. Their exit is a fade in place, which AppKit
// plays on the last frame they drew.
const PALETTE_LAYERS: ReadonlySet<string> = new Set([
	"Palette",
	"Archive",
	"History",
	"Shortcuts",
	"Feedback",
	"Settings",
])

/** How many times a document that failed is mounted again before it is left failed. */
const REMOUNTS = 1

// A document has its own subscriptions, element IDs, input focus and native layer.
// Only web content goes through the page engine.
// A document that fails is mounted again, `REMOUNTS` times; after that `failed` hears of it, to say so.
export function runeDocument(
	id: number,
	write: (line: string) => void,
	send: (...message: Outgoing) => void,
	fixture?: string,
	widgetDir?: string | Launch,
	pictures?: PictureStream,
	// BOUNDARY: whatever the document died with.
	failed?: (view: string, error: unknown) => void,
) {
	let size = { width: 1, height: 1 }
	let state: BrowserState | null = null
	let receiveState: Parameters<BarkPreload["onState"]>[0] | undefined
	let receiveVisitPage: ((page: unknown) => void) | undefined
	let receiveHistory: Parameters<BarkPreload["onHistory"]>[0] | undefined
	let syncState: ((next: BrowserState) => void) | undefined
	const bridge = bridgeFrom(
		{
			ready: () => send(Channel.ready, null),
			send: (payload) => send(Channel.command, payload),
			// The passphrase stays out of the commands, as the preload's own message does.
			sync: (request) => send(Channel.sync, request),
			onState: (listener) => {
				receiveState = listener
				return () => {
					receiveState = undefined
				}
			},
			onVisitPage: (listener) => {
				receiveVisitPage = listener
				return () => {
					receiveVisitPage = undefined
				}
			},
			onHistory: (listener) => {
				receiveHistory = listener
				return () => {
					receiveHistory = undefined
				}
			},
		},
		(next) => syncState?.(next),
	)
	const replay = fixture ? offscreenInput(fixture) : undefined
	const control = (action: string, data: string, motion?: { duration?: number; replay?: boolean }) =>
		write(JSON.stringify({ op: "control", id, action, data, ...motion }))
	let coverReady = Deferred.makeUnsafe<void>()
	const ready = Effect.suspend(() => Deferred.await(coverReady)).pipe(
		Effect.timeoutOption("1500 millis"),
		Effect.asVoid,
		Effect.ensuring(
			Effect.sync(() => {
				coverReady = Deferred.makeUnsafe<void>()
			}),
		),
	)
	let cover: number | undefined
	let phase = ""
	/** Every phase the intro has been in, in order, so a check that looks late still sees a short one. */
	const phases: string[] = []
	const patch = (patch: Patch) => {
		const intro = patch.put.find((item) => item.attrs.phase !== undefined)
		if (intro || (cover !== undefined && patch.drop.includes(cover))) {
			cover = intro?.id
			const next = intro?.attrs.phase ?? ""
			if (next !== phase) {
				phase = next
				phases.push(next)
				control(
					"introPhase",
					phase === "Opening" && state?.overlay && state.overlay._tag !== "Intro" ? "" : phase,
					{
						duration: INTRO_BEATS.revealLength,
						replay: intro?.attrs.class?.split(" ").includes("replay") ?? false,
					},
				)
			}
		}

		replay?.update(patch)
		write((patch.snapshot ? "surface-snapshot " : "surface ") + id + " " + JSON.stringify(patch))
		pictures?.patch(patch)
	}
	const host = runeHost(() => state, patch, bridge.sendNow, { size: () => size, control }, widgetDir)
	/**
	 * The document's own scope, closed as it is disposed: its mount runs in it, one at a time, and a new
	 * mount takes the place of the one before.
	 */
	const scope = Scope.makeUnsafe()
	const run = Effect.runSync(Scope.provide(FiberHandle.makeRuntime<never, never, void>(), scope))
	const doc = {
		check: (name: string) => {
			const key = host.find(name)
			if (key === undefined) throw new Error("Missing " + name)
			replay?.check(key, size)
		},
		windowBlur: host.windowBlur,
		coverDrawn: () => Deferred.doneUnsafe(coverReady, Effect.void),
		introPhase: () => phase,
		/** How many phases the intro has been in so far, to look for one from there (`introReached`). */
		introMark: () => phases.length,
		/** Whether the intro has been in `name` since `mark`, even if it has moved on since. */
		introReached: (name: string, mark = 0) => phases.indexOf(name, mark) >= 0,
		find: host.find,
		/** Sends the whole tree again, for a native surface that lost a patch. */
		resync: host.resync,
		input: host.input,
		resize(next: typeof size) {
			if (next.width === size.width && next.height === size.height) return
			size = next
			host.refresh()
		},
		click(name: string) {
			const key = host.find(name)
			if (key === undefined) throw new Error("Missing " + name)
			if (!replay) return control("click", String(key))
			if (!host.input(replay.click(key, size))) throw new Error("Unhandled " + name)
		},
		step(name: string) {
			const key = host.find(name)
			if (key === undefined) throw new Error("Missing " + name)
			if (!replay) return control("step", String(key))
			if (!host.input(replay.step(key, size))) throw new Error("Unhandled " + name)
		},
		key: (name: string) => control("key", name),
		message(channel: string, payload: unknown) {
			if (channel === Channel.state) receiveState?.(payload)
			if (channel === Channel.history) receiveHistory?.(payload)
			if (channel === Channel.visitPage) receiveVisitPage?.(payload)
		},
		dispose: () => {
			Effect.runFork(Scope.close(scope, Exit.void))
			host.dispose()
			pictures?.dispose()
		},
		mount(query: Readonly<Record<string, string>>) {
			const view = query.view
			const name = query.id ?? ""
			const measure = process.env.BARK_TRIAL_SMOKE === "1" && process.env.BARK_RUNE_MOTION_RUNS
			const start = () => {
				state = null
				syncState = receive
			}
			const receive = (next: BrowserState) => {
				const before = state?.overlay?._tag
				const after = next.overlay?._tag
				if (view === "overlay") {
					if (phase === "Opening" && after && after !== "Intro" && before !== after)
						control("introPhase", "")
					if (measure && before !== after && before !== "Intro" && after !== "Intro")
						control("measure", after ?? "Exit")
					if (state === null || (before === undefined) !== (after === undefined))
						control(
							"hitTest",
							after ? "capture" : "pass",
							before === "TabSwitcher"
								? { duration: TAB_SWITCHER_EXIT_MS / 1000 }
								: before !== undefined && PALETTE_LAYERS.has(before)
									? { duration: PALETTE_EXIT_MS / 1000 }
									: undefined,
						)
				} else if (measure && state === null) control("measure", view ?? "")
				if (view === "little") {
					const profile = next.littleArcs.find((a) => a.id === name)?.profile
					const owner = next.profiles.find((p) => p.id === profile)
					state = owner ? { ...next, themeId: owner.themeId } : next
				} else state = next
			}
			const program = Effect.gen(function* () {
				yield* Effect.sync(start)
				if (view === "little")
					yield* Renderer.mount(LittleArc, { id: LittleArcId.make(name) }, host.root)
				else if (view === "mod")
					yield* Renderer.mount(ModWindow, { id: name, command: query.command ?? "" }, host.root)
				else if (view === "overlay")
					yield* Renderer.mount(Overlay, { nativeToasts: query.nativeToasts === "1" }, host.root)
				else return yield* Effect.die("Unknown Rune document " + view)
				return yield* Effect.never
			})
			const mounted = program.pipe(
				Effect.provide(host.layer),
				Effect.provideService(ShellBridge, bridge),
				Effect.provideService(IntroSound, {
					ready,
					play: Effect.sync(() => control("introSound", "play")),
					fade: Effect.sync(() => control("introSound", "fade")),
				}),
				Effect.scoped,
			)
			// Each mount asked for has its own tries. One that fails is mounted once more from the start in
			// its own fiber, `REMOUNTS` times, before saying it failed.
			const attempt = (remounts: number): Effect.Effect<void> =>
				mounted.pipe(
					Effect.catchDefect((error) =>
						Effect.suspend(() => {
							console.error("Rune document", view, error)
							if (remounts < REMOUNTS) return attempt(remounts + 1)
							failed?.(view ?? "", error)
							return Effect.void
						}),
					),
				)
			run(attempt(0))
		},
	}
	return doc
}
