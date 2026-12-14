import type { SiteSearch, Tab, ThemeColor } from "@bark/protocol"
import { luminanceOf } from "./contrast.ts"

// Arc's built-in Site Search colors. Match the destination, never the translated
// title or the shortcut, so aliases and keyboard layouts share the same identity.
const providers = new Map<string, ThemeColor>([
	["drive.google.com", "#0f9d58"],
	["mail.google.com", "#d44638"],
	["maps.google.com", "#fbbc05"],
	["calendar.google.com", "#9c27b0"],
	["docs.google.com", "#4285f4"],
	["dropbox.com", "#007ee5"],
	["amazon.com", "#ff9900"],
	["github.com", "#743fc7"],
	["figma.com", "#f24e1e"],
	["x.com", "#000000"],
	["twitter.com", "#000000"],
	["youtube.com", "#ff0000"],
	["wikipedia.org", "#ffa500"],
	["reddit.com", "#ff4500"],
	["soundcloud.com", "#f85216"],
	["asana.com", "#f06a6a"],
	["linkedin.com", "#0b66c2"],
	["music.apple.com", "#fa2a44"],
	["spotify.com", "#1db954"],
])

const hostOf = (url: URL) =>
	url.hostname
		.toLowerCase()
		.replace(/^www\./, "")
		.replace(/\.$/, "")

export function providerColor(template: string): ThemeColor | undefined {
	const url = URL.parse(template)
	if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return
	const host = hostOf(url)
	if (host === "google.com" && /^\/maps(?:\/|$)/.test(url.pathname)) return providers.get("maps.google.com")
	// The dark Google AI reference was measured separately from the built-in engines.
	if (host === "google.com" && url.pathname === "/search" && url.searchParams.get("udm") === "50")
		return "#ffb900"
	return providers.get(host) ?? providers.get(host.replace(/^(app|open|music|m)\./, ""))
}

export function searchColors(
	site: SiteSearch | null,
	tabs: readonly Pick<Tab, "url" | "tint">[],
): Record<string, string> {
	if (!site) return {}
	const url = URL.parse(site.template)
	const color =
		providerColor(site.template) ??
		site.color ??
		(url && url.protocol !== "chrome:"
			? tabs.find((tab) => {
					if (!tab.tint) return false
					const page = URL.parse(tab.url)
					return page !== null && hostOf(page) === hostOf(url)
				})?.tint
			: null)
	if (!color) return {}
	const lightness = luminanceOf(color)
	return {
		"--search-color": color === "#ffb900" ? "var(--search-gold)" : color,
		"--search-ink": lightness > 0.68 ? "#151517" : "#fff",
		"--search-caret": lightness < 0.08 ? "light-dark(#151517,#fff)" : "var(--accent)",
		"--search-rim":
			lightness < 0.08 || lightness > 0.85
				? "inset 0 0 0 1px var(--separator)"
				: "inset 0 0 0 0 transparent",
	}
}
