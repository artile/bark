import { ACTIONS } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { macShortcuts, parseBinding, readShortcuts } from "./shortcuts.ts"

const input = {
	type: "keyDown",
	code: "KeyC",
	key: "c",
	meta: true,
	control: false,
	alt: false,
	shift: false,
	isComposing: false,
	isAutoRepeat: false,
}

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
		const { match, accelerators } = macShortcuts(undefined)
		expect(accelerators.size).toBe(0)
		expect(match({ ...input, key: "C", shift: true })).toBeUndefined()
		expect(match({ ...input, key: "С", shift: true })).toBe("CopyUrl")
		expect(match({ ...input, key: "Ф", code: "KeyA" })).toBeUndefined()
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

	it("shares the primary and aliases between native accelerators and exact physical keys", () => {
		const overrides = readShortcuts(
			'{"bindings":{"CopyUrl":["⌃⌘C","⌥⌘C","⌘⌥c"],"NextTab":["⇧⌘↓","⌃⇥"],"NewFolder":[]}}',
		)
		expect(overrides).toEqual({ CopyUrl: ["⌃⌘C", "⌥⌘C"], NextTab: ["⇧⌘↓", "⌃⇥"], NewFolder: [] })
		const { match, accelerators } = macShortcuts(overrides)
		expect(accelerators.get("CopyUrl")).toEqual(["Ctrl+Cmd+C", "Alt+Cmd+C"])
		expect(accelerators.get("NextTab")).toEqual(["Shift+Cmd+Down", "Ctrl+Tab"])
		expect(accelerators.get("NewFolder")).toEqual([])
		expect(match({ ...input, key: "С", control: true })).toBe("CopyUrl")
		expect(match({ ...input, key: "ç", alt: true })).toBe("CopyUrl")
		expect(match({ ...input, key: "ArrowDown", code: "ArrowDown", shift: true })).toBe("NextTab")
		expect(match({ ...input, key: "Tab", code: "Tab", meta: false, control: true })).toBe("NextTab")
		expect(match({ ...input, key: "т", code: "KeyN", alt: true })).toBeUndefined()
		expect(match({ ...input, key: "С", shift: true })).toBeUndefined()
		for (const extra of [
			{ control: false },
			{ meta: false },
			{ shift: true },
			{ alt: true },
			{ isComposing: true },
			{ isAutoRepeat: true },
			{ type: "keyUp" },
		])
			expect(match({ ...input, control: true, ...extra })).toBeUndefined()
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
		const { match, accelerators } = macShortcuts(overrides)
		expect(accelerators.get("DuplicateTab")).toEqual(["Cmd+D", "Cmd+Plus"])
		expect(accelerators.get("ZoomIn")).toEqual(["Cmd+="])
		expect(accelerators.get("ShowArchive")).toEqual(["Ctrl+Shift+-"])
		expect(parseBinding("⌃⇧=")?.accelerator).toBe("Ctrl+Plus")
		expect(match({ ...input, key: "в", code: "KeyD" })).toBe("DuplicateTab")
	})
})
