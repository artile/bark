import { ACTIONS } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { shortcutActions, parseBinding, readShortcuts } from "./shortcuts.ts"

describe("macOS keyboard shortcuts", () => {
	it("keeps menu defaults for missing files, bad data and unsupported commands", () => {
		for (const text of [
			undefined,
			"{",
			"null",
			'{"bindings":{"Unknown":["⌘C"],"CopyUrl":["C"],"NewFolder":false}}',
		]) {
			expect(readShortcuts(text)).toBeUndefined()
		}
		for (const { shortcut } of ACTIONS)
			if (shortcut) expect(parseBinding(shortcut), shortcut).toBeDefined()
		expect(shortcutActions(undefined).get("⇧⌘C")).toBe("CopyUrl")
	})

	it("does not override native editing, window controls, plain typing, tab and profile selectors", () => {
		for (const key of [
			"⌘C",
			"⌘X",
			"⌘Z",
			"⇧⌘Z",
			"⌘V",
			"⌘⇧⌥V",
			"⌘A",
			"⌘H",
			"⌘M",
			"⌘Q",
			"⌃1",
			"⌘9",
			"⇧D",
			"⌥X",
			"X",
			"⌘⌘C",
			"⌘Ctrl+C",
		])
			expect(parseBinding(key), key).toBeUndefined()
	})

	it("maps primary and alternate glyphs to the same action", () => {
		const overrides = readShortcuts(
			'{"bindings":{"CopyUrl":["⌃⌘C","⌥⌘C","⌘⌥c"],"NextTab":["⇧⌘↓","⌃⇥"],"NewFolder":[]}}',
		)
		expect(overrides).toEqual({ CopyUrl: ["⌃⌘C", "⌥⌘C"], NextTab: ["⇧⌘↓", "⌃⇥"], NewFolder: [] })
		const keys = shortcutActions(overrides)
		expect(keys.get("⌃⌘C")).toBe("CopyUrl")
		expect(keys.get("⌥⌘C")).toBe("CopyUrl")
		expect(keys.get("⇧⌘C")).toBeUndefined()
		expect(keys.get("⌃⇥")).toBe("NextTab")
		expect(keys.get("⇧⌘↓")).toBe("NextTab")
		expect(keys.get("⌥⌘N")).toBeUndefined()
	})

	it("gives explicit equivalents priority over displaced defaults and later duplicates", () => {
		const overrides = readShortcuts(
			'{"bindings":{"DuplicateTab":["⌘d","⌘+"],"ShowArchive":["⌘D","⌃⇧-"]}}',
		)
		expect(overrides).toEqual({
			DuplicateTab: ["⌘D", "⇧⌘="],
			TogglePin: [],
			ZoomIn: ["⌘="],
			ShowArchive: ["⌃⇧-"],
		})
		const keys = shortcutActions(overrides)
		expect(keys.get("⌘D")).toBe("DuplicateTab")
		expect(keys.get("⇧⌘=")).toBe("DuplicateTab")
		expect(keys.get("⌘=")).toBe("ZoomIn")
		expect(keys.get("⌃⇧-")).toBe("ShowArchive")
	})
})
