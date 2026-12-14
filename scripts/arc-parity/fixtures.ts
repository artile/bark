import { readFileSync } from "node:fs"
import { join } from "node:path"
import { BrowserUpdate } from "../../packages/protocol/src/index.ts"
import { testBrowser } from "../../apps/ui/src/test-shell.ts"

const Schema = await import(Bun.resolveSync("effect/Schema", import.meta.dir + "/../../apps/ui"))

export const history = ["Aurora", "Solar eclipse"].map((title, i) => ({
	title,
	url: "https://www.google.com/search?q=" + encodeURIComponent(title) + "&udm=50",
	favicon: null,
	lastVisit: 1700000000000 - i,
}))

const menu = {
	id: 1,
	label: "Tab",
	x: 280,
	y: 240,
	viewport: { width: 1100, height: 760 },
	items: [
		{ _tag: "Action", id: 1, label: "Copy URL", checked: null, enabled: true },
		{ _tag: "Action", id: 2, label: "Pin Tab", checked: true, enabled: true },
		{ _tag: "Separator" },
		{ _tag: "Action", id: 3, label: "Close Tab", checked: null, enabled: true },
	],
}

// BOUNDARY: the preload receives a decoded snapshot with the same shape as the production protocol.
// Optional PNGs for a local visual comparison. Never load a URL or the user's
// profile in the browser fixture. Number the eight icons in row-major order.
function favoriteIcon(id: string) {
	const folder = process.env.ARC_PARITY_ICONS
	if (!folder || !/^[1-8]$/.test(id)) return null
	return "data:image/png;base64," + readFileSync(join(folder, id + ".png")).toString("base64")
}
const icon =
	"data:image/svg+xml," +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="#4894ff"/><path d="M8 16h16M16 8v16" stroke="white" stroke-width="4"/></svg>',
	)
export const snapshot = ({
	overlay = null,
	toast = null,
	loading = false,
	appearance = "Dark",
	sidebarWidth = 252,
	windowFocused = true,
	longTitle = false,
}: {
	windowFocused?: boolean
	longTitle?: boolean
	sidebarWidth?: number
	overlay?: {
		_tag: string
		mode?: string
		tabs?: string[]
		selected?: number
		anchor?: { x: number; y: number; width: number; height: number }
	} | null
	toast?: { id: number; kind: string; zoom?: number } | null
	loading?: boolean
	appearance?: "Dark" | "Light"
} = {}) =>
	Schema.decodeUnknownSync(BrowserUpdate)({
		_tag: "Snapshot",
		revision: 1,
		state: {
			...testBrowser,
			appearance,
			menu: overlay?._tag === "Menu" ? menu : null,
			site: {
				origin: "https://x.com",
				boostHost: "x.com",
				boost: null,
				zoom: 100,
				muted: false,
				permissions: {
					Camera: "Ask",
					Microphone: "Ask",
					Location: "Ask",
					Notifications: "Ask",
					Apps: "Ask",
				},
			},
			activeProfileId: "primary",
			profiles: [
				{
					id: "default",
					name: "Personal",
					themeId: "arc-first",
					icon: { _tag: "Glyph", name: "plane" },
					tabs: [],
					activeTabId: "1",
					private: false,
				},
				{
					id: "primary",
					name: "Стратег",
					themeId: "arc-night",
					icon: { _tag: "Glyph", name: "home" },
					tabs: [],
					activeTabId: "3",
					private: false,
				},
				{
					id: "third",
					name: "Каталізатор",
					themeId: "arc-third",
					icon: { _tag: "Emoji", emoji: "🟠" },
					tabs: [],
					activeTabId: null,
					private: false,
				},
			],
			tabs: [
				["1", "https://messages.google.com/", "Messages", "Favorite"],
				["2", "https://gemini.google.com/", "Gemini", "Favorite"],
				["3", "https://x.com/home", "X", "Favorite"],
				["4", "https://mail.google.com/", "Gmail", "Favorite"],
				["5", "https://notion.so/", "Notion", "Favorite"],
				["6", "https://linear.app/", "Linear", "Favorite"],
				["7", "https://calendar.google.com/", "Calendar", "Favorite"],
				["8", "https://github.com/", "GitHub", "Favorite"],
				["10", "https://docs.example.com/", "Notes", "Pinned"],
				...(longTitle
					? [
							[
								"9",
								"https://github.com/morluto/rea",
								"morluto/rea: Reverse engineer anything, Reimagine everything. RE anything from app behavior down to native binaries.",
								"Today",
							],
						]
					: []),
				["11", "https://youtube.com/", "YouTube", "Today"],
				["12", "https://example.com/", "MR | Overview", "Today"],
			].map(([id, url, title, zone]) => ({
				id,
				url,
				title,
				zone,
				folder: id === "10" ? "f1" : null,
				favicon: appearance === "Light" ? icon : favoriteIcon(id === "9" ? "8" : id),
				tint: null,
				color: null,
				loading: loading && id === "3",
				canGoBack: id === "3",
				canGoForward: false,
				audible: false,
				muted: false,
				problem: null,
				waking: false,
				asleep: id === "10",
				snapshot: null,
				certificateError: false,
				name: null,
			})),
			activeTabId: "3",
			folders: [
				{ id: "f1", profile: "primary", name: "Work Docs", collapsed: true, parent: null, at: 0 },
			],
			liveFolders: [],
			groups: [],
			splits: [],
			sidebarVisible: true,
			windowFocused,
			sidebarWidth,
			addressBar: "Sidebar",
			themeId: "arc-night",

			themes: [
				{
					id: "arc-night",
					name: "Стратег",
					origin: "Arc",
					look: {
						_tag: "Adaptive",
						light: { colors: ["#f0eff4"], intensity: 0.5, grain: 0, scheme: "Light" },
						dark: { colors: ["#191724"], intensity: 0.85, grain: 0, scheme: "Dark" },
					},
				},
			],
			overlay,
			toast,
			siteSearches: [
				{ keyword: "c", name: "Google AI", template: "https://www.google.com/search?q=%s&udm=50" },
				{ keyword: "с", name: "Гугл АІ", template: "https://www.google.com/search?q=%s&udm=50" },
				{ keyword: "l", name: "Linear", template: "https://linear.app/example/search?q=%s" },
			],
		},
	})
