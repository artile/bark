import { waitFor } from "./wait-for.ts"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import type { Patch } from "./Host.ts"
import { documentFixture, sidebar } from "./fixture.ts"

type Item = Patch["put"][number]

/** What the native process holds after these patches, and each part's parent. */
function projected(patches: readonly string[]) {
	const items = new Map<number, Item>()
	for (const line of patches) {
		// SAFETY: the fixture records the patches this host serialized for the native process.
		const patch = JSON.parse(line) as Patch
		for (const id of patch.drop) items.delete(id)
		for (const item of patch.put) items.set(item.id, item)
	}
	const all = [...items.values()]
	const named = (name: string) => all.filter((item) => item.attrs.class?.split(" ").includes(name))
	const inside = (item: Item | undefined, tag: string) =>
		item?.children.map((id) => items.get(id)).find((child) => child?.tag === tag)
	return { all, named, inside }
}

it("centres a five-row command bar and keeps the field still while filtering", async () => {
	const { doc, patches, commands } = documentFixture("view=overlay", {
		...sidebar(8),
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		await waitFor(() => expect(doc.find("palette-keys")).toBeDefined())
		const { named, inside } = projected(patches)
		const sheet = named("palette")[0]?.attrs
		expect(sheet).toMatchObject({
			width: "765",
			left: "337.5",
			top: "281.25",
			radius: "14",
			maxHeight: "327.5",
			pivot: "0.5 0.5",
		})
		expect(named("palette-field")[0]?.attrs).toMatchObject({
			height: "62.5",
			gap: "12.25",
			"padding-left": "22.5",
			"padding-right": "56",
		})
		const query = inside(named("palette-input")[0], "input")!
		expect(query.attrs).toMatchObject({
			size: "18",
			weight: "650",
			caret: "#1687ff",
			selection: "#b8d8ff|#394bd1",
			selectionInk: "#202024|#ffffff",
			placeholderInk: "#737377|#969696",
		})
		expect(named("palette-results")[0]?.attrs).toMatchObject({
			ruleTop: "ink-line",
			scroll: "1",
			gap: "4",
			"padding-top": "6.5",
			"padding-left": "8.5",
			"padding-bottom": "10.5",
		})
		expect(named("palette-heading")[0]?.attrs.hidden).toBe("1")
		const [lit, plain] = named("palette-row")
		expect(lit?.attrs).toMatchObject({
			class: "palette-row highlighted",
			height: "46",
			radius: "8",
			fill: "#4148d7",
			color: "#ffffff",
		})
		expect(plain?.attrs.fill).toBeUndefined()
		expect(named("palette-title")[0]?.attrs).toMatchObject({ maxWidth: "480", size: "13", weight: "610" })
		const hints = named("palette-hint").map((item) => item.attrs)
		expect(hints[0]).toMatchObject({ color: "#ffffff", size: "13", axis: "row" })
		expect(hints[1]).toMatchObject({ color: "#737378|#989898", size: "13" })
		expect(inside(named("palette-keys")[0], "kbd")?.attrs).toMatchObject({
			height: "22",
			minWidth: "22",
			radius: "6",
			fill: "ink-text@0.04",
			ring: "ink-line",
			lip: "ink-line",
		})
		doc.input({ id: query.id, kind: "input", value: "https://new-site.test/" })
		await waitFor(() => expect(projected(patches).named("palette-row")).toHaveLength(1))
		expect(projected(patches).named("palette")[0]?.attrs.top).toBe(sheet?.top)
		doc.input({ id: doc.find("Keyboard Shortcuts")!, kind: "click" })
		await waitFor(() => expect(commands).toContainEqual({ _tag: "RunAction", id: "ShowShortcuts" }))
	} finally {
		doc.dispose()
	}
})

it("anchors editing to the visible sidebar and gives the selected URL the keyboard", async () => {
	const browser = { ...sidebar(2), overlay: { _tag: "Palette" as const, mode: "CurrentTab" as const } }
	const { doc, patches, controls, state } = documentFixture("view=overlay", browser)
	const sheet = () => projected(patches).named("palette")[0]?.attrs
	try {
		await waitFor(() => expect(doc.find("address-palette")).toBeDefined())
		const id = doc.find("Search or enter URL")!
		expect(sheet()).toMatchObject({
			width: "454",
			left: "8",
			top: "46",
			maxHeight: "309.5",
			pivot: "0 0",
		})
		expect(projected(patches).named("palette-field")[0]?.attrs.height).toBe("47.5")
		expect(projected(patches).all.find((item) => item.id === id)?.attrs).toMatchObject({
			value: "https://example.org/0",
			size: "13",
			autofocus: "1",
		})
		for (const action of ["focus", "select"]) {
			await waitFor(() =>
				expect(controls.map((line) => JSON.parse(line))).toContainEqual(
					expect.objectContaining({ action, data: String(id) }),
				),
			)
		}
		doc.input({ id, kind: "input", value: "new", inputType: "insertText" })
		await waitFor(() => expect(doc.find("new")).toBe(id))
		state({ ...browser, sidebarVisible: false })
		await waitFor(() => expect(sheet()?.left).toBe("337.5"))
		expect(doc.find("Search or enter URL")).toBe(id)
		doc.resize({ width: 400, height: 282 })
		await waitFor(() =>
			expect(sheet()).toMatchObject({ width: "368", left: "16", top: "12", maxHeight: "258" }),
		)
	} finally {
		doc.dispose()
	}
})

it("hangs the plus menu over the plus and keeps it inside the window", async () => {
	const anchored = (x: number) => ({
		...testBrowser,
		overlay: { _tag: "NewMenu" as const, anchor: { x, y: 600, width: 28, height: 28 } },
	})
	const { doc, state, patches } = documentFixture("view=overlay", anchored(300))
	const menu = () => projected(patches).named("new-menu")[0]?.attrs
	try {
		await waitFor(() => expect(doc.find("new-menu")).toBeDefined())
		// Eight rows of 32 and two rules of 11 in 6 of padding; its bottom 12 above the plus.
		expect(menu()).toMatchObject({
			width: "248",
			height: "290",
			top: "298",
			left: "88",
			radius: "14",
			fill: "new-menu",
			shadow: "new-menu",
			color: "#fbf3ee",
			arrow: "220 283",
		})
		const { named } = projected(patches)
		expect(named("new-menu-rule")[0]?.attrs).toMatchObject({ height: "1", fill: "#ffffff1f" })
		// A shortcut is plain glyphs here, not the key caps other surfaces draw.
		const shortcut = named("new-menu-shortcut")[0]?.attrs
		expect(shortcut).toMatchObject({ color: "#fbf3eee6", weight: "500", gap: "3" })
		expect(shortcut).not.toHaveProperty("fill")
		expect(named("new-menu-row")[0]?.attrs).toMatchObject({
			height: "32",
			radius: "7",
			press: "new-menu-press",
		})
		expect(named("new-menu-row")[0]?.attrs).not.toHaveProperty("hover")
		doc.input({ id: 0, kind: "keydown", value: "ArrowDown" })
		const lit = () =>
			projected(patches)
				.named("new-menu-row")
				.find((item) => item.attrs.class?.includes("highlighted"))?.attrs
		await waitFor(() => expect(lit()).toMatchObject({ label: "New Profile", fill: "new-menu-hover" }))
		// A plus at either edge: the arrow stays clear of the rounded corners.
		state(anchored(4))
		await waitFor(() => expect(menu()).toMatchObject({ left: "8", arrow: "12 283" }))
		state(anchored(1400))
		await waitFor(() => expect(menu()).toMatchObject({ left: "1184", arrow: "224 283" }))
		doc.resize({ width: 240, height: 200 })
		await waitFor(() =>
			expect(menu()).toMatchObject({ width: "224", left: "8", top: "8", height: "172" }),
		)
		expect(projected(patches).named("new-menu-scroll")[0]?.attrs.scroll).toBe("1")
	} finally {
		doc.dispose()
	}
})

it.each(["y", "н"])("keeps the Rune input and scopes %s with Tab or Space", async (keyword) => {
	const { doc, patches, commands } = documentFixture("view=overlay", {
		...sidebar(1),
		siteSearches: [
			{ keyword, name: "YouTube", template: "https://www.youtube.com/results?search_query=%s" },
		],
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		await waitFor(() => expect(doc.find("Search or enter URL")).toBeDefined())
		const id = doc.find("Search or enter URL")!
		const field = () => projected(patches).all.find((item) => item.id === id)?.attrs
		const pill = () => projected(patches).named("palette-site-pill")[0]?.attrs
		const input = (value: string) => doc.input({ kind: "input", id, value, inputType: "insertText" })
		const key = (value: string) => doc.input({ kind: "keydown", id, value })
		input(keyword)
		await waitFor(() => expect(field()?.siteTab).toBe("1"))
		key("Tab")
		await waitFor(() => expect(pill()).toMatchObject({ fill: "#ff0000", radius: "12" }))
		expect(field()).toMatchObject({ value: "", autofocus: "1", siteSearch: "1", caret: "#ff0000" })
		expect(field()?.completion).toBeUndefined()
		key("Backspace")
		await waitFor(() => expect(pill()).toBeUndefined())
		expect(field()?.siteSearch).toBeUndefined()
		input(keyword + " ")
		await waitFor(() => expect(pill()?.fill).toBe("#ff0000"))
		expect(doc.find("Search or enter URL")).toBe(id)
		expect(field()?.value).toBe("")
		input("Київ")
		await waitFor(() => expect(projected(patches).named("palette-row")[0]?.attrs.fill).toBe("#ff0000"))
		key("Enter")
		await waitFor(() =>
			expect(commands).toContainEqual({
				_tag: "OpenTab",
				input: "https://www.youtube.com/results?search_query=" + encodeURIComponent("Київ"),
			}),
		)
	} finally {
		doc.dispose()
	}
})
