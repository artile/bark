/**
 * The command palette, after Arc's command bar: one field that goes to an address or searches, switches
 * to an open tab, or runs any of the browser's actions. The shell lays this page over the window in a
 * transparent view while `BrowserState.overlay` is `Palette` (`apps/shell/src/browser.ts`), so all it
 * draws is a dim backdrop and the panel. Whatever it sends the shell closes it.
 *
 * Closed, it fades before it goes, as the site controls do (`SiteControls.ts`): it keeps drawing what it
 * last showed, with `leaving` on its layer, and then tells the shell the overlay's view can go.
 *
 * It never leaves the page. Closed, it stays drawn, transparent and inert, on the suggestions it opens
 * on, so opening only turns on `open` and the compositor animates layers that are already rasterized.
 * Inserted on open instead, its first frame had to lay out and paint the whole panel, and missed.
 */
import { styled } from "@bark/mod-ui/html-style"
import {
	type ActionId,
	actionOf,
	BrowserState,
	tabSiteSearch,
	hasOverlay,
	History,
	isRemembered,
	isSearchTemplate,
	matchSiteSearch,
	paletteModeOf,
	modCommand,
	privateOnScreen,
	searchEngineLabel,
	ShellCommand,
	SiteSearch,
	siteSearchUrl,
} from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Layer, Match, Schema, Stream } from "effect"
import { ModFrame } from "./app/Widget.ts"
import { Favicon, type Glyph, Icon } from "./Icon.ts"
import { bindingsFor, isMac } from "./keys.ts"
import { Shortcut } from "./SheetControls.ts"
import {
	type Completion,
	inlineCompletion,
	PaletteItem,
	type PaletteSection,
	paletteSections,
} from "./results.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { searchColors } from "./site-search-color.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { activeTab, displayAddress, titleOf } from "./tabs.ts"
import { shownTheme, themeStyle } from "./theme.ts"
import {
	closeOverlay,
	finishExit,
	PALETTE_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"

const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

const PaletteMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ChangedHistory: { history: History },
	UpdatedQuery: { value: Schema.String, inputType: Schema.String },
	AcceptedCompletion: {},
	ActivatedSiteSearch: { shortcut: SiteSearch, query: Schema.String },
	ClearedSiteSearch: {},
	PressedKey: { key: Schema.String },
	HoveredResult: { index: Schema.Int, at: Point },
	ClickedShortcuts: {},
	ClickedResult: { index: Schema.Int },
	PressedOutside: {},
	BackMod: {},
	DetachMod: {},
	CompletedWaitForExit: {},
})

const PaletteModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the palette was open on when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	/** The profile's history, which the shell sends while the palette is open. */
	history: History,
	query: Schema.String,
	/** Active keyword-triggered site search pill (keyword + Space/Tab), or `null`. */
	siteSearch: Schema.NullOr(SiteSearch),
	/**
	 * Whether the query may complete inline: after typing, not after deleting, as in Chrome, so a
	 * completion can be backed out of.
	 */
	completing: Schema.Boolean,
	/** The highlighted result, counted through the sections; Enter runs it. */
	highlighted: Schema.Int,
	/**
	 * Where the pointer was when it last highlighted a result. Results that scroll or change under a
	 * still pointer report a hover at the same place, which must not take the highlight from the keys.
	 */
	pointer: Schema.NullOr(Point),
})
type PaletteModel = typeof PaletteModel.Type

const PaletteDef = Html.component({ name: "Palette", model: PaletteModel, message: PaletteMessage })

type H = Component.Helper<typeof PaletteDef>

const QueryInput = Html.ref("Palette.query", "input")
const ResultRow = Html.ref("Palette.result", "li")
const FirstSection = Html.ref("Palette.firstSection", "ul")

