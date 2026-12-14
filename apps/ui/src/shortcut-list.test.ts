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
			{ title: "Page", rows: [{ title: "Copy URL as Markdown", keys: ["⌥", "⇧", "⌘", "C"] }] },
		])
	})

	it("lists everything with nothing typed, and nothing for words no row has", () => {
		expect(shortcutMatches("  ")).toBe(SHORTCUT_SECTIONS)
		expect(shortcutMatches("teleport")).toEqual([])
	})
})

describe("shortcut overrides", () => {
	it("lists every alternative, omits unbound actions and keeps unspecified defaults", () => {
		const rows = shortcutMatches("", {
			CopyUrl: ["⌃⌘C", "⌥⌘C"],
			NextTab: ["⇧⌘↓", "⌃⇥"],
			NewFolder: [],
			DuplicateTab: ["⌘K"],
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
		expect(shortcutMatches("duplicate", shortcuts)).toEqual([
			{ title: "Other", rows: [{ title: "Duplicate Tab", keys: ["⌘", "K"] }] },
		])
		expect(shortcutMatches("new folder", shortcuts)).toEqual([])
	})
})
