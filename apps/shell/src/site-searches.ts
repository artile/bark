/**
 * Keyword-triggered site search shortcuts (as in Arc and Chrome): loaded from `site-searches.json` in
 * Bark's storage directory, and seeded from Arc's `User Data/Default/Web Data` `keywords` table on first
 * run when `site-searches.json` does not exist yet.
 */
import { isSearchTemplate, SiteSearch } from "@bark/protocol"
import { Option, Schema } from "effect"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

const SiteSearchesFile = Schema.fromJsonString(Schema.Array(SiteSearch))
const decodeFile = Schema.decodeUnknownOption(SiteSearchesFile)
export const decodeSiteSearches = (text: string) => Option.getOrUndefined(decodeFile(text))

const KeywordRow = Schema.Struct({
	short_name: Schema.String,
	keyword: Schema.String,
	url: Schema.String,
})
const decodeKeywordRow = Schema.decodeUnknownOption(KeywordRow)

/**
 * Turns a Chromium `keywords.url` template into a Bark `%s` search template, or `null` when it is not a
 * web search (e.g. `chrome://` pages or templates without `{searchTerms}`).
 */
export const normalizeChromiumSearchTemplate = (raw: string): string | null => {
	const normalized = raw
		.trim()
		.replaceAll("{google:baseURL}", "https://www.google.com/")
		.replaceAll("{searchTerms}", "%s")
		.replaceAll("{yandex:searchPath}", "search/")
		.replace(/\{[a-zA-Z0-9_:-]+\}/g, "")
		.replace(/([?&])&+/g, "$1")
		.replace(/[?&]ie=$/i, "")
		.replace(/[?&]+$/g, "")
	const url = URL.parse(normalized)
	return url && !url.username && !url.password && !normalized.includes("\\") && isSearchTemplate(normalized)
		? normalized
		: null
}

/** Deduplicates and normalizes raw Chromium `keywords` rows into `SiteSearch` entries. */
export const parseChromiumSiteSearches = (
	rows: ReadonlyArray<{ readonly short_name: string; readonly keyword: string; readonly url: string }>,
): ReadonlyArray<SiteSearch> => {
	const seen = new Set<string>()
	const out: Array<SiteSearch> = []
	for (const row of rows) {
		const keyword = row.keyword.trim()
		const key = keyword.toLowerCase()
		if (keyword === "" || keyword.startsWith("@") || seen.has(key)) continue
		const template = normalizeChromiumSearchTemplate(row.url)
		if (template === null) continue
		seen.add(key)
		out.push({ keyword, name: row.short_name.trim() || keyword, template })
	}
	return out
}

/** Reads active site search shortcuts from a Chromium `Web Data` SQLite database (copies first to avoid locks). */
const readChromiumSiteSearches = (webDataPath: string): ReadonlyArray<SiteSearch> => {
	if (!existsSync(webDataPath)) return []
	const tempDir = mkdtempSync(join(tmpdir(), "bark-webdata-"))
	const copy = join(tempDir, "Web Data")
	try {
		copyFileSync(webDataPath, copy)
		for (const suffix of ["-wal", "-shm"]) {
			if (existsSync(`${webDataPath}${suffix}`))
				copyFileSync(`${webDataPath}${suffix}`, `${copy}${suffix}`)
		}
		const db = new DatabaseSync(copy, { readOnly: true })
		try {
			const rows = db
				.prepare(
					"SELECT short_name, keyword, url FROM keywords WHERE is_active = 1 ORDER BY usage_count DESC, id ASC",
				)
				.all()
				.flatMap((row) => Option.toArray(decodeKeywordRow(row)))
			return parseChromiumSiteSearches(rows)
		} finally {
			db.close()
		}
	} catch {
		return []
	} finally {
		rmSync(tempDir, { recursive: true, force: true })
	}
}

const SITE_SEARCHES_FILE = "site-searches.json"

/**
 * Loads Bark's site searches from `site-searches.json`, or seeds them from Arc's `Web Data` on macOS
 * when `site-searches.json` does not exist yet.
 */
export const loadSiteSearches = (storageDir: string): ReadonlyArray<SiteSearch> => {
	const file = join(storageDir, SITE_SEARCHES_FILE)
	if (existsSync(file)) {
		try {
			const parsed = decodeSiteSearches(readFileSync(file, "utf8"))
			return parsed ?? []
		} catch {
			return []
		}
	}
	// A temporary profile, including a smoke test, must never read the user's Arc data.
	const support = join(homedir(), "Library/Application Support")
	if (process.platform !== "darwin" || storageDir !== join(support, "Bark")) return []
	const arcWebData = join(support, "Arc/User Data/Default/Web Data")
	const imported = readChromiumSiteSearches(arcWebData)
	if (imported.length > 0) {
		try {
			writeFileSync(file, JSON.stringify(imported, null, 2), { flag: "wx", mode: 0o600 })
		} catch {}
	}
	return imported
}
