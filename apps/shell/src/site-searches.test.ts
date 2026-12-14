import { describe, expect, it } from "vitest"
import { normalizeChromiumSearchTemplate, parseChromiumSiteSearches } from "./site-searches.ts"

describe("site-searches", () => {
	it("normalizes Google AI and custom Chromium templates", () => {
		expect(
			normalizeChromiumSearchTemplate(
				"{google:baseURL}search?q={searchTerms}&udm=50&{google:RLZ}{google:language}ie={inputEncoding}",
			),
		).toBe("https://www.google.com/search?q=%s&udm=50")
		expect(normalizeChromiumSearchTemplate("https://linear.app/warmdevs/search?q={searchTerms}")).toBe(
			"https://linear.app/warmdevs/search?q=%s",
		)
		expect(normalizeChromiumSearchTemplate("chrome://bookmarks/?q={searchTerms}")).toBeNull()
	})

	it("parses active Chromium keywords, keeps Cyrillic aliases, and skips @ internal shortcuts", () => {
		const parsed = parseChromiumSiteSearches([
			{ short_name: "Bookmarks", keyword: "@bookmarks", url: "chrome://bookmarks/?q={searchTerms}" },
			{
				short_name: "Google AI",
				keyword: "c",
				url: "{google:baseURL}search?q={searchTerms}&udm=50",
			},
			{
				short_name: "Гугл АІ",
				keyword: "с",
				url: "{google:baseURL}search?q={searchTerms}&udm=50",
			},
			{ short_name: "Linear", keyword: "l", url: "https://linear.app/warmdevs/search?q={searchTerms}" },
			{ short_name: "Duplicate", keyword: "L", url: "https://example.com/?q={searchTerms}" },
		])
		expect(parsed).toEqual([
			{ keyword: "c", name: "Google AI", template: "https://www.google.com/search?q=%s&udm=50" },
			{ keyword: "с", name: "Гугл АІ", template: "https://www.google.com/search?q=%s&udm=50" },
			{ keyword: "l", name: "Linear", template: "https://linear.app/warmdevs/search?q=%s" },
		])
	})
})
