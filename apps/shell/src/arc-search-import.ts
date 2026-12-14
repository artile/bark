/** An explicit, repeatable import. All reads are from private SQLite snapshots. */
import { type SiteSearch, isSearchTemplate } from "@bark/protocol"
import { randomUUID } from "node:crypto"
import {
	chmodSync,
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { decodeSiteSearches, normalizeChromiumSearchTemplate } from "./site-searches.ts"

const local = new Map([
	["chrome://bookmarks/?q={searchTerms}", "chrome://bookmarks/?q=%s"],
	["chrome://history/?q={searchTerms}", "chrome://history/?q=%s"],
])
const fold = (text: string) => text.trim().normalize("NFC").toLowerCase()
const valid = (key: string) => key.length > 0 && !/\s/u.test(key)

type Candidate = { site: SiteSearch; active: boolean; uses: number }
export interface SearchOptions {
	readonly arcData: string
	readonly barkData: string
	readonly includeDiscovered?: boolean
	readonly aliases?: readonly string[]
	readonly profiles?: readonly string[]
}

function readProfile(file: string, includeDiscovered: boolean) {
	const dir = mkdtempSync(join(tmpdir(), "bark-searches-"))
	const copy = join(dir, "Web Data")
	try {
		const files = [file, file + "-wal", file + "-journal"].filter((f) => existsSync(f))
		const version = (f: string) => {
			const s = statSync(f)
			return s.size + ":" + s.mtimeMs
		}
		const before = files.map(version)
		for (const f of files) copyFileSync(f, copy + f.slice(file.length))
		if (
			files.some((f, i) => version(f) !== before[i]) ||
			[file + "-wal", file + "-journal"].some((f) => !files.includes(f) && existsSync(f))
		)
			throw Error("Arc changed its Web Data during the snapshot. Run the import again.")
		const db = new DatabaseSync(copy, { readOnly: true })
		try {
			const columns = new Set(
				db
					.prepare("PRAGMA table_info(keywords)")
					.all()
					.map((row) => row.name),
			)
			if (!columns.has("keyword") || !columns.has("short_name") || !columns.has("url"))
				throw Error("Missing Arc keywords table")
			// Only select the small keyword fields. Chromium's microsecond timestamps exceed 2^53.
			const fields = [
				"keyword",
				"short_name",
				"url",
				"is_active",
				"usage_count",
				"input_encodings",
				"search_url_post_params",
			].filter((key) => columns.has(key))
			const rows = db
				.prepare(
					"SELECT " +
						fields.join(",") +
						" FROM keywords ORDER BY " +
						(columns.has("id") ? "id" : "keyword"),
				)
				.all()
			const candidates: Candidate[] = []
			let skipped = 0,
				omitted = 0
			for (const row of rows) {
				// Chromium stores unspecified, active and explicitly inactive as 0, 1 and 2.
				const active = row.is_active === 1 || !columns.has("is_active")
				if (!active && (!includeDiscovered || row.is_active !== 0)) {
					omitted++
					continue
				}
				if (
					typeof row.keyword !== "string" ||
					typeof row.url !== "string" ||
					typeof row.short_name !== "string" ||
					row.search_url_post_params
				) {
					skipped++
					continue
				}
				const keyword = row.keyword.trim()
				const template = local.get(row.url) ?? normalizeChromiumSearchTemplate(row.url)
				if (!valid(keyword) || !template) {
					skipped++
					continue
				}
				const site: SiteSearch = {
					keyword,
					name: row.short_name.trim() || keyword,
					template,
					...(!active && { tabOnly: true }),
					...(typeof row.input_encodings === "string" &&
						/^windows-1251$/i.test(row.input_encodings) && { encoding: "windows-1251" as const }),
				}
				candidates.push({
					site,
					active,
					uses: typeof row.usage_count === "number" ? row.usage_count : 0,
				})
			}
			return { candidates, skipped, omitted }
		} finally {
			db.close()
		}
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

export function planSearchImport(options: SearchOptions) {
	const { arcData, barkData } = options
	const available = readdirSync(arcData, { withFileTypes: true })
		.filter(
			(d) =>
				d.isDirectory() &&
				/^(Default|Profile \d+)$/.test(d.name) &&
				existsSync(join(arcData, d.name, "Web Data")),
		)
		.map((d) => d.name)
		.sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
	const profiles = options.profiles?.length ? [...new Set(options.profiles)] : available
	if (!profiles.length || profiles.some((p) => !available.includes(p)))
		throw Error("No matching Arc profile with Web Data")
	const file = join(barkData, "site-searches.json")
	const current = () => {
		if (!existsSync(file)) return undefined
		if (!lstatSync(file).isFile()) throw Error("Expected a regular Bark site searches file")
		return readFileSync(file, "utf8")
	}
	const before = current()
	const existing = before === undefined ? [] : decodeSiteSearches(before)
	if (!existing) throw Error("Existing site-searches.json is invalid. No changes written.")
	const sites = [...existing]
	const byKey = new Map(sites.map((s) => [fold(s.keyword), s]))
	const sources = profiles.map((p) =>
		readProfile(join(arcData, p, "Web Data"), options.includeDiscovered === true),
	)
	const rows = sources
		.flatMap((s) => s.candidates)
		.sort((a, b) => Number(b.active) - Number(a.active) || b.uses - a.uses)
	let conflicts = 0,
		duplicates = 0
	for (const { site } of rows) {
		const key = fold(site.keyword)
		const prev = byKey.get(key)
		if (prev) {
			if (prev.template === site.template) duplicates++
			else conflicts++
			continue
		}
		sites.push(site)
		byKey.set(key, site)
	}
	let aliases = 0
	for (const arg of options.aliases ?? []) {
		const [left, right, ...extra] = arg.split("=")
		const keyword = left?.trim() ?? ""
		const target = byKey.get(fold(right ?? ""))
		if (!valid(keyword) || extra.length || !target || !isSearchTemplate(target.template))
			throw Error("Expected --alias KEY=EXISTING_WEB_KEYWORD")
		const key = fold(keyword)
		const prev = byKey.get(key)
		if (prev && prev.template !== target.template)
			throw Error("Alias conflicts with an existing shortcut. No changes written.")
		if (prev) continue
		const site = { ...target, keyword }
		byKey.set(key, site)
		sites.push(site)
		aliases++
	}
	const added = sites.length - existing.length
	const stats = {
		profiles: profiles.length,
		existing: existing.length,
		added,
		total: sites.length,
		aliases,
		duplicates,
		conflicts,
		omitted: sources.reduce((sum, s) => sum + s.omitted, 0),
		skipped: sources.reduce((sum, s) => sum + s.skipped, 0),
	}
	return {
		sites,
		stats,
		apply: () => {
			if (!added) return
			mkdirSync(barkData, { recursive: true, mode: 0o700 })
			const temp = file + "." + randomUUID() + ".tmp"
			const backup = before === undefined ? undefined : file + "." + randomUUID() + ".bak"
			try {
				// Preserve extra fields in manually configured entries as well as their order.
				const output =
					before === undefined ? sites : [...JSON.parse(before), ...sites.slice(existing.length)]
				writeFileSync(temp, JSON.stringify(output, null, 2) + "\n", {
					flag: "wx",
					mode: 0o600,
					flush: true,
				})
				if (current() !== before) throw Error("Bark shortcuts changed during import. Run it again.")
				if (backup) {
					copyFileSync(file, backup, constants.COPYFILE_EXCL)
					chmodSync(backup, 0o600)
				}
				renameSync(temp, file)
				return backup
			} finally {
				rmSync(temp, { force: true })
			}
		},
	}
}
