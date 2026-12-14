import { FolderId, type PinnedFolder, type Tab, TabId } from "@bark/protocol"
import { HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Effect, Layer } from "effect"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "./App.ts"
import { TAB_DRAG } from "./SplitDrop.ts"
import { TestHtmlHost, TestShell, testBrowser, testShell } from "./test-shell.ts"

const tab: Tab = {
	id: TabId.make("today"),
	url: "https://today.example/",
	title: "Today",
	zone: "Today",
	folder: null,
	favicon: null,
	tint: null,
	color: null,
	loading: false,
	canGoBack: false,
	canGoForward: false,
	audible: false,
	muted: false,
	problem: null,
	waking: false,
	asleep: false,
	snapshot: null,
	certificateError: false,
	name: null,
}
const folder: PinnedFolder = {
	id: FolderId.make("work"),
	profile: testBrowser.activeProfileId,
	name: "Work",
	collapsed: true,
	parent: null,
	at: 0,
}
const state = { ...testBrowser, tabs: [tab], folders: [folder] }
const source = Locator.attr("data-tab", tab.id)
const header = Locator.attr("title", "Expand Pinned")
const data = { [TAB_DRAG]: tab.id }
const move = { _tag: "MovePinnedTab", id: tab.id, folder: null, index: 0 }

afterEach(() => {
	vi.unstubAllGlobals()
})

const mount = Effect.gen(function* () {
	vi.stubGlobal("localStorage", undefined)
	const shell = yield* TestShell
	yield* shell.state(state)
	const play = yield* HtmlPlay.make(App, {})
	const expectCollapsed = () => {
		expect(play.root.get(header).attrs?.["aria-expanded"]).toBe("false")
		expect(play.root.get(Locator.attr("class", "pinned-zone collapsed")).props?.inert).toBe(true)
	}
	return { shell, play, expectCollapsed }
})

const run = <E>(program: Effect.Effect<void, E, Effect.Services<typeof mount>>) =>
	program.pipe(
		Effect.scoped,
		Effect.provide(Layer.mergeAll(TestHost.layer(), TestHtmlHost, testShell())),
		Effect.runPromise,
	)

it("pins a tab at the collapsed header without revealing the list during or after the drag", () =>
	run(
		Effect.gen(function* () {
			const { play, shell, expectCollapsed } = yield* mount
			yield* play.click(Locator.attr("title", "Collapse Pinned"))
			yield* play.fire(source, "dragstart")
			expectCollapsed()
			yield* play.fire(header, "dragover")
			expectCollapsed()
			yield* play.drop(header, { data })
			expectCollapsed()
			yield* play.fire(source, "dragend", { dropped: true })
			expect(shell.sent).toContainEqual(move)
			yield* shell.state({ ...state, tabs: [{ ...tab, zone: "Pinned" }] })
			yield* TestHost.settle
			expectCollapsed()
			yield* play.click(header)
			yield* play
				.expect(Locator.attr("title", "Collapse Pinned"))
				.toHaveAttribute("aria-expanded", "true")
		}),
	))

it("keeps Pinned folded when the drag is cancelled over its header", () =>
	run(
		Effect.gen(function* () {
			const { play, shell, expectCollapsed } = yield* mount
			yield* play.click(Locator.attr("title", "Collapse Pinned"))
			const row = play.root.get(source)
			yield* play.fire(source, "dragstart")
			yield* play.fire(header, "dragover")
			expectCollapsed()
			// Chromium sends dragend to the original row, even if a replacement looks identical.
			expect(play.root.get(source)).toBe(row)
			yield* play.fire(source, "dragend", { dropped: false })
			expectCollapsed()
			expect(shell.sent).toContainEqual({ _tag: "EndedTabDrag" })
			expect(shell.sent).not.toContainEqual(move)
		}),
	))

it("keeps Pinned open and its folder closed when dropping into the folder", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const target = Locator.attr("title", folder.name)
			const box = { height: 30, y: 20, width: 200, x: 10 }
			yield* play.fire(source, "dragstart")
			yield* play.fire(target, "dragover", box)
			expect(play.root.get(Locator.attr("class", "pinned-zone")).props?.inert).toBe(false)
			yield* play.expect(target).toHaveAttribute("aria-expanded", "false")
			yield* play.drop(target, { data, ...box })
			yield* play.expect(target).toHaveAttribute("aria-expanded", "false")
			expect(shell.sent).toContainEqual({ ...move, folder: folder.id })
			expect(shell.sent).not.toContainEqual({ _tag: "ToggleFolderCollapsed", id: folder.id })
		}),
	))

it("offers an empty drop target even if the last pin was removed while collapsed", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* play.click(Locator.attr("title", "Collapse Pinned"))
			yield* shell.state({ ...state, folders: [] })
			const hint = Locator.text("Drop here to pin")
			yield* play.expect(hint).toBeAbsent()
			const row = play.root.get(source)
			yield* play.fire(source, "dragstart")
			expect(play.root.get(source)).toBe(row)
			expect(play.root.get(Locator.attr("class", "pinned-zone empty")).props?.inert).toBe(false)
			yield* play.drop(hint, { data })
			expect(shell.sent).toContainEqual(move)
			yield* play.expect(hint).toBeAbsent()
		}),
	))
