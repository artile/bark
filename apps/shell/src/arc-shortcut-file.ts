/** File I/O for the explicit macOS import. Keep edits and unrelated Bark overrides on disk. */
import { execFile } from "node:child_process"
import { readFile, rename, copyFile, writeFile, stat, unlink } from "node:fs/promises"
import { constants } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { randomUUID } from "node:crypto"
import { Schema } from "effect"
import { importArcShortcuts } from "./arc-shortcuts.ts"
import { readShortcuts } from "./shortcuts.ts"

const run = promisify(execFile)
const systemBindings = Schema.decodeUnknownSync(
	Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
)
const saved = Schema.decodeUnknownSync(
	Schema.fromJsonString(
		Schema.Struct({ bindings: Schema.Record(Schema.String, Schema.Array(Schema.String)) }),
	),
)
const missing = (e: unknown) => e instanceof Error && "code" in e && e.code === "ENOENT"
async function optionalText(path: string) {
	try {
		return await readFile(path, "utf8")
	} catch (e) {
		if (missing(e)) return undefined
		throw e
	}
}

// BOUNDARY: read only the App Shortcuts dictionary. Absence of the dictionary is normal.
export async function appShortcuts(plist: string) {
	try {
		const { stdout } = await run("/usr/bin/plutil", [
			"-extract",
			"NSUserKeyEquivalents",
			"json",
			"-o",
			"-",
			plist,
		])
		return systemBindings(stdout)
	} catch (e) {
		if (e instanceof Error && "code" in e && e.code === 1) return {}
		throw e
	}
}

/** Preview first. Verify the destination has not changed before applying the preview. */
export async function planShortcutImport(
	arcDir: string,
	userData: string,
	system: Readonly<Record<string, string>>,
) {
	if (!(await stat(arcDir)).isDirectory()) throw Error("Arc profile not found")
	const input = await optionalText(join(arcDir, "StorableKeyBindings.json"))
	const imported = importArcShortcuts(input, system)
	if (!imported) throw Error("Unrecognized Arc shortcuts file")
	const destination = join(userData, "shortcuts.json")
	const before = await optionalText(destination)
	const existing = before === undefined ? {} : saved(before).bindings
	const bindings = readShortcuts(
		JSON.stringify({
			bindings: {
				...imported.bindings,
				...Object.fromEntries(
					Object.entries(existing).filter(([id]) => !Object.hasOwn(imported.bindings, id)),
				),
			},
		}),
	)
	if (!bindings) throw Error("No usable shortcuts")
	const text = JSON.stringify({ bindings }, null, 2) + "\n"
	const changes = Object.entries(bindings).filter(
		([id, keys]) => JSON.stringify(existing[id]) !== JSON.stringify(keys),
	)
	return {
		bindings,
		unsupported: imported.unsupported,
		changes,
		apply: async () => {
			if ((await optionalText(destination)) !== before)
				throw Error("Shortcuts changed. Reopen the import to review them.")
			if (text === before) return
			const temp = destination + "." + randomUUID() + ".tmp"
			if (before !== undefined)
				await copyFile(
					destination,
					destination + "." + randomUUID() + ".bak",
					constants.COPYFILE_EXCL,
				)
			await writeFile(temp, text, { flag: "wx", mode: 0o600 })
			try {
				await rename(temp, destination)
			} catch (e) {
				await unlink(temp)
				throw e
			}
		},
	}
}
