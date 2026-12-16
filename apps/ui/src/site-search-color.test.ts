import { describe, expect, it } from "vitest"
import { providerColor, searchColors } from "./site-search-color.ts"

const site = { keyword: "t", name: "YouTube", template: "https://www.youtube.com/results?search_query=%s" }
describe("site search colors", () => {
	it.each(["y", "н", "t", "yt", "youtube.com", "е", "не"])(
		"keeps the YouTube red on %s and a translated title",
		(keyword) => {
			expect(searchColors({ ...site, name: "Відео", keyword }, [])["data-site-color"]).toBe("#ff0000")
		},
	)
	it.each([
		["drive.google.com", "#0f9d58"],
		["mail.google.com", "#d44638"],
		["www.google.com/maps/search", "#fbbc05"],
		["calendar.google.com", "#9c27b0"],
		["docs.google.com", "#4285f4"],
		["www.dropbox.com", "#007ee5"],
		["www.amazon.com", "#ff9900"],
		["github.com", "#743fc7"],
		["figma.com", "#f24e1e"],
		["x.com", "#000000"],
		["twitter.com", "#000000"],
		["wikipedia.org", "#ffa500"],
		["www.reddit.com", "#ff4500"],
		["soundcloud.com", "#f85216"],
		["app.asana.com", "#f06a6a"],
		["linkedin.com", "#0b66c2"],
		["music.apple.com", "#fa2a44"],
		["open.spotify.com", "#1db954"],
	])("uses the provider color at %s", (host, color) => {
		expect(providerColor("https://" + host + "/?q=%s")).toBe(color)
	})
	it("separates Maps, AI and unrelated searches on the same host", () => {
		expect(providerColor("https://www.google.com/search?q=%s&udm=50")).toBe("#ffb900")
		expect(providerColor("https://www.google.com/search?q=%s")).toBeUndefined()
		expect(providerColor("https://youtube.com.example.org/?q=%s")).toBeUndefined()
		expect(providerColor("chrome://history/?q=%s")).toBeUndefined()
	})
	it("uses an available offline icon tint with readable text, then clears on exit", () => {
		const other = { ...site, template: "https://example.org/find?q=%s" }
		const tabs = [{ url: "https://example.org/", tint: "#fafafa" }]
		expect(searchColors(other, tabs)).toMatchObject({
			"data-site-color": "#fafafa",
			"data-site-ink": "#151517",
		})
		expect(searchColors({ ...other, color: "#123456" }, tabs)["data-site-color"]).toBe("#123456")
		expect(searchColors(null, tabs)).toEqual({})
		expect(searchColors(other, [])["data-site-color"]).toBe("#4148d7")
	})
})
