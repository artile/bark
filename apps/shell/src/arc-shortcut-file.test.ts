import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { it, expect } from "vitest"
import { planShortcutImport } from "./arc-shortcut-file.ts"
import { readShortcuts } from "./shortcuts.ts"

it("previews, backs up, preserves unrelated bindings and refuses stale imports", async () => {
	const path = await mkdtemp(join(tmpdir(), "bark-keys-"))
	try {
		const arc = join(path, "Arc")
		const file = join(path, "shortcuts.json")
		await mkdir(arc)
		const original = '{"bindings":{"OpenUiDevTools":["⌃⌥⇧⌘I"]}}'
		await writeFile(file, original)
		const plan = await planShortcutImport(arc, path, { "Copy URL": "@^c" })
		expect(await readFile(file, "utf8")).toBe(original)
		await plan.apply()
		const installed = readShortcuts(await readFile(file, "utf8"))
		expect(installed?.CopyUrl).toContain("⌃⌘C")
		expect(installed?.OpenUiDevTools).toEqual(["⌃⌥⇧⌘I"])
		expect((await readdir(path)).filter((name) => name.endsWith(".bak"))).toHaveLength(1)
		await expect(plan.apply()).rejects.toThrow("Shortcuts changed")
		await writeFile(join(arc, "StorableKeyBindings.json"), "{broken")
		await expect(planShortcutImport(arc, path, {})).rejects.toThrow("Unrecognized")
	} finally {
		await rm(path, { recursive: true, force: true })
	}
})
