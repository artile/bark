import { mkdtempSync, mkdirSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, it, expect, onTestFinished } from "vitest"
import { matchSiteSearch, siteSearchUrl, tabSiteSearch } from "@bark/protocol"
import { planSearchImport } from "./arc-search-import.ts"
import { loadSiteSearches } from "./site-searches.ts"

const youtube = "https://www.youtube.com/results?search_query={searchTerms}"
function setup() {
	const root = mkdtempSync(join(tmpdir(), "bark-search-test-"))
	onTestFinished(() => rmSync(root, { recursive: true, force: true }))
	const arcData = join(root, "Arc")
	const barkData = join(root, "Bark")
	const file = join(barkData, "site-searches.json")
	mkdirSync(barkData)
	const profile = (
		name: string,
		rows: readonly (readonly [string, string, number, string?, string?])[],
	) => {
		const dir = join(arcData, name)
		mkdirSync(dir, { recursive: true })
		const db = new DatabaseSync(join(dir, "Web Data"))
		db.exec(
			"CREATE TABLE keywords (id INTEGER PRIMARY KEY, keyword TEXT, short_name TEXT, url TEXT, is_active INTEGER, last_visited INTEGER, input_encodings TEXT, search_url_post_params TEXT)",
		)
		const add = db.prepare("INSERT INTO keywords VALUES (NULL,?,?,?, ?, 13441725829354183,?,?)")
		for (const [keyword, url, active, encoding = "", post = ""] of rows)
			add.run(keyword, keyword, url, active, encoding, post)
		db.close()
	}
	return { config: { arcData, barkData }, profile, file }
}
describe("explicit Arc site search migration", () => {
	it("collects multiple profiles, prefers active keywords and keeps existing entries with a backup", () => {
		const { config, profile, file } = setup()
		profile("Default", [
			["youtube.com", youtube, 1],
			["C", "https://other.example/?q={searchTerms}", 1],
			["github.com", "https://github.com/search?q={searchTerms}&ref=opensearch", 0],
		])
		profile("Profile 5", [
			["github.com", "https://github.com/search?q={searchTerms}", 1],
			["с", "https://google.com/?q={searchTerms}", 1],
		])
		const original =
			'[{"keyword":"c","name":"Custom","template":"https://my.example/?q=%s","custom":true}]'
		writeFileSync(file, original)
		const options = { ...config, includeDiscovered: true, aliases: ["t=youtube.com", "yt=youtube.com"] }
		const plan = planSearchImport(options)
		expect(plan.stats).toMatchObject({
			profiles: 2,
			existing: 1,
			added: 5,
			total: 6,
			conflicts: 2,
			aliases: 2,
		})
		expect(readFileSync(file, "utf8")).toBe(original)
		const backup = plan.apply()
		expect(readFileSync(backup!, "utf8")).toBe(original)
		expect(readFileSync(file, "utf8")).toContain('"custom": true')
		const shortcuts = loadSiteSearches(config.barkData)
		expect(tabSiteSearch("github.com", shortcuts)?.template).toBe("https://github.com/search?q=%s")
		expect(tabSiteSearch("C", shortcuts)?.name).toBe("Custom")
		expect(tabSiteSearch("с", shortcuts)?.name).toBe("с")
		for (const key of ["t", "T", "yt", "you", "y", "е", "не"]) {
			const site = tabSiteSearch(key, shortcuts)
			expect(siteSearchUrl(site!, "відео & #1")).toBe(
				"https://www.youtube.com/results?search_query=" + encodeURIComponent("відео & #1"),
			)
		}
		expect(matchSiteSearch("t cats", shortcuts)?.query).toBe("cats")
		expect(matchSiteSearch("не зараз", shortcuts)).toBeNull()
		expect(planSearchImport(options).apply()).toBeUndefined()
		expect(readdirSync(config.barkData)).toHaveLength(2)
	})
	it("allows Space as well as Tab after adding an exact alias for a domain prefix", () => {
		const { config, profile } = setup()
		profile("Default", [["youtube.com", youtube, 1]])
		const original = planSearchImport(config)
		original.apply()
		const target = tabSiteSearch("y", original.sites)
		expect(target?.keyword).toBe("youtube.com")
		expect(matchSiteSearch("y ", original.sites)).toBeNull()

		planSearchImport({ ...config, aliases: ["y=youtube.com", "н=youtube.com"] }).apply()
		const sites = loadSiteSearches(config.barkData)
		for (const keyword of ["y", "н"]) {
			const alias = tabSiteSearch(keyword, sites)
			expect(alias).toEqual({ ...target, keyword })
			expect(matchSiteSearch(keyword + " ", sites)).toEqual({ shortcut: alias, query: "" })
			expect(matchSiteSearch(keyword.toUpperCase() + " cats", sites)?.query).toBe("cats")
		}
		expect(matchSiteSearch("you are", sites)).toBeNull()
	})
	it("only activates discovered engines on explicit Tab and keeps internal sources local", () => {
		const { config, profile, file } = setup()
		profile("Default", [
			["hotline.ua", "https://hotline.ua/?q={searchTerms}", 0, "Windows-1251"],
			["disabled", youtube, 2],
			["@історія", "chrome://history/?q={searchTerms}", 1],
			["@bookmarks", "chrome://bookmarks/?q={searchTerms}", 1],
			["script", "javascript:{searchTerms}", 1],
			["post", youtube, 1, "utf-8", "q={searchTerms}"],
			["invalid", "https://user@example.com/{searchTerms}", 1],
		])
		expect(planSearchImport(config).stats).toMatchObject({ total: 2, omitted: 2, skipped: 3 })
		const result = planSearchImport({ ...config, includeDiscovered: true })
		expect(result.stats).toMatchObject({ total: 3, omitted: 1 })
		expect(tabSiteSearch("@історія", result.sites)?.template).toBe("chrome://history/?q=%s")
		expect(tabSiteSearch("@bookmarks", result.sites)?.template).toBe("chrome://bookmarks/?q=%s")
		expect(matchSiteSearch("hotline.ua news", result.sites)).toBeNull()
		expect(siteSearchUrl(tabSiteSearch("hotline.ua", result.sites)!, "тест")).toBe(
			"https://hotline.ua/?q=%F2%E5%F1%F2",
		)
		expect(existsSync(file)).toBe(false)
	})
	it("refuses ambiguous names, stale previews and malformed destination files", () => {
		const { config, profile, file } = setup()
		profile("Default", [
			["youtube.com", youtube, 1],
			["you.example", "https://example.com/?q={searchTerms}", 1],
		])
		const plan = planSearchImport(config)
		expect(tabSiteSearch("you", plan.sites)).toBeNull()
		expect(() => planSearchImport({ ...config, aliases: ["youtube.com=you.example"] })).toThrow(
			"conflicts",
		)
		expect(() => planSearchImport({ ...config, profiles: ["../other"] })).toThrow("No matching")
		writeFileSync(file, "broken")
		expect(() => plan.apply()).toThrow("changed")
		expect(() => planSearchImport(config)).toThrow("invalid")
		expect(readFileSync(file, "utf8")).toBe("broken")
	})
})