const GLYPHS = {
	NewTab: "plus",
	OpenLocation: "search",
	CloseTab: "close",
	ReopenClosedTab: "reopen",
	DuplicateTab: "duplicate",
	CopyUrl: "link",
	CopyMarkdownUrl: "link",
	OpenInTab: "expand",
	OpenInOtherEngine: "expand",
	ToggleSiteEngine: "switch",
	Reload: "reload",
	ReloadWithoutCache: "reload",
	ClearCache: "clear",
	ClearCacheAndReload: "reload",
	GoBack: "back",
	GoForward: "forward",
	ZoomIn: "zoom",
	ZoomOut: "minus",
	ActualSize: "zoom",
	ViewSource: "code",
	Print: "share",
	TakeScreenshot: "camera",
	NextTab: "switch",
	PreviousTab: "switch",
	TogglePin: "pin",
	ToggleFavorite: "star",
	ClearToday: "clear",
	ShowArchive: "archive",
	ShowHistory: "reopen",
	ToggleSidebar: "sidebar",
	ResetSidebarWidth: "sidebar",
	SwitchAddressBar: "switch",
	EditTheme: "brush",
	ImportArcThemes: "import",
	NewProfile: "plus",
	NewPrivateProfile: "private",
	ClosePrivateProfile: "close",
	NextProfile: "forward",
	PreviousProfile: "back",
	ShowDownloads: "downloads",
	PlayIntro: "play",
	ShowOnboarding: "sparkle",
	ShowShortcuts: "sliders",
	SendFeedback: "chat",
	ShowSettings: "gear",
	ClearBrowsingData: "clear",
	ToggleFullScreen: "expand",
	PictureInPicture: "pip",
	OpenDevTools: "code",
	OpenUiDevTools: "code",
	ImportFromArc: "import",
	ImportBookmarks: "import",
	ToggleAgentControl: "agent",
	InstallCommandLineTool: "code",
	NewPullRequestsFolder: "pull-request",
	FindInPage: "search",
	FindNext: "chevron-down",
	FindPrevious: "chevron-up",
	MakeDefaultBrowser: "globe",
	NewFolder: "folder",
	SplitView: "split",
	SeparateSplit: "split",
	CheckForUpdates: "reload",
	RestartToUpdate: "sparkle",
	AddExtension: "puzzle",
	ManageExtensions: "puzzle",
	ChangeAppIcon: "brush",
} satisfies Record<ActionId, Glyph>

const isOpen = (model: PaletteModel) => model.browser !== null && paletteModeOf(model.browser) !== null

/**
 * The state the palette draws: the browser's while it is open or closed, and the one it closed on while
 * it fades.
 */
const shownOf = (model: PaletteModel): BrowserState | null =>
	isOpen(model) ? model.browser : (model.leaving ?? model.browser)

/**
 * Its exit is over: the shell can take the view away, and the palette is drawn closed again (`EXITED`),
 * scrolled to the top of the suggestions it next opens on.
 */
const EXITED = {
	siteSearch: null,
	leaving: null,
	query: "",
	completing: false,
	highlighted: 0,
	pointer: null,
} satisfies Partial<PaletteModel>
const scrollToTop = HtmlCommand.scrollIntoView(FirstSection, silent, { block: "start" })

const MAX_SITE_RESULTS = 6
const HISTORY_TEMPLATE = "chrome://history/?q=%s"
const BOOKMARKS_TEMPLATE = "chrome://bookmarks/?q=%s"

