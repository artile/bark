/**
 * What the command palette lists for a query, as sections: where the typed text goes, then the open tabs,
 * archived tabs and pages in the profile's history (neither open nor archived) it matches, in that order,
 * with the browser's actions it matches placed above the first of those they match better. Text that
 * plainly names an action puts it above the typed text, so Enter runs it. With nothing typed, or only the
 * active tab's own address, it suggests the other open tabs and a few actions. Pure, so it is tested
 * without a browser.
 */
import {
	type Action,
	ACTIONS,
	actionAvailable,
	type ActionId,
	actionTitle,
	type ArchivedTab,
	type BrowserState,
	type History,
	paletteModeOf,
	providerControl,
	resolveInput,
	searchUrl,
	splitOf,
	type Tab,
} from "@bark/protocol"
import { Data } from "effect"
import { fuzzyScore, PREFIX_BONUS } from "./fuzzy.ts"
import { titleOf } from "./tabs.ts"

export type PaletteItem = Data.TaggedEnum<{
	/** The typed text is an address: `url` is where it leads. */
	Go: { readonly input: string; readonly url: string }
	/** The typed text is not an address, so it is searched for. */
	Search: { readonly input: string }
	SwitchTab: { readonly tab: Tab }
	/** A tab in the profile's Archive, opened again as a Today tab. */
	RestoreTab: { readonly tab: ArchivedTab }
	/** A page the profile visited before. */
	OpenHistory: { readonly entry: History[number] }
	ModProvider: { readonly title: string; readonly id: string; readonly action: "Open" | "Install" }
	ModView: {
		readonly title: string
		readonly id: string
		readonly name: string
		readonly command: string
		readonly keywords: ReadonlyArray<string>
	}
	ModCommand: { readonly title: string; readonly url: string; readonly name: string }
	RunAction: { readonly action: Action; readonly title: string }
}>
export const PaletteItem = Data.taggedEnum<PaletteItem>()

export interface PaletteSection {
	readonly title: string
	readonly items: ReadonlyArray<PaletteItem>
}

const MAX_TABS = 6
const MAX_ARCHIVED = 4
const MAX_HISTORY = 6
const MAX_ACTIONS = 8
/** The actions offered before anything is typed, where they apply. */
const SUGGESTED: ReadonlyArray<ActionId> = [
	"CopyUrl",
	"TogglePin",
	"ToggleFavorite",
	"DuplicateTab",
	"Reload",
	"ToggleSidebar",
]

/**
 * Other words an action goes by, so it is found by what it does as well as by its name: `prefs` finds
 * Settings and `inspect` the Developer Tools.
 */
