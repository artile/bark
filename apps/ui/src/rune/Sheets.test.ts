import { waitFor } from "./wait-for.ts"
import { ArchivedTabId } from "@bark/protocol"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import type { Patch } from "./Host.ts"
import { documentFixture, sidebar } from "./fixture.ts"

type Item = Patch["put"][number]

/** What the native process holds after these patches. */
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
	const inside = (item: Item | undefined) => item?.children.map((id) => items.get(id))
	return { named, inside }
}

it("makes the Shortcuts sheet as tall as its list, up to the `.palette.shortcuts` limit", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Shortcuts" },
	})
	try {
		await waitFor(() => expect(doc.find("shortcuts-row")).toBeDefined())
		const { named, inside } = projected(patches)
		// `max-height: min(640px, 82vh - 24px)` in a 900 high window, and no height of its own.
		const sheet = named("shortcuts")[0]?.attrs
		expect(sheet).toMatchObject({ maxHeight: "640", width: "640" })
		expect(sheet).not.toHaveProperty("height")
		const list = named("shortcuts-results")[0]?.attrs
		expect(list).toMatchObject({ shrink: "1", scroll: "1" })
		expect(list).not.toHaveProperty("grow")
		// A rule and 8px of air before every group but the first.
		const [first, second] = named("shortcuts-section")
		expect(first?.attrs).not.toHaveProperty("ruleTop")
		expect(second?.attrs).toMatchObject({ ruleTop: "ink-line", "margin-top": "8", "padding-top": "1" })
		expect(named("shortcuts-row")[0]?.attrs).toMatchObject({ height: "36", justify: "between" })
		// `.sheet-close`: a round button in the key colour whose glyph brightens under the pointer.
		const close = named("sheet-close")[0]
		expect(close?.attrs).toMatchObject({ width: "30", height: "30", radius: "15", fill: "ink-key" })
		expect(close?.attrs).toMatchObject({ pressScale: "0.96", focusRing: "2 2 ink-muted" })
		expect(inside(close)?.[0]?.attrs).toMatchObject({
			width: "18",
			color: "ink-muted",
			hoverColor: "ink-text",
		})
	} finally {
		doc.dispose()
	}
})

it("shows the Archive's forget button on the highlighted row and its chosen interval as a card", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...testBrowser,
		archive: {
			after: "7Days",
			tabs: ["first", "second"].map((title) => ({
				title,
				id: ArchivedTabId.make(title),
				url: "https://example.org/" + title,
				favicon: null,
				archivedAt: 0,
				reason: "Archived",
			})),
		},
		overlay: { _tag: "Archive" },
	})
	try {
		await waitFor(() => expect(doc.find("archive-row")).toBeDefined())
		const { named, inside } = projected(patches)
		expect(named("archive")[0]?.attrs).toMatchObject({ maxHeight: "600" })
		const rows = named("archive-row")
		const forget = (row: Item | undefined) =>
			inside(row)?.find((child) => child?.attrs.class?.includes("archive-forget"))
		expect(rows[0]?.attrs.class).toContain("highlighted")
		expect(forget(rows[0])?.attrs).not.toHaveProperty("opacity")
		expect(forget(rows[1])?.attrs).toMatchObject({ opacity: "0", width: "22", radius: "6" })
		// The chosen interval is a card; the others have no fill and brighten under the pointer.
		const choices = named("archive-after-choice")
		const chosen = choices.filter((choice) => choice.attrs.class?.includes("selected"))
		expect(chosen).toHaveLength(1)
		expect(chosen[0]?.attrs).toMatchObject({ fill: "ink-card", height: "26", radius: "7" })
		const other = choices.find((choice) => !choice.attrs.class?.includes("selected"))
		expect(other?.attrs).toMatchObject({ color: "ink-muted", hoverGroup: "1" })
		expect(other?.attrs).not.toHaveProperty("fill")
		expect(inside(other)?.[0]?.attrs).toMatchObject({ hoverColor: "ink-text" })
		expect(named("archive-after")[0]?.attrs).toMatchObject({ ruleTop: "ink-line" })
		// Their `mousedown` is always cancelled on the web: a press leaves the keyboard in the search field.
		for (const part of [forget(rows[0]), ...choices])
			expect(part?.attrs).toMatchObject({ holdFocus: "1" })
		// The row itself and the close button take the keyboard as any button does.
		expect(rows[0]?.attrs).not.toHaveProperty("holdFocus")
		expect(named("sheet-close")[0]?.attrs).not.toHaveProperty("holdFocus")
	} finally {
		doc.dispose()
	}
})

it("says the Archive is empty under a rule, in the middle of a sheet no taller than that", async () => {
	const { doc, patches } = documentFixture("view=overlay", { ...testBrowser, overlay: { _tag: "Archive" } })
	try {
		await waitFor(() => expect(doc.find("archive-empty")).toBeDefined())
		const { named, inside } = projected(patches)
		const empty = named("archive-empty")[0]
		expect(empty?.attrs).toMatchObject({ ruleTop: "ink-line", align: "center", color: "ink-muted" })
		expect(inside(empty)?.[0]?.attrs).toMatchObject({ wrap: "1", centerText: "1" })
		expect(named("archive")[0]?.attrs).not.toHaveProperty("height")
	} finally {
		doc.dispose()
	}
})

it("draws one native row of recent tabs, moving only its cursor until committed", async () => {
	const initial = sidebar(5)
	const tabs = initial.tabs.map((tab) => tab.id)
	const present = (selected: number) => ({
		...initial,
		overlay: { _tag: "TabSwitcher" as const, tabs, selected },
	})
	const { doc, patches, state, commands } = documentFixture("view=overlay", present(1))
	try {
		const cards = () => projected(patches).named("tab-switcher-card")
		await waitFor(() => expect(cards()).toHaveLength(5))
		expect(projected(patches).named("tab-switcher")[0]?.attrs).toMatchObject({ panel: "1", axis: "row" })
		expect(cards()[1]?.attrs.ring).toBe("ink-accent")
		state(present(2))
		await waitFor(() => expect(cards()[2]?.attrs.ring).toBe("ink-accent"))
		expect(cards()[1]?.attrs.ring).toBeUndefined()
		expect(commands).toEqual([])
	} finally {
		doc.dispose()
	}
})