/** Arc's local templates identify a source, never a URL to fill with the query. */
const siteSections = (
	site: SiteSearch,
	query: string,
	history: History,
	browser: BrowserState,
): Array<PaletteSection> => {
	const needle = query.trim().toLowerCase()
	const matches = (page: Parameters<typeof titleOf>[0]) =>
		page.title.toLowerCase().includes(needle) ||
		page.url.toLowerCase().includes(needle) ||
		(page.name?.toLowerCase().includes(needle) ?? false)
	if (site.template === BOOKMARKS_TEMPLATE) {
		const items = browser.tabs
			.filter((tab) => (tab.zone === "Pinned" || tab.zone === "Favorite") && matches(tab))
			.slice(0, MAX_SITE_RESULTS)
			.map((tab) => PaletteItem.SwitchTab({ tab }))
		return items.length ? [{ title: "", items }] : []
	}
	if (site.template === HISTORY_TEMPLATE) {
		if (privateOnScreen(browser)) return []
		// The shell treats free text, including an address with spaces, as a web search.
		const recent = history
			.filter((entry) => isRemembered(entry.url) && !entry.url.includes(" ") && matches(entry))
			.slice(0, MAX_SITE_RESULTS)
			.map((entry) => PaletteItem.OpenHistory({ entry }))
		const journal = PaletteItem.RunAction({ action: actionOf("ShowHistory"), title: "View Full History" })
		return [{ title: "", items: [...recent, journal] }]
	}
	// siteSearchUrl falls back to Google for invalid templates.
	if (!isSearchTemplate(site.template)) return []
	return webSections(site, query, privateOnScreen(browser) ? [] : history)
}

/**
 * Search terms, newest first, from this profile. Only read an entire query parameter
 * marked %s, never a page title, arbitrary URL path or tracking parameter. Fixed
 * parameters distinguish e.g. Google AI (?udm=50) from ordinary Google searches.
 */
const webSections = (site: SiteSearch, query: string, history: History): Array<PaletteSection> => {
	const text = query.trim()
	const terms = new Map<string, string>()
	const needle = text.toLowerCase()
	if (text) terms.set(needle, text)
	const template = URL.parse(site.template)
	if (template && history.length > 0) {
		const params = [...template.searchParams]
		const key = params.find(([, value]) => value === "%s")?.[0]
		if (key !== undefined) {
			const fixed = params.filter(([name]) => name !== key)
			for (const { url } of history) {
				if (!url.startsWith(template.origin)) continue
				const page = URL.parse(url)
				if (!page || page.origin !== template.origin || page.pathname !== template.pathname) continue
				if (!fixed.every(([name, value]) => page.searchParams.get(name) === value)) continue
				const term = page.searchParams.get(key)?.trim()
				if (!term) continue
				const folded = term.toLowerCase()
				if (folded.startsWith(needle) && !terms.has(folded)) terms.set(folded, term)
				if (terms.size === MAX_SITE_RESULTS) break
			}
		}
	}
	const items = [...terms.values()].map((input) => PaletteItem.Search({ input }))
	return items.length ? [{ title: "", items }] : []
}

/**
 * The sections for the state and query last asked about. A hover or an arrow key renders the palette
 * again on the same state and query, which need not match every tab and action again.
 */
const sectionsCache = new WeakMap<
	BrowserState,
	{
		query: string
		siteSearch: SiteSearch | null
		completing: boolean
		history: History
		completion: Completion | null
		sections: Array<PaletteSection>
	}
>()

const resultsOf = (model: PaletteModel) => {
	const shown = shownOf(model)
	if (shown === null) return { completion: null, sections: [] }
	const cached = sectionsCache.get(shown)
	if (
		cached?.query === model.query &&
		cached.siteSearch === model.siteSearch &&
		cached.completing === model.completing &&
		cached.history === model.history
	) {
		return cached
	}
	// Opening beside the page, the typed text opens there too, so it completes just the same.
	const completion =
		model.siteSearch === null && model.completing
			? inlineCompletion(model.history, shown.tabs, model.query)
			: null
	const sections =
		model.siteSearch === null
			? paletteSections(shown, model.history, model.query, completion)
			: siteSections(model.siteSearch, model.query, model.history, shown)
	const results = {
		query: model.query,
		siteSearch: model.siteSearch,
		completing: model.completing,
		history: model.history,
		completion,
		sections,
	}
	sectionsCache.set(shown, results)
	return results
}

const sectionsOf = (model: PaletteModel): Array<PaletteSection> => resultsOf(model).sections

/** What the query completes to inline, shown after it and taken by Enter, Tab or → at its end. */
const completionOf = (model: PaletteModel): Completion | null => resultsOf(model).completion