const KEYWORDS = new Map<ActionId, ReadonlyArray<string>>([
	["NewTab", ["create"]],
	["OpenLocation", ["go to"]],
	["CloseTab", ["quit tab"]],
	["ReopenClosedTab", ["undo close", "restore"]],
	["CopyUrl", ["link", "share"]],
	["CopyMarkdownUrl", ["link"]],
	["Reload", ["refresh"]],
	["ReloadWithoutCache", ["hard refresh", "hard reload"]],
	["ClearCache", ["empty cache", "purge cache"]],
	["ClearCacheAndReload", ["empty cache", "hard refresh", "hard reload"]],
	["ZoomIn", ["bigger", "larger"]],
	["ZoomOut", ["smaller"]],
	["ActualSize", ["reset zoom"]],
	["ViewSource", ["html"]],
	["TakeScreenshot", ["capture"]],
	["TogglePin", ["pin", "unpin"]],
	["ToggleFavorite", ["bookmark", "star", "favorite"]],
	["ClearToday", ["close all", "archive tabs"]],
	["ShowArchive", ["closed tabs"]],
	["ShowHistory", ["history", "visits", "browsing history", "історія"]],
	["NewProfile", ["new space", "workspace"]],
	["NextProfile", ["switch space", "switch profile"]],
	["PreviousProfile", ["switch space", "switch profile"]],
	["ToggleSidebar", ["hide sidebar", "show sidebar"]],
	["SwitchAddressBar", ["url bar", "toolbar", "layout", "unified"]],
	["EditTheme", ["color", "appearance", "dark mode"]],
	["ShowDownloads", ["files"]],
	["ShowShortcuts", ["hotkeys", "keybindings"]],
	["SendFeedback", ["bug", "report", "idea", "feature", "request", "suggest", "contact", "support"]],
	["OpenInOtherEngine", ["switch engine", "reopen"]],
	["ShowSettings", ["preferences", "prefs", "options", "config"]],
	["ClearBrowsingData", ["delete history", "clear history", "cookies", "cache", "privacy"]],
	["ToggleFullScreen", ["fullscreen"]],
	["PictureInPicture", ["pip"]],
	["OpenDevTools", ["devtools", "inspect", "console"]],
	["OpenUiDevTools", ["devtools", "inspect"]],
	["FindInPage", ["search page"]],
	["MakeDefaultBrowser", ["default"]],
	["ImportBookmarks", ["chrome", "edge", "brave", "vivaldi", "chromium", "favorites"]],
	["NewFolder", ["group"]],
	["SplitView", ["split screen"]],
	["SeparateSplit", ["unsplit"]],
	["CheckForUpdates", ["upgrade", "version"]],
	["RestartToUpdate", ["upgrade", "relaunch"]],
	["AddExtension", ["install extension", "web store", "plugin", "add-on"]],
	[
		"ManageExtensions",
		["manage extensions", "mods", "remove extension", "uninstall", "plugins", "add-ons"],
	],
	["ChangeAppIcon", ["dock icon", "gold", "alternate icon", "customize"]],
])

/** A keyword is a lesser match than the name: one the query begins does not beat a word of a name it does. */
const KEYWORD_PENALTY = PREFIX_BONUS + 2

/**
 * A command goes above the typed text, so Enter runs it, when the query (spaces aside) begins its name,
 * is at least this long and covers at least half the name's letters: `sett` runs Settings…, while `view`
 * still searches rather than open View Page Source.
 */
const PROMOTE_LENGTH = 3

/** Actions that change or close something, which Enter on a plain word must not run in place of a search. */
const NEVER_PROMOTED: ReadonlySet<ActionId> = new Set([
	"CloseTab",
	"ClearToday",
	"ClearCache",
	"ClearCacheAndReload",
	"NewProfile",
	"ToggleFavorite",
	"ToggleAgentControl",
	"MakeDefaultBrowser",
	"RestartToUpdate",
	"SeparateSplit",
])

interface Ranked<A> {
	readonly item: A
	readonly score: number
}

/** The items that match with their scores, best first; items that match equally keep their order. */
const ranked = <A>(items: ReadonlyArray<A>, score: (item: A) => number | null): Array<Ranked<A>> =>
	items
		.flatMap((item) => {
			const scored = score(item)
			return scored === null ? [] : [{ item, score: scored }]
		})
		.toSorted((a, b) => b.score - a.score)

/** The items that match, best first; items that match equally keep their order. */
const rank = <A>(items: ReadonlyArray<A>, score: (item: A) => number | null): Array<A> =>
	ranked(items, score).map(({ item }) => item)

const best = (...scores: ReadonlyArray<number | null>) => {
	const matched = scores.filter((score) => score !== null)
	return matched.length === 0 ? null : Math.max(...matched)
}

/** An address as the palette matches it: without its scheme and `www.`. */
const bareUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "")

/**
 * What the typed text completes to inline, as in Chrome and Arc: the address it starts that was visited
 * most, as `text` (the typed text, as typed, and the rest) and the `url` it goes to. Text without a `/`
 * completes to a site, whose visits are those of all its pages; text with one, to a page. Between equals
 * the one visited last wins. Text with a space, or that names its scheme, completes to nothing.
 */
