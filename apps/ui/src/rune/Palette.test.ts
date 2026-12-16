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

it("lays the palette out as the `.palette` rules do", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...sidebar(3),
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		await waitFor(() => expect(doc.find("palette-keys")).toBeDefined())
		const { named, inside } = projected(patches)
		// 640 wide in the middle of a 1440 by 900 window, 18vh down, with no padding of its own.
		const sheet = named("palette")[0]?.attrs
		expect(sheet).toMatchObject({ width: "640", left: "400", top: "162", radius: "18", maxHeight: "520" })
		expect(sheet).not.toHaveProperty("padding-left")
		expect(named("palette-field")[0]?.attrs).toMatchObject({
			height: "52",
			gap: "12",
			"padding-left": "16",
			"padding-right": "16",
		})
		expect(inside(named("palette-input")[0], "input")?.attrs).toMatchObject({
			size: "17",
			weight: "400",
			caret: "ink-accent",
			selection: "ink-accent",
			selectionInk: "ink-palette",
			placeholderInk: "ink-muted",
		})
		// The rule is drawn inside the box, so the web's 2px of padding under it is 3 here.
		expect(named("palette-results")[0]?.attrs).toMatchObject({
			ruleTop: "ink-line",
			scrollMargin: "8",
			"padding-top": "3",
			"padding-left": "8",
			"padding-bottom": "8",
		})
		expect(named("palette-heading")[0]?.attrs).toMatchObject({
			"padding-top": "10",
			"padding-left": "10",
			"padding-bottom": "4",
		})
		const [lit, plain] = named("palette-row")
		expect(lit?.attrs).toMatchObject({
			class: "palette-row highlighted",
			height: "40",
			radius: "9",
			fill: "ink-accent+ink-palette@0.16",
			ring: "ink-accent@0.15",
		})
		expect(plain?.attrs.fill).toBeUndefined()
		// The title keeps 62% of the row inside its padding and the list's; the detail takes the rest.
		const title = lit?.children
			.map((id) => named("palette-title").find((item) => item.id === id))
			.find(Boolean)
		expect(Number(title?.attrs.maxWidth)).toBeCloseTo((640 - 36) * 0.62)
		const hints = named("palette-hint").map((item) => item.attrs)
		expect(hints[0]).toMatchObject({ color: "ink-text", size: "12", axis: "row" })
		expect(hints[1]).toMatchObject({ color: "ink-muted", size: "12" })
		expect(inside(named("palette-keys")[0], "kbd")?.attrs).toMatchObject({
			height: "22",
			minWidth: "22",
			radius: "6",
			fill: "ink-text@0.04",
			ring: "ink-line",
			lip: "ink-line",
		})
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
		// Eight rows of 38 and two rules of 11 in 6 of padding; its bottom 12 above the plus.
		expect(menu()).toMatchObject({
			width: "248",
			height: "338",
			top: "250",
			left: "88",
			radius: "14",
			fill: "new-menu",
			shadow: "new-menu",
			color: "#fbf3ee",
			arrow: "220 331",
		})
		const { named } = projected(patches)
		expect(named("new-menu-rule")[0]?.attrs).toMatchObject({ height: "1", fill: "#ffffff1f" })
		// A shortcut is plain glyphs here, not the key caps other surfaces draw.
		const shortcut = named("new-menu-shortcut")[0]?.attrs
		expect(shortcut).toMatchObject({ color: "#fbf3eee6", weight: "500", gap: "3" })
		expect(shortcut).not.toHaveProperty("fill")
		expect(named("new-menu-row")[0]?.attrs).toMatchObject({ height: "38", press: "new-menu-press" })
		expect(named("new-menu-row")[0]?.attrs).not.toHaveProperty("hover")
		doc.input({ id: 0, kind: "keydown", value: "ArrowDown" })
		const lit = () =>
			projected(patches)
				.named("new-menu-row")
				.find((item) => item.attrs.class?.includes("highlighted"))?.attrs
		await waitFor(() => expect(lit()).toMatchObject({ label: "New Profile", fill: "new-menu-hover" }))
		// A plus at either edge: the menu stops 8 inside the window and the arrow stays over the plus.
		state(anchored(4))
		await waitFor(() => expect(menu()).toMatchObject({ left: "8", arrow: "4 331" }))
		state(anchored(1400))
		await waitFor(() => expect(menu()).toMatchObject({ left: "1184", arrow: "224 331" }))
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