const itemsOf = (model: PaletteModel) => sectionsOf(model).flatMap((section) => section.items)

/**
 * What picking the item asks the shell for: typed text opens a tab or navigates the active one, and in
 * Split View (⌃⇧=) both it and a picked tab go beside the active tab.
 */
const commandFor = (item: PaletteItem, browser: BrowserState): ShellCommand => {
	const tab = activeTab(browser)
	const mode = paletteModeOf(browser)
	const open = (input: string) =>
		Match.value(mode).pipe(
			Match.when("Split", () => ShellCommand.cases.SplitWithNewTab.make({ input })),
			Match.when("CurrentTab", () =>
				tab === undefined
					? ShellCommand.cases.OpenTab.make({ input })
					: ShellCommand.cases.NavigateTab.make({ id: tab.id, input }),
			),
			Match.whenOr("NewTab", null, () => ShellCommand.cases.OpenTab.make({ input })),
			Match.exhaustive,
		)
	return PaletteItem.$match(item, {
		Go: ({ input }) => open(input),
		Search: ({ input }) => open(input),
		SwitchTab: ({ tab: target }) =>
			Match.value(mode).pipe(
				Match.when("Split", () =>
					ShellCommand.cases.SplitWithTab.make({ id: target.id, side: "Right" }),
				),
				Match.whenOr("NewTab", "CurrentTab", null, () =>
					ShellCommand.cases.SelectTab.make({ id: target.id }),
				),
				Match.exhaustive,
			),
		RestoreTab: ({ tab: archived }) => ShellCommand.cases.RestoreArchivedTab.make({ id: archived.id }),
		ModProvider: ({ id, action }) =>
			ShellCommand.cases.UseModProvider.make({ profile: browser.activeProfileId, id, action }),
		ModView: ({ id, command }) =>
			ShellCommand.cases.OpenModCommand.make({
				profile: browser.activeProfileId,
				id,
				command,
				detach: false,
			}),
		ModCommand: ({ url }) => open(url),
		OpenHistory: ({ entry }) => open(entry.url),
		RunAction: ({ action }) => ShellCommand.cases.RunAction.make({ id: action.id }),
	})
}

const changedBrowserState = PaletteDef.update("ChangedBrowserState", ($, { state }) => {
	const before = $.model.browser === null ? null : paletteModeOf($.model.browser)
	const mode = paletteModeOf(state)
	if (mode === null) {
		return before === null
			? $.evolve({ browser: state })
			: $.evolve({ browser: state, leaving: $.model.browser }).run(
					waitForExit(PALETTE_EXIT_MS, PaletteMessage.CompletedWaitForExit()),
				)
	}
	if (mode === before) {
		const previous = $.model.browser
		const next = $.evolve({ browser: state })
		return hasOverlay(previous, "Palette") &&
			previous.overlay.mod &&
			hasOverlay(state, "Palette") &&
			!state.overlay.mod
			? next.run(HtmlCommand.focus(QueryInput, silent))
			: next
	}
	// Opened, or switched between Cmd+T and Cmd+L: start over, with the active tab's URL selected for Cmd+L.
	// Opened again mid-fade, the fade turns around from wherever it got to.
	return $.evolve({
		browser: state,
		leaving: null,
		query: mode === "CurrentTab" ? (activeTab(state)?.url ?? "") : "",
		siteSearch: null,
		completing: false,
		highlighted: 0,
		pointer: null,
	})
		.run(HtmlCommand.focus(QueryInput, silent))
		.run(HtmlCommand.select(QueryInput, silent))
})

/** The command that picks the result at `index`, if there is one. */
const pick = (model: PaletteModel, index: number) => {
	const item = itemsOf(model)[index]
	if (item === undefined || model.browser === null) return undefined
	if (model.siteSearch?.template === BOOKMARKS_TEMPLATE && item._tag === "SwitchTab") {
		return send(ShellCommand.cases.SelectTab.make({ id: item.tab.id }))
	}
	if (model.siteSearch !== null && item._tag === "Search") {
		const url = siteSearchUrl(model.siteSearch, item.input)
		return send(commandFor(PaletteItem.Go({ input: url, url }), model.browser))
	}
	return send(commandFor(item, model.browser))
}