export interface Completion {
	readonly text: string
	readonly url: string
}

export const inlineCompletion = (
	history: History,
	tabs: ReadonlyArray<{ readonly url: string }>,
	query: string,
): Completion | null => {
	if (query === "" || /\s/.test(query) || /^[a-z][a-z0-9+.-]*:\/\//i.test(query)) return null
	const typed = query.toLowerCase().replace(/^www\./, "")
	const site = !typed.includes("/")
	const candidates = new Map<string, { url: string; visits: number; lastVisit: number }>()
	const consider = (url: string, visits: number, lastVisit: number) => {
		const match = /^(https?:\/\/)(?:www\.)?([^/?#]+)(.*)$/i.exec(url)
		if (match === null) return
		const [, scheme = "", host = "", rest = ""] = match
		// A site completes to its front page; a page, to itself, without a lone trailing slash.
		const bare = site ? host.toLowerCase() : `${host.toLowerCase()}${rest === "/" ? "" : rest}`
		const lower = bare.toLowerCase()
		if (!lower.startsWith(typed) || lower === typed) return
		const before = candidates.get(bare)
		candidates.set(bare, {
			url: site ? `${scheme}${host}/` : url,
			visits: (before?.visits ?? 0) + visits,
			lastVisit: Math.max(before?.lastVisit ?? 0, lastVisit),
		})
	}
	for (const entry of history) consider(entry.url, entry.visits ?? 1, entry.lastVisit)
	// An open tab counts as a visit, the history aside: it may be on a page the history has not kept.
	for (const tab of tabs) consider(tab.url, 1, 0)
	let chosen: { bare: string; url: string; visits: number; lastVisit: number } | null = null
	for (const [bare, candidate] of candidates) {
		if (
			chosen === null ||
			candidate.visits > chosen.visits ||
			(candidate.visits === chosen.visits && candidate.lastVisit > chosen.lastVisit)
		) {
			chosen = { bare, ...candidate }
		}
	}
	if (chosen === null) return null
	// What was typed past `www.` is kept as typed; only the rest is added.
	return { text: query + chosen.bare.slice(typed.length), url: chosen.url }
}

const section = (title: string, items: ReadonlyArray<PaletteItem>): Array<PaletteSection> =>
	items.length === 0 ? [] : [{ title, items }]

/**
 * The archived tabs that match the query, by title or address, best first; with nothing typed, all of
 * them, newest first. The Archive lists these, and the palette the first few.
 */
export const archiveMatches = (tabs: ReadonlyArray<ArchivedTab>, query: string): Array<ArchivedTab> => {
	const text = query.trim()
	return text === ""
		? [...tabs]
		: rank(tabs, (tab) => best(fuzzyScore(text, titleOf(tab)), fuzzyScore(text, bareUrl(tab.url))))
}

// Keep the highest ranked matching history URL as the destination. Ignore only known Google
// attribution fields when comparing searches, preserving accounts, modes and filters.
const attribution = [
	"source",
	"sourceid",
	"client",
	"ei",
	"ved",
	"oq",
	"gs_lcrp",
	"sclient",
	"sca_esv",
	"gs_lp",
	"iflsig",
	"uact",
	"gs_lcp",
]
const historyKey = (url: string) => {
	if (!/^https?:\/\/(www\.)?google\.com\/search\?/.test(url)) return url
	const page = URL.parse(url)
	if (!page?.searchParams.get("q")) return url
	for (const key of attribution) page.searchParams.delete(key)
	page.searchParams.sort()
	return page.href
}

const tabPriority = (tab: Tab) => (tab.asleep ? 2 : 0) + (tab.zone === "Today" ? 0 : 1)

export const paletteSections = (
	browser: BrowserState,
	history: History,
	query: string,
	completion: Completion | null = null,
): Array<PaletteSection> => {
	const text = query.trim()
	// Opening beside the page (⌃⇧=), the tabs are those that can join it, and actions have no place.
	const splitting = paletteModeOf(browser) === "Split"
	const onScreen = splitOf(browser.splits, browser.activeTabId)?.tabs ?? [browser.activeTabId]
	const others = browser.tabs.filter((tab) =>
		splitting ? tab.zone !== "Favorite" && !onScreen.includes(tab.id) : tab.id !== browser.activeTabId,
	)
	const actions = splitting
		? []
		: ACTIONS.filter((action) => actionAvailable(action.id, browser)).map((action) =>
				PaletteItem.RunAction({ action, title: actionTitle(action, browser) }),
			)
	const current = browser.tabs.find((tab) => tab.id === browser.activeTabId)
	const editing = paletteModeOf(browser) === "CurrentTab" && !!current && text === current.url
	if (editing || (text === "" && paletteModeOf(browser) === "NewTab")) {
		const recent = others.toSorted((a, b) => tabPriority(a) - tabPriority(b)).slice(0, editing ? 3 : 4)
		const feedback = actions.find(({ action }) => action.id === "SendFeedback")
		return [
			...section("Go to", editing ? [PaletteItem.Go({ input: text, url: text })] : []),
			...section(
				"Open Tabs",
				recent.map((tab) => PaletteItem.SwitchTab({ tab })),
			),
			...section(
				"Suggestions",
				feedback
					? [PaletteItem.RunAction({ action: feedback.action, title: "Contact the Team" })]
					: [],
			),
		]
	}
	const suggestions = [
		...section(
			"Open Tabs",
			others.slice(0, MAX_TABS).map((tab) => PaletteItem.SwitchTab({ tab })),
		),
		...section(
			"Suggestions",
			SUGGESTED.flatMap((id) => actions.filter((item) => item.action.id === id)),
		),
	]
	if (text === "") return suggestions
	// Cmd+L starts on the active tab's own address: until it is edited, the suggestions follow it.
	if (text === current?.url) {
		return [{ title: "Go to", items: [PaletteItem.Go({ input: text, url: text })] }, ...suggestions]
	}
	const url = resolveInput(text, browser.searchEngine)
	const tabs = ranked(others, (tab) =>
		best(fuzzyScore(text, titleOf(tab)), fuzzyScore(text, bareUrl(tab.url))),
	)
	// A tab that is open again need not be offered from the Archive too.
	const openUrls = new Set(browser.tabs.map((tab) => tab.url))
	// An archived tab comes back as a tab of its own, not beside the page.
	const archived = splitting
		? []
		: ranked(
				browser.archive.tabs.filter((tab) => !openUrls.has(tab.url)),
				(tab) => best(fuzzyScore(text, titleOf(tab)), fuzzyScore(text, bareUrl(tab.url))),
			)
	// Nor from the history, which also has every page an open or archived tab is on.
	// Opening beside the page, the Archive is left out, so the history offers those pages instead.
	const shown = new Set([...openUrls, ...(splitting ? [] : browser.archive.tabs.map((tab) => tab.url))])
	const seen = new Set([...shown].map(historyKey))
	const visited = ranked(
		history.filter((entry) => !shown.has(entry.url)),
		(entry) => best(fuzzyScore(text, entry.title), fuzzyScore(text, bareUrl(entry.url))),
	).filter(({ item }) => {
		const key = historyKey(item.url)
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
	const keywordScore = (id: ActionId) =>
		best(...(KEYWORDS.get(id) ?? []).map((keyword) => fuzzyScore(text, keyword)))
	const matched = ranked(actions, ({ action, title }) => {
		const keyword = keywordScore(action.id)
		return best(
			fuzzyScore(text, title),
			fuzzyScore(text, action.title),
			keyword === null ? null : keyword - KEYWORD_PENALTY,
		)
	})
	const typed =
		url === searchUrl(browser.searchEngine, text)
			? PaletteItem.Search({ input: text })
			: PaletteItem.Go({ input: text, url })
	// The completion goes first, as Enter takes it; what was typed alone, below it.
	const goTo: PaletteSection =
		completion === null
			? { title: typed._tag === "Search" ? "Search" : "Go to", items: [typed] }
			: {
					title: "Go to",
					items: [PaletteItem.Go({ input: completion.text, url: completion.url }), typed],
				}
	// A mod can never take Enter away from a search or a built-in action.
	const modLinks = splitting
		? []
		: ranked(
				browser.mods.flatMap<
					Extract<PaletteItem, { _tag: "ModCommand" | "ModProvider" | "ModView" }>
				>((mod) => {
					if (!mod.enabled || mod.hidden?.includes("commands")) return []
					const control = providerControl(mod)
					if (control?.action)
						return [
							PaletteItem.ModProvider({
								id: mod.manifest.id,
								title: control.title,
								action: control.action,
							}),
						]
					return [
						...(mod.manifest.ui?.commands ?? []).map((entry) =>
							PaletteItem.ModView({
								id: mod.manifest.id,
								name: mod.manifest.name,
								command: entry.id,
								title: entry.title,
								keywords: entry.keywords ?? [],
							}),
						),
						...(mod.manifest.commands ?? []).map((command) =>
							PaletteItem.ModCommand({ ...command, name: mod.manifest.name }),
						),
					]
				}),
				(item) =>
					fuzzyScore(
						text,
						item._tag === "ModView"
							? [item.title, item.name, ...item.keywords].join(" ")
							: item.title,
					),
			)
	const pages = [
		...section(
			"Bark mods",
			modLinks.slice(0, MAX_ACTIONS).map(({ item }) => item),
		).map((each) => ({ top: modLinks[0]?.score ?? 0, section: each })),
		...section(
			"Open Tabs",
			tabs.slice(0, MAX_TABS).map(({ item }) => PaletteItem.SwitchTab({ tab: item })),
		).map((each) => ({ top: tabs[0]?.score ?? 0, section: each })),
		...section(
			"Archive",
			archived.slice(0, MAX_ARCHIVED).map(({ item }) => PaletteItem.RestoreTab({ tab: item })),
		).map((each) => ({ top: archived[0]?.score ?? 0, section: each })),
		...section(
			"History",
			visited.slice(0, MAX_HISTORY).map(({ item }) => PaletteItem.OpenHistory({ entry: item })),
		).map((each) => ({ top: visited[0]?.score ?? 0, section: each })),
	]
	const commands = section(
		"Commands",
		matched.slice(0, MAX_ACTIONS).map(({ item }) => item),
	)
	// Typed text that plainly names a command runs it on Enter, unless it is or completes to an address.
	const top = matched[0]?.item
	if (
		top !== undefined &&
		typed._tag === "Search" &&
		completion === null &&
		inlineCompletion(history, browser.tabs, text) === null &&
		!NEVER_PROMOTED.has(top.action.id) &&
		namesCommand(text, top.title)
	) {
		return [...commands, goTo, ...pages.map(({ section: each }) => each)]
	}
	// The pages keep their order, so a section does not jump about under the highlight as more is typed;
	// the commands go above the first that matches less well, ahead of pages that barely match.
	const commandScore = matched[0]?.score ?? -Infinity
	const before = pages.findIndex(({ top: score }) => score < commandScore)
	const at = before === -1 ? pages.length : before
	return [
		goTo,
		...pages.slice(0, at).map(({ section: each }) => each),
		...commands,
		...pages.slice(at).map(({ section: each }) => each),
	]
}

/** Whether the query, spaces aside, begins the name and covers at least half its letters. */
const namesCommand = (query: string, name: string) => {
	const wanted = query.toLowerCase().replaceAll(/\s+/g, "")
	const letters = name.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "")
	return (
		wanted.length >= PROMOTE_LENGTH && letters.startsWith(wanted) && wanted.length * 2 >= letters.length
	)
}
