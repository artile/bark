import { waitFor } from "./wait-for.ts"
import {
	backdropOf,
	type BrowserState,
	FolderId,
	ProfileId,
	SPLIT_GAP,
	SplitDropTarget,
	SplitId,
} from "@bark/protocol"
import { Effect, Queue } from "effect"
import { expect, it, vi } from "vitest"
import { TestShell, testShell } from "../test-shell.ts"
import { documentFixture, sidebar, selected as withSelection } from "./fixture.ts"
import type { Patch } from "./Host.ts"
import { grainOpacity } from "../theme.ts"
import { splitDrag } from "./SplitDrag.ts"
import { mountShell } from "./Shell.ts"

it("patches only the changed rows and keeps presses bound across moves and removal", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const press = yield* mountShell((patch) => Queue.offerUnsafe(patches, patch))
		yield* Queue.take(patches)
		const state = sidebar(100)
		const first = state.tabs[0]!
		const second = state.tabs[1]!
		yield* shell.state(state)
		const initial = yield* Queue.take(patches)
		const button = initial.put.find((item) => item.attrs.label === first.title)!
		const close = initial.put.find((item) => item.attrs.label === "Close " + first.title)!
		const list = initial.put.find((item) => item.attrs.virtual)!
		expect(list.children).toHaveLength(100)
		yield* shell.state(withSelection(state, second.id))
		const selected = yield* Queue.take(patches)
		expect(selected.drop.some((id) => list.children.includes(id))).toBe(false)
		expect(
			selected.put
				.filter((item) => item.tag === "li")
				.map((item) => item.id)
				.sort(),
		).toEqual(list.children.slice(0, 2).sort())
		expect(selected.put.length).toBeLessThan(10)
		yield* shell.state(
			withSelection(
				{
					...state,
					tabs: [second, first, ...state.tabs.slice(2)],
				},
				second.id,
			),
		)
		const moved = yield* Queue.take(patches)
		expect(moved.put.find((item) => item.id === list.id)?.children.slice(0, 2)).toEqual(
			list.children.slice(0, 2).reverse(),
		)
		expect(moved.drop).toEqual([])
		expect(press({ id: button.id, kind: "click" })).toBe(true)
		expect(press({ id: close.id, kind: "click" })).toBe(true)
		yield* shell.state(withSelection({ ...state, tabs: state.tabs.slice(1) }, second.id))
		const removed = yield* Queue.take(patches)
		expect(removed.drop).toContain(button.id)
		expect(press({ id: button.id, kind: "click" })).toBe(false)
		expect(shell.sent).toEqual([
			{ _tag: "SelectTab", id: first.id, pressed: true },
			{ _tag: "CloseTab", id: first.id },
		])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("tells the tab list to glide when the tabs' arrangement changes, and for nothing else", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		yield* mountShell((patch) => Queue.offerUnsafe(patches, patch))
		yield* Queue.take(patches)
		const state = sidebar(3)
		const [first, second, third] = state.tabs
		const glides = (patch: Patch) => patch.put.flatMap((item) => item.attrs.glide ?? [])
		yield* shell.state(state)
		expect(glides(yield* Queue.take(patches))).toEqual([])
		yield* shell.state(withSelection(state, second!.id))
		expect(glides(yield* Queue.take(patches))).toEqual([])
		const retitled = { ...state, tabs: [{ ...first!, title: "Renamed" }, second!, third!] }
		yield* shell.state(withSelection(retitled, second!.id))
		expect(glides(yield* Queue.take(patches))).toEqual([])
		const moved = { ...retitled, tabs: [second!, retitled.tabs[0]!, third!] }
		yield* shell.state(withSelection(moved, second!.id))
		const glide = yield* Queue.take(patches)
		expect(glides(glide)).toEqual(["1"])
		expect(glide.put.find((item) => item.attrs.glide)?.attrs.class).toContain("tab-scroll")
		// The mark is the flush's own: the next one that redraws the list carries a new number or none.
		yield* shell.state(withSelection({ ...moved, tabs: moved.tabs.slice(1) }, second!.id))
		expect(glides(yield* Queue.take(patches))).toEqual(["2"])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("routes measured anchors, secondary clicks, middle clicks and resizes through App", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const input = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		const opening = (yield* Queue.take(patches)).put
		const edge = opening.find((n) => n.attrs.class === "sidebar-edge")!
		const state = sidebar(2)
		yield* shell.state(state)
		const { put } = yield* Queue.take(patches)
		const first = state.tabs[0]!
		const tab = put.find((i) => i.attrs.label === first.title)!
		// The New button is drawn before the state arrives and is not sent again once it is unchanged.
		const button = [...opening, ...put].find((i) => i.attrs.label === "New")!
		input({ kind: "contextmenu", id: tab.id, x: 16.5, y: 173 })
		input({ kind: "mouseup", id: tab.id })
		input({ kind: "click", id: button.id, rect: [222, 514, 28, 28] })
		input({ kind: "resizeStart", id: edge.id })
		input({ kind: "resize", id: edge.id, x: 30 })
		input({ kind: "resizeEnd", id: edge.id })
		yield* Effect.sleep(30)
		expect(shell.sent).toEqual(
			expect.arrayContaining([
				{ _tag: "ShowTabMenu", id: first.id, x: 17, y: 173 },
				{ _tag: "CloseTab", id: first.id },
				{ _tag: "ShowNewMenu", anchor: { x: 222, y: 514, width: 28, height: 28 } },
				{ _tag: "BeginSidebarResize" },
				{ _tag: "ResizeSidebar", width: 290 },
				{ _tag: "EndSidebarResize" },
			]),
		)
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("snaps a slow drag of the sidebar's edge to 228 with a tick, and hides it below 82 keeping the width", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const input = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		const edge = (yield* Queue.take(patches)).put.find((n) => n.attrs.class === "sidebar-edge")!
		yield* shell.state({ ...sidebar(2), sidebarWidth: 260 })
		yield* Queue.take(patches)
		input({ kind: "resizeStart", id: edge.id, at: 0 })
		// 30 points in a second: slow, and 2 from 228.
		input({ kind: "resize", id: edge.id, x: -30, at: 1000 })
		input({ kind: "resize", id: edge.id, x: -200, at: 2000 })
		input({ kind: "resizeEnd", id: edge.id })
		yield* Effect.sleep(30)
		const sized = shell.sent.filter((c) =>
			["ResizeSidebar", "PlayHaptic", "HideSidebarByDrag"].includes(c._tag),
		)
		expect(sized).toEqual([
			{ _tag: "ResizeSidebar", width: 228 },
			{ _tag: "PlayHaptic", pattern: "Alignment" },
			{ _tag: "HideSidebarByDrag", width: 260 },
		])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

/** The sidebar's labels at `sidebarWidth`, and a way to press one. */
const sidebarLabels = (sidebarWidth: number) =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const input = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		yield* shell.state({ ...sidebar(2), sidebarWidth })
		const { put } = yield* Queue.take(patches)
		return { put, input, shell }
	})

it('drops the sidebar toggle and Reload into a "…" below 212 points', () =>
	Effect.gen(function* () {
		const wide = yield* sidebarLabels(212)
		expect(wide.put.map((i) => i.attrs.label)).toEqual(
			expect.arrayContaining(["Hide Sidebar", "Back", "Forward", "Reload"]),
		)
		expect(wide.put.some((i) => i.attrs.label === "More Navigation")).toBe(false)
		const narrow = yield* sidebarLabels(211)
		const labels = narrow.put.map((i) => i.attrs.label)
		expect(labels).toEqual(expect.arrayContaining(["Back", "Forward", "More Navigation"]))
		expect(labels).not.toContain("Reload")
		expect(labels).not.toContain("Hide Sidebar")
		const more = narrow.put.find((i) => i.attrs.label === "More Navigation")!
		// Rune says where a part with an anchor was clicked by its rect, as it does for this one.
		expect(more.attrs.anchor).toBe("1")
		narrow.input({ kind: "click", id: more.id, rect: [150, 16, 28, 28] })
		yield* Effect.sleep(30)
		expect(narrow.shell.sent).toContainEqual({ _tag: "ShowNavigationMenu", x: 164, y: 30 })
		// Its buttons stay 28 point boxes however narrow: the lights' room gives instead.
		const back = narrow.put.find((i) => i.attrs.label === "Back")!
		expect(back.attrs.shrink).toBeUndefined()
		expect(wide.put.find((i) => i.attrs.label === "Back")!.attrs.shrink).toBe("1")
		// The lights keep their whole room, which the system's or the drawn ones fill to 64 points in, and
		// the row's gaps go: at 164, 148 points inside, the lights and three buttons just fit.
		const row = narrow.put.find((i) => i.attrs.class?.split(" ").includes("titlebar"))!
		expect(row.attrs.gap).toBe("0")
		const lights = narrow.put.find((i) => i.attrs.class === "traffic-lights")!
		expect(lights.attrs).toMatchObject({ width: "64" })
		expect(lights.attrs.shrink).toBeUndefined()
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("uses the source payload and the lower half of a tab as a drop after that tab", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const input = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const state = sidebar(3)
		yield* shell.state(state)
		const { put } = yield* Queue.take(patches)
		const ids = put.find((i) => i.attrs.virtual)!.children
		const target = { id: ids[1]!, rect: [8, 231, 244, 36] as const, x: 60, y: 30 }
		expect(input({ kind: "drop", ...target })).toBe(false)
		input({ kind: "dragstart", id: ids[0]! })
		input({ kind: "dragover", ...target })
		input({ kind: "drop", ...target })
		input({ kind: "dragend", id: ids[0]! })
		yield* Effect.sleep(30)
		expect(shell.sent).toContainEqual({ _tag: "MoveTab", id: state.tabs[0]!.id, zone: "Today", index: 1 })
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("holds a dropped tab's card where it was let go until the shell moves the tab, or a while", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches: Array<Patch> = []
		const input = yield* mountShell((patch) => {
			patches.push(patch)
		})
		const state = sidebar(3)
		yield* shell.state(state)
		yield* Effect.promise(() =>
			waitFor(() => expect(patches.some((p) => p.put.some((i) => i.attrs.virtual))).toBe(true)),
		)
		const ids = patches.flatMap((p) => p.put).find((i) => i.attrs.virtual)!.children
		const ghost = () =>
			patches.flatMap((p) => p.put).find((i) => i.attrs.class?.split(" ").includes("drag-ghost"))
		const gone = (id: number) => patches.some((p) => p.drop.includes(id))
		const target = { id: ids[1]!, rect: [8, 231, 244, 36] as const, x: 60, y: 30 }
		const drop = () => {
			input({ kind: "dragstart", id: ids[0]! })
			input({ kind: "dragover", ...target })
			input({ kind: "drop", ...target })
			input({ kind: "dragend", id: ids[0]! })
		}

		// Nothing answers: the card waits at the pointer, then goes on its own.
		drop()
		const unanswered = yield* Effect.promise(() => waitFor(() => ghost()!.id))
		yield* Effect.sleep(150)
		expect(gone(unanswered)).toBe(false)
		yield* Effect.promise(() => waitFor(() => expect(gone(unanswered)).toBe(true), 1000))

		// The shell moves the tab: the card goes in the patch that moves its row, which flies from it.
		patches.length = 0
		drop()
		const answered = yield* Effect.promise(() => waitFor(() => ghost()!.id))
		yield* Effect.sleep(30)
		expect(gone(answered)).toBe(false)
		yield* shell.state({ ...state, tabs: [state.tabs[1]!, state.tabs[0]!, state.tabs[2]!] })
		yield* Effect.promise(() => waitFor(() => expect(gone(answered)).toBe(true), 300))
		const moved = patches.find((p) => p.drop.includes(answered))!
		expect(moved.put.find((i) => i.attrs.virtual)?.children.slice(0, 2)).toEqual([ids[1], ids[0]])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("4 seconds"), Effect.runPromise))

it("ticks each time a drag in the sidebar would drop somewhere new, and not where it began", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const input = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		yield* shell.state(sidebar(4))
		const { put } = yield* Queue.take(patches)
		const ids = put.find((i) => i.attrs.virtual)!.children
		const over = (row: number, y: number) =>
			input({ kind: "dragover", id: ids[row]!, rect: [8, 195 + row * 36, 244, 36] as const, x: 60, y })
		input({ kind: "dragstart", id: ids[0]! })
		over(1, 5)
		over(1, 30)
		over(1, 31)
		over(2, 30)
		input({ kind: "dragend", id: ids[0]! })
		yield* Effect.sleep(30)
		expect(shell.sent.filter((c) => c._tag === "PlayHaptic")).toEqual([
			{ _tag: "PlayHaptic", pattern: "Generic" },
			{ _tag: "PlayHaptic", pattern: "Generic" },
		])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("keeps theme paint, glyphs and geometry native when the address bar moves", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const state = sidebar(2)
		yield* shell.state(state)
		const light = yield* Queue.take(patches)
		expect(light.put.find((n) => n.attrs.class === "tab active")?.attrs).toMatchObject({
			fill: "ink-card",
			height: "36",
			radius: "17",
		})
		expect(light.put.some((n) => n.attrs.glyph === "icon-sidebar")).toBe(true)
		expect(light.put.some((n) => "style" in n.attrs)).toBe(false)
		yield* shell.state({ ...state, appearance: "Dark", addressBar: "TopBar", sidebarWidth: 310 })
		const dark = yield* Queue.take(patches)
		expect(dark.put.find((n) => n.attrs.scheme === "dark")?.attrs["ink-card"]).toBe("#ffffff1c")
		expect(dark.put.find((n) => n.attrs.class === "top-bar")?.attrs).toMatchObject({
			left: "310",
			top: "8",
			height: "44",
		})
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("commits profile swipes and resizes only the adjoining panes of a split", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const input = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const state = sidebar(3)
		const other = {
			...state.profiles[0]!,
			id: ProfileId.make("work"),
			name: "Work",
			tabs: [],
			activeTabId: null,
		}
		const split = {
			id: SplitId.make("s"),
			tabs: state.tabs.map((t) => t.id),
			sizes: [0.3, 0.3, 0.4],
			orientation: "Horizontal" as const,
		}
		yield* shell.state({ ...state, profiles: [...state.profiles, other], splits: [split] })
		const { put } = yield* Queue.take(patches)
		const id = put.filter((i) => i.attrs.class === "split-divider")[1]!.id
		const viewport = put.find((i) => i.attrs.class === "profile-viewport")!
		input({ kind: "splitStart", id })
		input({ kind: "split", id, x: 50, width: 1016 })
		input({ kind: "splitEnd", id })
		input({ kind: "swipe", id: viewport.id, x: 140 })
		const moving = yield* Queue.take(patches)
		expect(moving.put).toHaveLength(1)
		expect(moving.put[0]?.attrs).toMatchObject({
			class: "profile-track",
			origin: "0",
			position: String(140 / state.sidebarWidth),
		})
		input({ kind: "swipe", id: viewport.id, x: 130 })
		const settled = yield* Queue.take(patches)
		expect(settled.put[0]?.attrs).toMatchObject({ position: "1", settle: "1" })
		yield* Effect.sleep(30)
		expect(shell.sent).toContainEqual({ _tag: "SelectProfile", id: other.id })
		expect(shell.sent).toContainEqual({
			_tag: "ResizeSplit",
			id: split.id,
			sizes: [0.3, expect.closeTo(0.35), expect.closeTo(0.35)],
		})
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("stacks a vertical split's panes and resizes them along its height", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const input = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const state = sidebar(2)
		const split = {
			id: SplitId.make("s"),
			tabs: state.tabs.map((t) => t.id),
			sizes: [0.5, 0.5],
			orientation: "Vertical" as const,
		}
		yield* shell.state({ ...state, splits: [split] })
		const { put } = yield* Queue.take(patches)
		expect(put.find((i) => i.attrs.class === "split-panes vertical")?.attrs.axis).toBe("column")
		const divider = put.find((i) => i.attrs.class === "split-divider")!
		expect(divider.attrs).toMatchObject({
			splitAxis: "y",
			height: String(SPLIT_GAP),
			grip: "36 2 ink-muted",
		})
		input({ kind: "splitStart", id: divider.id })
		// Across the page counts for nothing; down it, a tenth of what the two panes share.
		const room = 620 - SPLIT_GAP
		input({ kind: "split", id: divider.id, x: 300, y: room / 10, width: 1000, height: 620 })
		input({ kind: "splitEnd", id: divider.id })
		yield* Effect.sleep(30)
		expect(shell.sent).toContainEqual({
			_tag: "ResizeSplit",
			id: split.id,
			sizes: [expect.closeTo(0.6), expect.closeTo(0.4)],
		})
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("keeps paint changes at the root and rejects late presses inside a hidden sidebar", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const press = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const state = sidebar(1000)
		yield* shell.state(state)
		const initial = yield* Queue.take(patches)
		const button = initial.put.find((n) => n.attrs.label === "Document 1")!
		const dark = { ...state, appearance: "Dark" as const }
		yield* shell.state(dark)
		const repaint = yield* Queue.take(patches)
		expect(repaint.drop).toEqual([])
		expect(repaint.put.map((n) => n.attrs.scheme)).toEqual(["dark"])
		yield* shell.state({ ...dark, sidebarVisible: false })
		yield* Queue.take(patches)
		expect(press({ id: button.id, kind: "click" })).toBe(false)
		expect(shell.sent).toEqual([])
		yield* shell.state(dark)
		yield* Queue.take(patches)
		expect(press({ id: button.id, kind: "click" })).toBe(true)
		expect(shell.sent).toEqual([{ _tag: "SelectTab", id: state.tabs[1]!.id, pressed: true }])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("only changes grain during a drag and refreshes the ink when the scheme changes with it", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const state = sidebar(100)
		const set = (grain: number, scheme: "Light" | "Dark") =>
			shell.state({
				...state,
				themes: state.themes.map((t) => ({
					...t,
					look: { _tag: "Fixed", backdrop: { ...backdropOf(t, scheme), scheme, grain } },
				})),
			})
		yield* set(0, "Light")
		const first = (yield* Queue.take(patches)).put.find((n) => n.attrs.scheme)!
		yield* set(0.7, "Light")
		const drag = yield* Queue.take(patches)
		expect(drag.put).toEqual([{ ...first, attrs: { ...first.attrs, grain: String(grainOpacity(0.7)) } }])
		expect(first.attrs.grain).toBe("0")
		yield* set(0.3, "Dark")
		const switched = yield* Queue.take(patches)
		expect(switched.put[0]?.attrs).toMatchObject({ scheme: "dark", grain: String(grainOpacity(0.3)) })
		expect(switched.put[0]?.attrs["ink-text"]).not.toBe(first.attrs["ink-text"])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("routes the page's drag to where it would land, telling the shell only of changes", () => {
	const base = sidebar(5)
	const tab = base.tabs[4]!.id
	let state: BrowserState = { ...base, overlay: { _tag: "SplitDrop" as const, tab, target: null } }
	const send = vi.fn()
	const route = splitDrag(() => state, send)
	const rect: [number, number, number, number] = [260, 8, 1000, 600]
	const motion = (x: number, y: number, kind: "dragover" | "drop" = "dragover") =>
		route({ id: 42, kind, value: "split-panes", x, y, rect })
	const bottom = SplitDropTarget.cases.Insert.make({ index: 1, orientation: "Vertical" })
	motion(500, 580)
	motion(510, 585)
	expect(send.mock.calls).toEqual([[{ _tag: "HoverSplitDrop", target: bottom }]])
	state = { ...state, overlay: { _tag: "SplitDrop", tab, target: bottom } }
	// Next to the sidebar the drag is still the sidebar's.
	motion(10, 300)
	expect(send).toHaveBeenLastCalledWith({ _tag: "HoverSplitDrop", target: null })
	motion(500, 580, "drop")
	expect(send).toHaveBeenLastCalledWith({ _tag: "DropInSplit", id: tab, target: bottom })
	state = {
		...state,
		splits: [
			{
				id: SplitId.make("full"),
				tabs: base.tabs.slice(0, 4).map((t) => t.id),
				sizes: [0.25, 0.25, 0.25, 0.25],
				orientation: "Horizontal" as const,
			},
		],
	}
	const calls = send.mock.calls.length
	motion(45, 300, "drop")
	expect(send).toHaveBeenCalledTimes(calls)
})

it("lays the drop preview where the drop would land over the page", () => {
	const base = sidebar(2)
	const target = SplitDropTarget.cases.Insert.make({ index: 0, orientation: "Vertical" })
	const state: BrowserState = { ...base, overlay: { _tag: "SplitDrop", tab: base.tabs[1]!.id, target } }
	const { doc, patches } = documentFixture("view=overlay", state)
	try {
		return waitFor(() => {
			const preview = patches
				.flatMap((p) => {
					const patch: Patch = JSON.parse(p)
					return patch.put
				})
				.findLast((item) => item.attrs.class?.includes("split-drop-preview"))
			expect(preview?.attrs).toMatchObject({ left: "0", top: "0", radius: "10" })
			expect(Number(preview?.attrs.height)).toBeLessThan(Number(preview?.attrs.width))
		}).finally(() => doc.dispose())
	} catch (error) {
		doc.dispose()
		throw error
	}
})

it("keeps the dragged row's element when the drag adds the empty zones", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		const input = yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		yield* shell.state(sidebar(3))
		const { put } = yield* Queue.take(patches)
		const rows = put.find((i) => i.attrs.virtual)!.children
		expect(input({ kind: "dragstart", id: rows[0]! })).toBe(true)
		const started = yield* Queue.take(patches)
		// Rune holds the drag on the pressed element. A rebuilt row would end it without a drop.
		expect(started.drop).toEqual([])
		expect(started.put.map((item) => item.attrs.class)).toEqual(
			expect.arrayContaining(["favorites-zone empty", "pinned-zone empty"]),
		)
		expect(input({ kind: "dragend", id: rows[0]! })).toBe(true)
		yield* Effect.sleep(30)
		expect(shell.sent).toContainEqual({ _tag: "EndedTabDrag" })
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("asks the main window to focus and select a name field in the patch that shows it", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const state = sidebar(2)
		yield* shell.state(state)
		yield* Queue.take(patches)
		const field = (renaming: string) =>
			Effect.gen(function* () {
				yield* shell.state({
					...state,
					renamingTab: state.tabs.find((tab) => tab.id === renaming)!.id,
				})
				// The field arrives first, the requests with the commands that follow its render.
				let asked: Patch["put"][number] | undefined
				while (asked?.attrs.takeSelection === undefined)
					asked = (yield* Queue.take(patches)).put.find((item) => item.tag === "input") ?? asked
				return asked.attrs
			})
		const first = yield* field("0")
		expect(first).toMatchObject({ takeFocus: expect.any(String), takeSelection: expect.any(String) })
		const second = yield* field("1")
		// Each request is new to Rune, even on a field with the same shape.
		expect(second.takeFocus).not.toBe(first.takeFocus)
		expect(second.takeSelection).not.toBe(first.takeSelection)
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("falls back to a tab's first character whole, an emoji or a flag included", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		yield* mountShell((patch) => Queue.offerUnsafe(patches, patch))
		yield* Queue.take(patches)
		const state = sidebar(3)
		const titles = ["🇩🇪 Berlin", "👩‍💻 Notes", "éclair"]
		const tabs = state.tabs.map((tab, i) => ({
			...tab,
			title: titles[i]!,
			favicon: "https://example.org/favicon.ico",
		}))
		yield* shell.state({ ...state, tabs })
		const patch = yield* Queue.take(patches)
		expect(patch.put.flatMap((item) => item.attrs.monogram ?? [])).toEqual(["🇩🇪", "👩‍💻", "É"])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("lays Favorites out as Arc does: even rows of tiles at least 47 wide", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const favorites = (count: number, width: number) => {
			const state = sidebar(count + 1)
			return withSelection(
				{
					...state,
					sidebarWidth: width,
					tabs: state.tabs.map((tab, i) =>
						i < count ? { ...tab, zone: "Favorite" as const } : tab,
					),
				},
				String(count),
			)
		}
		const columns = (put: Patch["put"]) => put.find((i) => i.attrs.class === "favorites")?.attrs.columns
		yield* shell.state(favorites(5, 347))
		// Five go 3 + 2, not 4 + 1.
		expect(columns((yield* Queue.take(patches)).put)).toBe("3")
		yield* shell.state(favorites(7, 347))
		expect(columns((yield* Queue.take(patches)).put)).toBe("4")
		yield* shell.state(favorites(4, 200))
		expect(columns((yield* Queue.take(patches)).put)).toBe("2")
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("marks one open row when a shut folder holds the open tab, and keeps its row while ⌘T's bar is open", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const nodes = new Map<number, Patch["put"][number]>()
		const take = Effect.map(Queue.take(patches), (patch) => {
			for (const id of patch.drop) nodes.delete(id)
			for (const item of patch.put) nodes.set(item.id, item)
		})
		const followed = () =>
			[...nodes.values()]
				.filter((i) => i.attrs.follow !== undefined)
				.map((i) => [i.attrs.class, i.attrs.follow])
		const base = sidebar(4)
		const folder = FolderId.make("f")
		const state = withSelection(
			{
				...base,
				tabs: base.tabs.map((tab, i) =>
					i === 1 ? { ...tab, zone: "Pinned" as const, folder } : tab,
				),
				folders: [
					{
						id: folder,
						profile: base.activeProfileId,
						name: "Shut",
						collapsed: true,
						parent: null,
						at: 0,
					},
				],
			},
			"1",
		)
		yield* shell.state(state)
		yield* take
		// The row under the shut folder's header, not the copy folded away inside it. The mark names the
		// tab, so the host knows the same tab's row in the opened folder for the same open row.
		const open = state.tabs[1]!.id
		expect(followed()).toEqual([["tab active", open]])
		const under = [...nodes.values()].filter((i) => i.attrs.label === "Document 1")
		expect(under).toHaveLength(2)
		const unfolded = { ...state, folders: state.folders.map((f) => ({ ...f, collapsed: false })) }
		yield* shell.state(unfolded)
		yield* take
		expect(followed()).toEqual([["tab active", open]])
		yield* shell.state(state)
		yield* take
		expect(followed()).toEqual([["tab active", open]])
		yield* shell.state({ ...state, overlay: { _tag: "Palette", mode: "NewTab" } })
		yield* take
		expect(followed()).toEqual([["new-tab opening", "new-tab"]])
		expect([...nodes.values()].filter((i) => i.attrs.label === "Document 1")).toHaveLength(2)
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))

it("marks the open row for the list to bring into view, and New Tab while ⌘T's bar is open", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const patches = yield* Queue.unbounded<Patch>()
		yield* mountShell((p) => Queue.offerUnsafe(patches, p))
		yield* Queue.take(patches)
		const nodes = new Map<number, Patch["put"][number]>()
		const take = Effect.map(Queue.take(patches), (patch) => {
			for (const id of patch.drop) nodes.delete(id)
			for (const item of patch.put) nodes.set(item.id, item)
		})
		const followed = () =>
			[...nodes.values()]
				.filter((i) => i.attrs.follow !== undefined)
				.map((i) => [i.attrs.class, i.attrs.follow])
		const state = sidebar(60)
		yield* shell.state(state)
		yield* take
		expect([...nodes.values()].filter((i) => i.attrs.followList === "1")).toHaveLength(1)
		expect(followed()).toEqual([["tab active", state.tabs[0]!.id]])
		const row = (title: string) =>
			[...nodes.values()].find(
				(i) => i.tag === "li" && nodes.get(i.children[0]!)?.attrs.label === title,
			)
		yield* shell.state(withSelection(state, "45"))
		yield* take
		expect(row("Document 45")?.attrs.follow).toBe(state.tabs[45]!.id)
		expect(row("Document 0")?.attrs.follow).toBeUndefined()
		// A tab opened behind the page is brought into view too, and the open row stays open.
		yield* shell.state({ ...withSelection(state, "45"), openedBehind: state.tabs[50]!.id })
		yield* take
		expect(row("Document 50")?.attrs.followBehind).toBe("1")
		expect(row("Document 45")?.attrs.follow).toBe(state.tabs[45]!.id)
		yield* shell.state({
			...withSelection(state, "45"),
			openedBehind: state.tabs[50]!.id,
			overlay: { _tag: "Palette", mode: "NewTab" },
		})
		yield* take
		expect(followed()).toEqual([["new-tab opening", "new-tab"]])
	}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("3 seconds"), Effect.runPromise))