const pressedKey = PaletteDef.update("PressedKey", ($, { key }) => {
	const count = itemsOf($.model).length
	const step = (by: number) => {
		if (count === 0) return $.model
		const highlighted = ($.model.highlighted + by + count) % count
		return $.evolve({ highlighted }).run(
			HtmlCommand.scrollIntoView(ResultRow.at(String(highlighted)), silent, { block: "nearest" }),
		)
	}
	if (key === "ArrowDown") return step(1)
	if (key === "ArrowUp") return step(-1)
	if (key === "Escape") return $.run(closeOverlay)
	const command = pick($.model, $.model.highlighted)
	return command === undefined ? $.model : $.run(command)
})

const HANDLED_KEYS = new Set(["ArrowDown", "ArrowUp", "Enter", "Escape"])

const ItemContent = (h: H, item: PaletteItem, browser: BrowserState, site: SiteSearch | null) => {
	const pageTitle = (text: string, url: string) =>
		h.span
			.class("palette-title")
			.attr("title", text + " — " + displayAddress(url))
			.children(text)
	const favicon = (tab: Parameters<typeof Favicon>[1]) =>
		h.span.class("palette-favicon").children(Favicon(h, tab))
	const mode = paletteModeOf(browser)
	const destination = Match.value(mode).pipe(
		Match.when("CurrentTab", () => "Open"),
		Match.when("Split", () => "Open in Split View"),
		Match.whenOr("NewTab", null, () => "Open in New Tab"),
		Match.exhaustive,
	)
	return PaletteItem.$match(item, {
		Go: ({ input, url }) => {
			const current = activeTab(browser)
			if (mode === "CurrentTab" && current?.url === url && input === url)
				return [favicon(current), pageTitle(titleOf(current), url)]
			return [
				Icon(h, "globe"),
				pageTitle(input, url),
				h.span.class("palette-hint").children(destination),
			]
		},
		Search: ({ input }) => [
			Icon(h, "search"),
			h.span
				.class("palette-title")
				.attr("title", `Search ${searchEngineLabel(browser.searchEngine)}`)
				.children(input),
			mode === "Split" && h.span.class("palette-hint").children(destination),
		],
		// Even a bark-icon URL can fetch a site's icon. Local searches use built-in glyphs.
		SwitchTab: ({ tab }) => [
			site ? Icon(h, tab.zone === "Favorite" ? "star" : "pin") : favicon(tab),
			pageTitle(titleOf(tab), tab.url),
			h.span
				.class("palette-hint")
				.children(!site && mode === "Split" ? "Add to Split View" : "Switch to Tab"),
		],
		RestoreTab: ({ tab }) => [
			favicon(tab),
			pageTitle(titleOf(tab), tab.url),
			h.span.class("palette-hint").children("Restore from Archive"),
		],
		OpenHistory: ({ entry }) => [
			site ? Icon(h, "reopen") : favicon(entry),
			pageTitle(titleOf(entry), entry.url),
			mode === "Split"
				? h.span.class("palette-hint").children(destination)
				: h.span
						.class("palette-address")
						.attr("title", entry.url)
						.children("— " + displayAddress(entry.url)),
		],
		ModProvider: ({ title }) => [
			Icon(h, "key"),
			h.span.class("palette-title").children(title),
			h.span.class("palette-hint").children("Browser extension"),
		],
		ModView: ({ title, name }) => [
			Icon(h, "puzzle"),
			h.span.class("palette-title").attr("title", name).children(title),
			h.span.class("palette-hint").children("Open command"),
		],
		ModCommand: ({ title: text, name, url }) => [
			Icon(h, "puzzle"),
			pageTitle(text, url),
			h.span.class("palette-hint").children(name),
		],
		RunAction: ({ action, title }) => [
			Icon(h, GLYPHS[action.id]),
			h.span.class("palette-title").children(title),
			(action.id !== "SendFeedback" || title === action.title) &&
				Shortcut(h, bindingsFor(action.id, browser.shortcuts)[0], isMac(browser)),
		],
	})
}

