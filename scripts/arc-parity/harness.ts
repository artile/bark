/** Run the same Rune projections as CI and ask the built renderer for 2x snapshots. */
import { join, resolve } from "node:path"
import { existsSync } from "node:fs"
import { execFileSync } from "node:child_process"

const cwd = resolve(import.meta.dirname, "../..")
const binary = join(cwd, "apps/shell/dist/rune/release/bark-rune")
if (!existsSync(binary)) throw new Error("Build the native renderer with bun run build first")
const output = join(import.meta.dirname, "out")
execFileSync(process.execPath, ["run", "test:once", "apps/ui/src/rune/ArcParity.test.ts"], {
	cwd,
	stdio: "inherit",
	env: { ...process.env, BARK_ARC_PARITY: output },
})
console.log("Snapshots and element trees in", output)
