import { waitFor } from "./wait-for.ts"
import { backdropOf, ProfileId, SplitId } from "@bark/protocol"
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
			{ _tag: "SelectTab", id: first.id },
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
		const edge = (yield* Queue.take(patches)).put.find((n) => n.attrs.class === "sidebar-edge")!
		const state = sidebar(2)
		yield* shell.state(state)
		const { put } = yield* Queue.take(patches)
		const first = state.tabs[0]!
		const tab = put.find((i) => i.attrs.label === first.title)!
		const button = put.find((i) => i.attrs.label === "New")!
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
		const split = { id: SplitId.make("s"), tabs: state.tabs.map((t) => t.id), sizes: [0.3, 0.3, 0.4] }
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
		expect(shell.sent).toEqual([{ _tag: "SelectTab", id: state.tabs[1]!.id }])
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

it("previews the hovered split edge, clears on exit and sends only a valid edge drop", async () => {
	const base = sidebar(5)
	const tab = base.tabs[4]!.id
	const state = { ...base, overlay: { _tag: "SplitDrop" as const, tab } }
	const { doc, patches } = documentFixture("view=overlay", state)
	const send = vi.fn()
	const route = splitDrag(
		() => doc,
		() => state,
		send,
	)
	const motion = (x: number, kind: "dragover" | "drop" = "dragover") =>
		route({ id: 42, kind, value: "split-panes", x, rect: [260, 8, 1440, 900] })
	try {
		await waitFor(() => expect(doc.find("split-drop-left")).toBeDefined())
		motion(1)
		await waitFor(() => expect(doc.find("split-drop-preview")).toBeDefined())
		const preview = () =>
			patches
				.flatMap((p) => {
					const patch: Patch = JSON.parse(p)
					return patch.put
				})
				.findLast((item) => item.attrs.class?.includes("split-drop-preview"))
		expect(preview()?.attrs).toMatchObject({ left: "0", width: "720", height: "900" })
		motion(1200)
		await waitFor(() => expect(preview()?.attrs.left).toBe("720"))
		motion(720)
		await waitFor(() => expect(doc.find("split-drop-preview")).toBeUndefined())
		motion(720, "drop")
		motion(1300, "drop")
		expect(send).toHaveBeenCalledExactlyOnceWith({ _tag: "SplitWithTab", id: tab, side: "Right" })
		state.splits = [
			{
				id: SplitId.make("full"),
				tabs: base.tabs.slice(0, 4).map((t) => t.id),
				sizes: [0.25, 0.25, 0.25, 0.25],
			},
		]
		motion(1, "drop")
		expect(send).toHaveBeenCalledTimes(1)
	} finally {
		doc.dispose()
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