const Results = (h: H, model: PaletteModel, browser: BrowserState, items: ReadonlyArray<PaletteItem>) => {
	return h.div
		.class("palette-results")
		.attrs({ id: "palette-results", role: "listbox", "aria-label": "Results" })
		.children(
			items.length > 0 &&
				h.ul
					.ref(FirstSection)
					.attr("role", "presentation")
					.children(
						items.map((item, at) =>
							h.li
								.ref(ResultRow.at(String(at)))
								.class("palette-row", at === model.highlighted && "highlighted")
								.attrs({
									id: `palette-result-${at}`,
									role: "option",
									"aria-selected": String(at === model.highlighted),
								})
								.on("mouseenter", ({ x, y }) =>
									PaletteMessage.HoveredResult({ index: at, at: { x, y } }),
								)
								.on("click", PaletteMessage.ClickedResult({ index: at }))
								.children(
									model.siteSearch !== null && item._tag === "Search"
										? [
												Icon(h, "search"),
												h.span.class("palette-title").children(item.input),
											]
										: ItemContent(h, item, browser, model.siteSearch),
								),
						),
					),
		)
}

const EmptySiteSearch = (h: H, site: SiteSearch) => {
	const status = h.div.class("palette-heading").attr("role", "status")
	if (site.template === HISTORY_TEMPLATE) return status.children("History is unavailable in Private.")
	if (site.template === BOOKMARKS_TEMPLATE) return status.children("No matching bookmarks.")
	return null
}

const NewTabViews = (h: H, browser: BrowserState) => {
	const views = browser.mods.flatMap((mod) => {
		const view = mod.manifest.ui?.newTab
		if (!view || !mod.enabled || mod.hidden?.includes("newTab")) return []
		return [
			h.section
				.key(mod.manifest.id)
				.children(
					h.h2.class("palette-heading").children(mod.manifest.name),
					ModFrame(h, browser.activeProfileId, mod, "newTab", { height: view.height + "px" }),
				),
		]
	})
	return views.length ? h.div.class("new-tab-mods").children(views) : null
}

const CommandView = (h: H, browser: BrowserState, route: { id: string; command: string }, open: boolean) => {
	const mod = browser.mods.find((each) => each.manifest.id === route.id)
	const entry = modCommand(mod, route.command)
	return [
		styled(h.div, { layout: "row", gap: "md", height: 48, foreground: "text", font: "body" })
			.class("mod-command-header")
			.on("keydown", ({ key }) => (key === "Escape" ? PaletteMessage.BackMod() : undefined))
			.children(
				h.button
					.class("icon-button")
					.attrs({
						"aria-label": "Back to commands",
						title: "Back to commands",
					})
					.on("click", PaletteMessage.BackMod())
					.children(Icon(h, "back")),
				styled(h.span, { foreground: "muted" })
					.class("mod-command-owner")
					.children(mod?.manifest.name ?? "Bark mods"),
				Icon(h, "chevron-right"),
				h.strong.children(entry?.title ?? "Command unavailable"),
				h.span.class("mod-command-space"),
				entry &&
					h.button
						.class("icon-button")
						.attrs({
							"aria-label": "Pop out command",
							title: "Pop out command",
						})
						.on("click", PaletteMessage.DetachMod())
						.children(Icon(h, "expand")),
				h.button
					.class("icon-button")
					.attrs({
						"aria-label": "Close command",
						title: "Close command",
					})
					.on("click", PaletteMessage.PressedOutside())
					.children(Icon(h, "close")),
			),
		open &&
			mod &&
			entry &&
			ModFrame(h, browser.activeProfileId, mod, "command", { height: entry.height + "px" }, entry.id),
	]
}

