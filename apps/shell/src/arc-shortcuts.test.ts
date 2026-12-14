import { describe, expect, it } from "vitest"
import { importArcShortcuts } from "./arc-shortcuts.ts"
import { macShortcuts, readShortcuts } from "./shortcuts.ts"

const binding = (
	identifier: string,
	keyEquivalent: string,
	deviceIndependentModifierFlags: number,
	name?: string,
) => ({
	action: { identifier, name },
	state: { valid: { _0: { keyEquivalent, deviceIndependentModifierFlags } } },
})
const unset = (identifier: string) => ({ action: { identifier }, state: { unset: {} } })
const file = (...userOverrides: (ReturnType<typeof binding> | ReturnType<typeof unset>)[]) =>
	JSON.stringify({ version: 1, userOverrides })

const cmd = 0x100000
const opt = 0x80000
const shift = 0x20000

describe("Arc keyboard shortcuts", () => {
	it("reads the primary App Shortcut and retains the independent Arc override as an alias", () => {
		const imported = importArcShortcuts(
			file(
				binding("copyCurrentURL", "c", opt | cmd),
				binding("nextTab", "↓", shift | cmd),
				binding("previousTab", "↑", shift | cmd),
				unset("selectNextTab"),
			),
			{ "Copy URL": "@^c", "Inspect Elements": "@~$i" },
		)!
		expect(imported.bindings.CopyUrl).toEqual(["⌃⌘C", "⌥⌘C"])
		expect(imported.bindings.NextTab).toEqual(["⇧⌘↓", "⌃⇥"])
		expect(imported.bindings.PreviousTab).toEqual(["⇧⌘↑", "⌥⌘↑", "⌃⇧⇥"])
		expect(imported.unsupported).toContain("Inspect Elements (Developer Tools only)")
		const routed = readShortcuts(JSON.stringify(imported))
		expect(routed?.OpenUiDevTools).toEqual([])
		const keys = macShortcuts(routed)
		expect(keys.accelerators.get("CopyUrl")).toEqual(["Ctrl+Cmd+C", "Alt+Cmd+C"])
		const input = {
			type: "keyDown",
			code: "KeyC",
			key: "с",
			meta: true,
			control: true,
			alt: false,
			shift: false,
			isComposing: false,
			isAutoRepeat: false,
		}
		expect(keys.match(input)).toBe("CopyUrl")
		expect(keys.match({ ...input, control: false, alt: true })).toBe("CopyUrl")
		expect(keys.match({ ...input, control: false, shift: true })).toBeUndefined()
		expect(
			keys.match({ ...input, code: "ArrowDown", key: "ArrowDown", control: false, alt: true }),
		).toBeUndefined()
	})

	it("applies defaults when Arc has no overrides and leaves unsupported actions unassigned", () => {
		const imported = importArcShortcuts(undefined)!
		expect(imported.bindings.NextTab).toEqual(["⇧⌘]", "⌥⌘↓", "⌃⇥"])
		expect(imported.bindings.ClearToday).toEqual(["⇧⌘K"])
		expect(imported.bindings.SwitchAddressBar).toEqual(["⇧⌘D"])
		expect(imported.bindings.NewFolder).toEqual([])
		expect(imported.bindings.SendFeedback).toEqual([])
		expect(imported.bindings.ShowArchive).toBeUndefined()
		expect(imported.unsupported).toContain("View History")
		const loaded = readShortcuts(JSON.stringify(imported))
		for (const [id, keys] of Object.entries(imported.bindings)) expect(loaded?.[id]).toEqual(keys)
	})

	it("respects explicit clears and does not restore aliases for a fully disabled action", () => {
		const { bindings } = importArcShortcuts(
			file(
				unset("copyCurrentURL"),
				unset("nextTab"),
				unset("selectNextTab"),
				binding("newTab", "g", cmd),
			),
			{ "New Tab…": "" },
		)!
		expect(bindings.CopyUrl).toEqual([])
		expect(bindings.NextTab).toEqual([])
		expect(bindings.NewTab).toEqual([])
		expect(bindings.FindNext).toEqual(["⌘G"])
	})

	it("maps an English menu label when Arc changes an ID and handles physical Ukrainian and shifted keys", () => {
		const result = importArcShortcuts(
			file(
				binding("futureLocationID", "д", cmd, "Open Command Bar"),
				binding("duplicateTab", "}", cmd),
				binding("nextTab", "\uf701", 0xa00000 | cmd | shift),
			),
			{ "Previous Space": "@~\uf702", "New Folder…": "@^N" },
		)!
		expect(result.bindings.OpenLocation).toEqual(["⌘L"])
		expect(result.bindings.DuplicateTab).toEqual(["⇧⌘]"])
		expect(result.bindings.NextTab).toEqual(["⇧⌘↓", "⌥⌘↓", "⌃⇥"])
		expect(result.bindings.PreviousProfile).toEqual(["⌥⌘←"])
		expect(result.bindings.NewFolder).toEqual(["⌃⇧⌘N"])
	})

	it("lets a system override displace a conflicting Arc override and a default exactly once", () => {
		const result = importArcShortcuts(file(binding("copyCurrentURL", "r", cmd)), { "New Tab": "@r" })!
		expect(result.bindings.NewTab).toEqual(["⌘R"])
		expect(result.bindings.CopyUrl).toEqual([])
		expect(result.bindings.Reload).toEqual([])
		expect(result.unsupported).toContain("CopyUrl (⌘R → NewTab)")
		const all = Object.values(result.bindings).flat()
		expect(new Set(all).size).toBe(all.length)
	})

	it.each([
		["a", 0],
		["q", cmd],
		["c", cmd],
		["9", cmd],
		[" ", cmd],
		["3", cmd | shift],
		["\t", cmd],
		["c", 0x1000000 | cmd],
		["two", cmd],
	] as const)(
		"rejects reserved keys and malformed input %s with flags %d without clearing a default",
		(key, flags) => {
			const result = importArcShortcuts(file(binding("newTab", key, flags)))!
			expect(result.bindings.NewTab).toEqual(["⌘T"])
			expect(result.unsupported).toContain("newTab")
		},
	)

	it("rejects malformed or newer files while tolerating unknown commands and states", () => {
		for (const input of [
			"",
			"[]",
			"not JSON",
			'{"version":2,"userOverrides":[]}',
			'{"userOverrides":[null]}',
		])
			expect(importArcShortcuts(input)).toBeUndefined()
		const result = importArcShortcuts(
			JSON.stringify({
				userOverrides: [
					{ action: { identifier: "future" }, state: { unavailable: {} } },
					binding("newFolder", "f", cmd | shift),
				],
			}),
		)!
		expect(result.unsupported).toContain("future")
		expect(result.bindings.NewFolder).toEqual(["⇧⌘F"])
	})
})
