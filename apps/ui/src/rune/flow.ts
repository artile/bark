import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { Channel } from "@bark/protocol/channels"
import { Effect } from "effect"
import { withBrowser } from "../../../shell/src/engine/portable/test-browser.ts"
import type { memoryEngine } from "../../../shell/src/engine/portable/memory.ts"
import type { Browser } from "../../../shell/src/browser.ts"
import { bridgeFrom, ShellBridge } from "../ShellBridge.ts"
import { runeDocument } from "./Document.ts"
import type { Input, Patch } from "./Host.ts"
import { mountShell } from "./Shell.ts"
import { waitFor } from "./wait-for.ts"

/** Keep Vitest's assertion diagnostics while the Rune patch arrives. */
export const waitForPatch = <A>(check: () => A) => Effect.promise(() => waitFor(check))

type Outgoing = Parameters<Parameters<typeof runeDocument>[2]>
type Item = Patch["put"][number]

// Render only on request. Capture the current tree, including unchanged nodes,
// without replaying the interactions that got us here.
function capture(name: string, nodes: ReadonlyMap<number, Item>) {
	const dir = process.env.BARK_RUNE_CAPTURE
	if (!dir) return
	mkdirSync(dir, { recursive: true })
	const base = join(dir, name)
	const binary = join(import.meta.dirname, "../../../shell/dist/rune/release/bark-rune")
	execFileSync(
		binary,
		[
			"--fixture",
			"--size",
			"1440x900",
			"--scale",
			"1",
			"--snap",
			base + ".png",
			"--tree",
			base + ".json",
		],
		{
			input: JSON.stringify({ put: [...nodes.values()], drop: [] }) + "\n",
			timeout: 5000,
		},
	)
}

function surface() {
	const nodes = new Map<number, Item>()
	return {
		nodes,
		patch(patch: Patch) {
			if (patch.snapshot) nodes.clear()
			for (const id of patch.drop) nodes.delete(id)
			for (const item of patch.put) nodes.set(item.id, item)
		},
	}
}

// Use each view's actual IPC identity. Ready requests a fresh baseline, then
// the browser publishes incremental updates just as it does to the native host.
const mount = (browser: Browser["Service"], memory: ReturnType<typeof memoryEngine>) =>
	Effect.gen(function* () {
		const view = (name?: string) => {
			const target = memory.commands.find((cmd) => cmd.op === "ui" && cmd.query.view === name)
			if (!target) throw new Error("Missing browser view " + (name ?? "shell"))
			const id = target.id
			return {
				id,
				send: (channel: Outgoing[0], payload: Outgoing[1]) =>
					memory.emit({ _tag: "Message", id, channel, payload }),
				listen: (channel: string, receive: Parameters<typeof memory.onMessage>[2]) =>
					memory.onMessage(id, channel, receive),
			}
		}
		const shell = surface()
		const main = view()
		const input = yield* mountShell(shell.patch).pipe(
			Effect.provideService(
				ShellBridge,
				bridgeFrom({
					ready: () => main.send(Channel.ready, null),
					send: (payload) => main.send(Channel.command, payload),
					onState: (receive) => main.listen(Channel.state, receive),
					onHistory: (receive) => main.listen(Channel.history, receive),
				}),
			),
		)
		const panel = view("overlay")
		const overlay = surface()
		const prefix = "surface " + panel.id + " "
		const doc = runeDocument(
			panel.id,
			(line) => {
				// SAFETY: this is our own document's serialized surface patch.
				if (!line.startsWith(prefix)) return
				const patch: Patch = JSON.parse(line.slice(prefix.length))
				overlay.patch(patch)
			},
			panel.send,
		)
		const stop = [Channel.state, Channel.history, Channel.visitPage].map((channel) =>
			panel.listen(channel, (payload) => doc.message(channel, payload)),
		)
		yield* Effect.addFinalizer(() =>
			Effect.sync(() => {
				for (const unsubscribe of stop) unsubscribe()
				doc.dispose()
			}),
		)
		doc.resize({ width: 1440, height: 900 })
		doc.mount({ view: "overlay" })

		const control = (name: string) =>
			waitForPatch(() => {
				const id = doc.find(name)
				if (id === undefined) throw new Error("Missing overlay control: " + name)
				return id
			})
		const interact = (name: string, event: Omit<typeof Input.Type, "id">) =>
			Effect.gen(function* () {
				const id = yield* control(name)
				if (!doc.input({ ...event, id })) throw new Error("Unhandled " + event.kind + " on " + name)
			})
		return {
			browser,
			memory,
			shell: { nodes: shell.nodes, input },
			overlay: { nodes: overlay.nodes, doc },
			capture: (name: string) => {
				capture(name + "-shell", shell.nodes)
				capture(name + "-overlay", overlay.nodes)
			},
			clickShell: (label: string) =>
				Effect.gen(function* () {
					const id = yield* waitForPatch(() => {
						const item = [...shell.nodes.values()].find((n) => n.attrs.label === label)
						if (!item) throw new Error("Missing shell control: " + label)
						return item.id
					})
					if (!input({ id, kind: "click" })) throw new Error("Unhandled click on " + label)
				}),
			action: (id: Parameters<typeof browser.runUserAction>[0]) => browser.runUserAction(id, "Ui"),
			control,
			press: (name: string, value: string) => interact(name, { kind: "keydown", value }),
			click: (name: string) => interact(name, { kind: "click" }),
			fill: (name: string, value: string) => interact(name, { kind: "input", value }),
		}
	})

/** A fresh browser, temporary profile and both Rune surfaces for one independent flow. */
export const runeFlow = <E>(
	steps: (flow: Effect.Success<ReturnType<typeof mount>>) => Effect.Effect<void, E>,
	options?: Parameters<typeof withBrowser<E>>[1],
) =>
	withBrowser(
		(browser, memory) => mount(browser, memory).pipe(Effect.flatMap(steps), Effect.scoped),
		options,
	)
