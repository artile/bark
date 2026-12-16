import { ACTIONS } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { SHORTCUT_SECTIONS, shortcutMatches } from "./shortcut-list.ts"

describe("SHORTCUT_SECTIONS", () => {
	it("lists every action that has a shortcut, once", () => {
		const listed = SHORTCUT_SECTIONS.flatMap((section) => section.rows.map((row) => row.title))
		const withShortcuts = ACTIONS.filter((each) => each.shortcut !== null).map((each) =>
			each.title.replace(/…$/, ""),
		)
		for (const title of withShortcuts) expect(listed.filter((each) => each === title)).toHaveLength(1)
	})

	it("gives each key a chip of its own, with no empty rows", () => {
		const rows = SHORTCUT_SECTIONS.flatMap((section) => section.rows)
		for (const row of rows) expect(row.keys.length).toBeGreaterThan(0)
		const copy = rows.find((row) => row.title === "Copy URL")
		expect(copy?.keys).toEqual(["⇧", "⌘", "C"])
	})
})

describe("shortcutMatches", () => {
	it("keeps the rows with every word typed, in their sections", () => {
		expect(shortcutMatches("copy markdown")).toEqual([
			{
				title: "Page",
				rows: [
					{ title: "Copy URL as Markdown", keys: ["⌥", "⇧", "⌘", "C"], action: "CopyMarkdownUrl" },
				],
			},
		])
	})

	it("leaves out the actions the host cannot run, and keeps the numbered rows", () => {
		const titles = (sections: ReturnType<typeof shortcutMatches>) =>
			sections.flatMap((section) => section.rows.map((row) => row.title))
		const limited = titles(shortcutMatches("", { unsupported: ["DevTools", "UiDevTools", "ViewSource"] }))
		expect(titles(shortcutMatches(""))).toContain("Developer Tools")
		expect(limited).not.toContain("Developer Tools")
		expect(limited).not.toContain("View Page Source")
		expect(limited).toContain("Go to Tab 1 to 8")
		expect(limited).toContain("Reload")
		expect(shortcutMatches("source", { unsupported: ["ViewSource"] })).toEqual([])
	})

	it("lists everything with nothing typed, and nothing for words no row has", () => {
		expect(shortcutMatches("  ")).toBe(SHORTCUT_SECTIONS)
		expect(shortcutMatches("teleport")).toEqual([])
	})
})

describe("shortcut overrides", () => {
	it("lists every alternative, omits unbound actions and keeps unspecified defaults", () => {
		const rows = shortcutMatches("", {
			shortcuts: {
				CopyUrl: ["⌃⌘C", "⌥⌘C"],
				NextTab: ["⇧⌘↓", "⌃⇥"],
				NewFolder: [],
				DuplicateTab: ["⌘K"],
			},
		}).flatMap((section) => section.rows)
		const keys = (title: string) =>
			rows.filter((row) => row.title === title).map((row) => row.keys.join(""))
		expect(keys("Copy URL")).toEqual(["⌃⌘C", "⌥⌘C"])
		expect(keys("Next Tab")).toEqual(["⇧⌘↓", "⌃⇥"])
		expect(keys("New Folder")).toEqual([])
		expect(keys("New Tab")).toEqual(["⌘T"])
		expect(keys("Duplicate Tab")).toEqual(["⌘K"])
	})

	it("finds newly bound commands and leaves out empty matches", () => {
		const shortcuts = { DuplicateTab: ["⌘K"], NewFolder: [] }
		expect(shortcutMatches("duplicate", { shortcuts })).toEqual([
			{ title: "Other", rows: [{ title: "Duplicate Tab", action: "DuplicateTab", keys: ["⌘", "K"] }] },
		])
		expect(shortcutMatches("new folder", { shortcuts })).toEqual([])
	})
})
