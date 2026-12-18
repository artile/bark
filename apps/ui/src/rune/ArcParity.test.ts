import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Effect, Queue } from "effect"
import { expect, it } from "vitest"
import { TestShell, testShell } from "../test-shell.ts"
import { documentFixture, selected, sidebar } from "./fixture.ts"
import type { Patch } from "./Host.ts"
import { mountShell } from "./Shell.ts"
import { waitFor } from "./wait-for.ts"

const dir = process.env.BARK_ARC_PARITY
const binary = join(import.meta.dirname, "../../../shell/dist/rune/release/bark-rune")
type Item = Patch["put"][number]

function scene(patches: readonly Patch[]) {
	const nodes = new Map<number, Item>()
	for (const patch of patches) {
		if (patch.snapshot) nodes.clear()
		for (const id of patch.drop) nodes.delete(id)
		for (const node of patch.put) nodes.set(node.id, node)
	}
	return [...nodes.values()]
}

function capture(name: string, nodes: Item[], hover?: number) {
	if (!dir) return
	mkdirSync(dir, { recursive: true })
	const base = join(dir, name)
	const args = [
		"--fixture",
		"--size",
		"1440x900",
		"--scale",
		"2",
		"--tree",
		base + ".json",
		"--snap",
		base + ".png",
	]
	if (hover !== undefined) {
		const file = base + "-input.json"
		writeFileSync(file, JSON.stringify([{ t: 0.1, type: "move", key: String(hover) }]))
		args.push("--script", file, "--at", "0.5")
	}
	execFileSync(binary, args, { input: JSON.stringify({ put: nodes, drop: [] }) + "\n", timeout: 15000 })
}

it.each(["Light", "Dark"] as const)(
	"projects a %s sidebar with four Favorites per row and a tab hover",
	(appearance) =>
		Effect.gen(function* () {
			const shell = yield* TestShell
			const patches = yield* Queue.unbounded<Patch>()
			yield* mountShell((patch) => Queue.offerUnsafe(patches, patch))
			const first = yield* Queue.take(patches)
			const base = sidebar(16)
			const state = selected(
				{
					...base,
					appearance,
					sidebarWidth: 252,
					tabs: base.tabs.map((tab, i) => ({
						...tab,
						zone: i < 8 ? "Favorite" : tab.zone,
						audible: i === 10,
					})),
				},
				"0",
			)
			yield* shell.state(state)
			const nodes = scene([first, yield* Queue.take(patches)])
			const byClass = (name: string) => nodes.filter((n) => n.attrs.class?.split(" ").includes(name))
			expect(byClass("favorites")[0]?.attrs.columns).toBe("4")
			expect(byClass("favorite-select")).toHaveLength(8)
			expect(byClass("tab-sound")).toHaveLength(1)
			const tab = nodes.find((n) => n.attrs.label === "Document 9")
			expect(tab).toBeDefined()
			capture("sidebar-" + appearance, nodes)
			capture("hover-" + appearance, nodes, tab!.id)
		}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("30 seconds"), Effect.runPromise),
	35000,
)

it.each(["CurrentTab", "NewTab"] as const)(
	"projects the %s command bar and keeps its input during edits",
	async (mode) => {
		const { doc, patches } = documentFixture("view=overlay", {
			...sidebar(4),
			appearance: "Dark",
			overlay: { _tag: "Palette", mode },
		})
		const current = () => scene(patches.map((line): Patch => JSON.parse(line)))
		try {
			await waitFor(() =>
				expect(current().find((n) => n.tag === "input" && n.attrs.autofocus)).toBeDefined(),
			)
			const input = current().find((n) => n.tag === "input" && n.attrs.autofocus)
			expect(input).toBeDefined()
			capture(mode, current())
			doc.input({ kind: "input", id: input!.id, value: "sample", inputType: "insertText" })
			await waitFor(() => expect(current().find((n) => n.id === input!.id)?.attrs.value).toBe("sample"))
			capture(mode + "-typed", current())
		} finally {
			doc.dispose()
		}
	},
	35000,
)
