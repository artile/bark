import type { ShellCommand } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect, Layer, Schedule } from "effect"
import { TestClock } from "effect/testing"
import { HtmlPlay } from "@effect/ui/html/testing"
import { TestHost } from "@effect/ui/testing"
import { overlayHost } from "./test-play.ts"
import { App } from "./App.ts"
import { Overlay } from "./Overlay.ts"
import { bridgeFrom, ShellBridge } from "./ShellBridge.ts"
import { withBrowser, memoryBrowser, volatileProfiles } from "../../shell/src/engine/portable/test-browser.ts"
import type { memoryEngine } from "../../shell/src/engine/portable/memory.ts"
import type { Browser } from "../../shell/src/browser.ts"

type Memory = ReturnType<typeof memoryEngine>

/** Two documents, each with its own IPC state baseline and the same browser clock. */
const mount = (memory: Memory) =>
	Effect.gen(function* () {
		const commands: Array<ShellCommand["_tag"]> = []
		const documentBridge = (name: "overlay" | null) =>
			Effect.gen(function* () {
				const view = memory.commands.find(
					(cmd) => cmd.op === "ui" && (cmd.query.view ?? null) === name,
				)
				if (!view) return yield* Effect.die(new Error("Missing UI view"))
				const id = view.id
				return bridgeFrom({
					sync: (payload) => memory.emit({ _tag: "Message", id, channel: Channel.sync, payload }),
					send: (payload) => {
						commands.push(payload._tag)
						memory.emit({ _tag: "Message", id, channel: Channel.command, payload })
					},
					ready: () => memory.emit({ _tag: "Message", id, channel: Channel.ready, payload: null }),
					onState: (receive) => memory.onMessage(id, Channel.state, receive),
					onHistory: (receive) => memory.onMessage(id, Channel.history, receive),
					onVisitPage: (receive) => memory.onMessage(id, Channel.visitPage, receive),
				})
			})
		const app = yield* HtmlPlay.make(App, {}).pipe(
			Effect.provideService(ShellBridge, yield* documentBridge(null)),
		)
		const play = yield* HtmlPlay.make(Overlay, {}).pipe(
			Effect.provideService(ShellBridge, yield* documentBridge("overlay")),
		)
		yield* publish
		return { app, play, commands, memory }
	})

// Let the shell publish its batched updates before settling the renderer.
export const publish = TestClock.adjust("32 millis").pipe(Effect.andThen(TestHost.settle))

// File-backed operations complete outside TestClock. Advance one frame at a time
// until the browser or a rendered view observes the reply. Never repeat an input.
export const publishUntil = (description: string, ready: () => boolean, attempts = 100) =>
	TestClock.withLive(Effect.sleep(1)).pipe(
		Effect.andThen(publish),
		Effect.map(ready),
		Effect.repeat({ until: Boolean, schedule: Schedule.recurs(attempts) }),
		Effect.flatMap((done) =>
			done ? Effect.void : Effect.die(new Error("Timed out waiting for " + description)),
		),
	)

type PlaySteps<E> = (
	views: Effect.Success<ReturnType<typeof mount>>,
	browser: Browser["Service"],
	root: string,
) => Effect.Effect<void, E, TestHost.TestHost>

type PlayOptions<E> = Pick<
	NonNullable<Parameters<typeof withBrowser>[1]>,
	"desktop" | "features" | "history"
> & {
	readonly storage?: "Memory" | "Disk"
	readonly afterRestart?: PlaySteps<E>
	readonly runtime?: ReturnType<typeof memoryBrowser>
	readonly services?: Omit<NonNullable<Parameters<typeof memoryBrowser>[0]>, "storage">
}

const runSteps =
	<E>(steps: PlaySteps<E>) =>
	(
		browser: Browser["Service"],
		memory: Memory,
		_engine: Parameters<Parameters<typeof withBrowser>[0]>[2],
		root: string,
	) =>
		mount(memory).pipe(
			Effect.flatMap((views) => steps(views, browser, root)),
			Effect.scoped,
			Effect.provide(overlayHost),
		)

export const withBrowserPlay = <E>(
	steps: PlaySteps<E>,
	/** `Hybrid` runs Chromium's and WebKit's pages side by side, as the Rune host does (`engine/hybrid.ts`). */
	mode: "Memory" | "Hybrid" | "FirstLaunch" = "Memory",
	{ services, storage = "Memory", runtime, afterRestart, ...options }: PlayOptions<E> = {},
) =>
	withBrowser(runSteps(steps), {
		afterRestart: afterRestart && runSteps(afterRestart),
		...options,
		firstRun: mode === "FirstLaunch",
		...(mode === "Hybrid" && { engines: ["Chromium", "WebKit"] as const }),
		runtime: (
			runtime ??
			memoryBrowser({
				storage: afterRestart || storage === "Disk" ? undefined : volatileProfiles,
				...services,
			})
		).pipe(Layer.provideMerge(TestClock.layer())),
	})
