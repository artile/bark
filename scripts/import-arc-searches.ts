/** Run from the repository root with bun run import:arc-searches. */
import { homedir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { planSearchImport } from "../apps/shell/src/arc-search-import.ts"

const { values } = parseArgs({
	options: {
		"arc-data": { type: "string" },
		"bark-data": { type: "string" },
		profile: { type: "string", multiple: true },
		alias: { type: "string", multiple: true },
		"include-discovered": { type: "boolean" },
		apply: { type: "boolean" },
		help: { type: "boolean" },
	},
})
if (values.help) {
	console.log(
		"bun run import:arc-searches [--arc-data DIR] [--bark-data DIR] [--profile Default] [--include-discovered] [--alias t=youtube.com] [--apply]\nDefaults to a preview of active shortcuts from all local Arc profiles. Specify --apply to write and back up the previous file. Repeat --profile and --alias as needed.",
	)
} else {
	const support = join(homedir(), "Library/Application Support")
	try {
		const plan = planSearchImport({
			arcData: values["arc-data"] ?? join(support, "Arc/User Data"),
			barkData: values["bark-data"] ?? process.env.BARK_PROFILE_DIR ?? join(support, "Bark"),
			profiles: values.profile ?? [],
			aliases: values.alias ?? [],
			includeDiscovered: !!values["include-discovered"],
		})
		console.log(values.apply ? "Import" : "Preview", plan.stats)
		if (values.apply) {
			const backup = plan.apply()
			if (backup) console.log("Backup", backup)
			console.log(
				plan.stats.added ? "Saved. Restart Bark to load the shortcuts." : "Already up to date.",
			)
		}
	} catch (e) {
		console.error(e instanceof Error ? e.message : "Site search import failed")
		process.exitCode = 1
	}
}