/** The palette without its services, which a test provides. */
export const PaletteNoDeps = PaletteDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		history: [],
		query: "",
		siteSearch: null,
		completing: false,
		highlighted: 0,
		pointer: null,
	}),
	update: {
		ChangedBrowserState: changedBrowserState,
		ChangedHistory: ($, { history }) =>
			$.evolve({ history, highlighted: $.model.siteSearch === null ? $.model.highlighted : 0 }),
		UpdatedQuery: ($, { value, inputType }) => {
			if ($.model.siteSearch === null && !inputType.startsWith("delete")) {
				const shortcuts = $.model.browser?.siteSearches ?? []
				const matched = matchSiteSearch(value, shortcuts)
				if (matched !== null) {
					return $.evolve({
						siteSearch: matched.shortcut,
						query: matched.query,
						completing: false,
						highlighted: 0,
					}).run(HtmlCommand.focus(QueryInput, silent))
				}
			}
			return $.evolve({
				query: value,
				completing: !inputType.startsWith("delete"),
				highlighted: 0,
			}).run(scrollToTop)
		},
		AcceptedCompletion: ($) => {
			const completion = completionOf($.model)
			return completion === null
				? $.model
				: $.evolve({ query: completion.text, completing: false, highlighted: 0 })
		},
		ActivatedSiteSearch: ($, { shortcut, query }) =>
			$.evolve({ siteSearch: shortcut, query, completing: false, highlighted: 0 }).run(
				HtmlCommand.focus(QueryInput, silent),
			),
		ClearedSiteSearch: ($) =>
			$.evolve({ siteSearch: null, completing: false, highlighted: 0 }).run(
				HtmlCommand.focus(QueryInput, silent),
			),
		PressedKey: pressedKey,
		HoveredResult: ($, { index, at }) =>
			$.model.pointer?.x === at.x && $.model.pointer.y === at.y
				? $.model
				: $.evolve({ highlighted: index, pointer: at }),
		ClickedShortcuts: ($) => $.run(send(ShellCommand.cases.RunAction.make({ id: "ShowShortcuts" }))),
		ClickedResult: ($, { index }) => {
			const command = pick($.model, index)
			return command === undefined ? $.model : $.run(command)
		},
		BackMod: ($) => $.run(send(ShellCommand.cases.BackModCommand.make({}))),
		DetachMod: ($) => {
			const browser = $.model.browser
			if (!hasOverlay(browser, "Palette") || !browser.overlay.mod) return $.model
			return $.run(
				send(
					ShellCommand.cases.OpenModCommand.make({
						...browser.overlay.mod,
						profile: browser.activeProfileId,
						detach: true,
					}),
				),
			)
		},
		PressedOutside: ($) => {
			if (isOpen($.model)) return $.run(closeOverlay)
			// A press while it fades is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve(EXITED).run(finishExit).run(scrollToTop)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve(EXITED).run(finishExit).run(scrollToTop),
	},
	subscriptions: () => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => PaletteMessage.ChangedBrowserState({ state })),
			),
		),
		Subscription.make(
			"history",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.histories)).pipe(
				Stream.map((history) => PaletteMessage.ChangedHistory({ history })),
			),
		),
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model)
		const route = hasOverlay(browser, "Palette") ? browser.overlay.mod : undefined
		const completion = open && !route && model.siteSearch === null ? completionOf(model) : null
		const siteShortcuts = browser?.siteSearches ?? []
		const items = itemsOf(model)
		const hasResults = items.length > 0
		const hasHighlight = items[model.highlighted] !== undefined
		const address =
			browser !== null &&
			browser.addressBar === "Sidebar" &&
			browser.sidebarVisible &&
			paletteModeOf(browser) === "CurrentTab"
		const page = address ? activeTab(browser) : undefined
		return h.div
			.class("palette-layer", open ? "open" : model.leaving !== null && "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(
				browser !== null && [
					h.div.class("palette-backdrop").on("pointerdown", PaletteMessage.PressedOutside()),
					h.div
						.class(
							"palette",
							!route && "command-palette",
							!route && address && "address-palette",
							model.siteSearch !== null && "site-search",
						)
						.style(searchColors(model.siteSearch, browser.tabs))
						.attrs({ role: "dialog", "aria-label": "Command Bar" })
						.attr("inert", open ? undefined : "")
						.children(
							route
								? CommandView(h, browser, route, open)
								: [
										h.label.class("palette-field").children(
											page && page.url === model.query && !model.siteSearch
												? Favicon(h, page)
												: Icon(h, "search"),
											model.siteSearch !== null &&
												h.span
													.key("site-pill")
													.class("palette-site-pill")
													.children(model.siteSearch.name),
											h.span
												.key("input")
												.class("palette-input")
												.children(
													completion !== null &&
														h.span
															.class("palette-completion")
															.attr("aria-hidden", "true")
															.children(
																h.span
																	.class("palette-typed")
																	.children(model.query),
																h.span
																	.class("palette-rest")
																	.children(
																		completion.text.slice(
																			model.query.length,
																		),
																	),
															),
													// Keyed: unkeyed siblings are matched by position, so the completion
													// appearing before it would take its place and a new, unfocused input
													// would be made mid-typing.
													h.input
														.key("query")
														.ref(QueryInput)
														.attrs({
															type: "text",
															role: "combobox",
															"aria-label": "Search or enter URL",
															"aria-autocomplete": "list",
															"aria-expanded": String(hasResults),
															"aria-controls": "palette-results",
															"aria-activedescendant": hasHighlight
																? `palette-result-${model.highlighted}`
																: undefined,
															// The Private profile says so where its pages are opened.
															placeholder:
																model.siteSearch !== null
																	? "Search…"
																	: privateOnScreen(browser)
																		? "Search Privately or Enter URL…"
																		: "Search or Enter URL…",
															spellcheck: "false",
															autocomplete: "off",
														})
														.value(model.query)
														.on("input", ({ value, inputType }) =>
															PaletteMessage.UpdatedQuery({ value, inputType }),
														)
														.on(
															"keydown",
															({
																key,
																composing,
																selectionStart,
																selectionEnd,
															}) => {
																if (composing) return undefined
																if (
																	model.siteSearch !== null &&
																	key === "Backspace" &&
																	model.query === ""
																) {
																	return PaletteMessage.ClearedSiteSearch()
																}
																if (
																	model.siteSearch === null &&
																	key === "Tab"
																) {
																	const shortcut = tabSiteSearch(
																		model.query,
																		siteShortcuts,
																	)
																	if (shortcut !== null) {
																		return PaletteMessage.ActivatedSiteSearch(
																			{
																				shortcut,
																				query: "",
																			},
																		)
																	}
																}
																const atEnd =
																	selectionStart === model.query.length &&
																	selectionEnd === model.query.length
																if (
																	completion !== null &&
																	(key === "Tab" ||
																		(key === "ArrowRight" && atEnd))
																) {
																	return PaletteMessage.AcceptedCompletion()
																}
																return HANDLED_KEYS.has(key)
																	? PaletteMessage.PressedKey({ key })
																	: undefined
															},
															{ preventDefault: true },
														),
												),
										),
										model.siteSearch === null &&
											h.button
												.class("palette-info")
												.attrs({
													type: "button",
													"aria-label": "Keyboard Shortcuts",
													title: "Keyboard Shortcuts",
												})
												.on("click", PaletteMessage.ClickedShortcuts()),
										open &&
											!model.query &&
											model.siteSearch === null &&
											paletteModeOf(browser) === "NewTab" &&
											NewTabViews(h, browser),
										Results(h, model, browser, items),
										!hasResults &&
											model.siteSearch &&
											EmptySiteSearch(h, model.siteSearch),
									],
						),
				],
			)
	},
})

export const Palette = PaletteNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
