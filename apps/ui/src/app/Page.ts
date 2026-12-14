/**
 * What the browser UI draws in and behind the page's place (`App.ts`): the shell lays the tabs' own views
 * over it, so this shows only where they leave room. That is the window's themed backdrop, a blank page
 * with no tab, the dividers and ring of a split, and a tab's page that could not load or is waking.
 */
import {
	type Theme,
	backdropOf,
	BrowserState,
	DEFAULT_THEME,
	type PageProblem,
	SIDE_PANEL_HEADER_HEIGHT,
	type SidePanel,
	splitOf,
	type Tab,
} from "@bark/protocol"
import { Icon, Mark } from "../Icon.ts"
import { primaryKeys } from "../keys.ts"
import { problemText } from "../page-problem.ts"
import { shownWindowOpacity, themeStyle } from "../theme.ts"
import { AppMessage, type H } from "./def.ts"
import { TrackSplitDivider } from "./mounts.ts"

/**
 * The page's place with no tab on screen, as a blank tab: the top bar's card carries on down to the
 * page's foot in the bar's colour, so the bar never hangs over nothing. In it, the mark, the way to open
 * a page (the palette, as ⌘T), and, when there is one to bring back, the last tab closed.
 */
export const EmptyPage = (h: H, browser: BrowserState) => {
	const newTab = primaryKeys(browser, "NewTab")
	const reopen = primaryKeys(browser, "ReopenClosedTab")
	return h.div.class("empty-page").children(
		h.div.class("empty-start").children(
			Mark(h),
			h.p.class("empty-title").children("No tabs open"),
			h.button
				.class("empty-search")
				.on("click", AppMessage.ClickedNewTab())
				.children(
					Icon(h, "search"),
					h.span.class("empty-search-label").children("Search or enter URL"),
					newTab.length > 0 &&
						h.span
							.class("empty-search-keys")
							.attr("aria-hidden", "true")
							.children(newTab.map((key) => h.kbd.children(key))),
				),
			browser.closedTabs > 0 &&
				h.button
					.class("empty-reopen")
					.on("click", AppMessage.ClickedReopenClosedTab())
					.children(
						Icon(h, "reopen"),
						h.span.class("empty-reopen-label").children("Reopen Closed Tab"),
						reopen.length > 0 &&
							h.span
								.class("empty-search-keys")
								.attr("aria-hidden", "true")
								.children(reopen.map((key) => h.kbd.children(key))),
					),
		),
	)
}

/**
 * Bark's own page in a tab's place when its page could not load or crashed (`Tab.problem`): the shell
 * takes the blank page off the screen, so this shows through, with the way to load it again.
 */
const PageProblemView = (h: H, tab: Tab, problem: PageProblem) => {
	const text = problemText(problem)
	return h.div
		.class("page-problem")
		.attr("role", "alert")
		.children(
			h.h2.class("page-problem-title").children(text.title),
			h.p.class("page-problem-detail").children(text.detail),
			text.code !== null && h.p.class("page-problem-code").children(text.code),
			h.button
				.class("page-problem-button")
				.on("click", AppMessage.ClickedReloadTab({ id: tab.id }))
				.children(text.action),
		)
}

/**
 * What a tab last looked like, in its page's place while its page loads again (`Tab.waking`): the shell
 * draws the page clear until it paints, so this shows through rather than a blank page. A tab with no
 * snapshot shows the theme, with the loading line along its top.
 */
const PageWakingView = (h: H, tab: Tab) =>
	h.div
		.class("page-waking")
		.attr("aria-hidden", "true")
		.children(
			tab.snapshot !== null &&
				h.img.class("page-waking-snapshot").attrs({ src: tab.snapshot, alt: "", draggable: "false" }),
			h.div.class("page-waking-line"),
		)

/**
 * The page's place, laid out as the shell lays the tabs over it (`paneSpans`): the active tab, or its
 * split's panes side by side. Between a split's panes, a divider in each gap that drags to resize the
 * panes beside it (double-click to even them out), and a ring round the focused pane, in the gap round
 * it. A pane whose page could not load or crashed shows why, and one whose page is loading again shows
 * what it last looked like.
 */
export const PagePanes = (h: H, browser: BrowserState) => {
	const split = splitOf(browser.splits, browser.activeTabId)
	const shown = split?.tabs ?? (browser.activeTabId === null ? [] : [browser.activeTabId])
	if (shown.length === 0) return null
	return h.div.class("split-panes").children(
		shown.flatMap((id, index) => {
			const tab = browser.tabs.find((each) => each.id === id)
			return [
				split !== undefined &&
					index > 0 &&
					h.div
						.key(`divider-${index}`)
						.class("split-divider")
						.attr("aria-hidden", "true")
						.on("dblclick", AppMessage.DoubleClickedSplitDivider({ id: split.id }))
						.onMount(TrackSplitDivider({ id: split.id, index: index - 1 })),
				h.div
					.key(id)
					.class("split-pane", split !== undefined && id === browser.activeTabId && "focused")
					.style({ flexGrow: String(split?.sizes[index] ?? 1) })
					.children(
						tab !== undefined &&
							(tab.problem !== null
								? PageProblemView(h, tab, tab.problem)
								: tab.waking && PageWakingView(h, tab)),
					),
			]
		}),
	)
}

/**
 * An extension's side panel (`chrome.sidePanel`), docked at the right of the page's place: a card at
 * `SidePanel.frame` with a header naming the extension and a button that closes it. The shell lays the
 * panel's own page over the card, under the header (`apps/shell/src/browser.ts`).
 */
export const SidePanelCard = (h: H, panel: SidePanel) =>
	h.aside
		.class("side-panel")
		.attrs({ "aria-label": panel.name })
		.style({
			"--side-panel-x": `${panel.frame.x}px`,
			"--side-panel-y": `${panel.frame.y}px`,
			"--side-panel-width": `${panel.frame.width}px`,
			"--side-panel-height": `${panel.frame.height}px`,
			"--side-panel-header": `${SIDE_PANEL_HEADER_HEIGHT}px`,
		})
		.children(
			h.div
				.class("side-panel-header")
				.children(
					panel.icon !== "" &&
						h.img
							.class("side-panel-icon")
							.attrs({ src: panel.icon, alt: "", draggable: "false" }),
					h.span.class("side-panel-title").children(panel.name),
					h.button
						.class("icon-button", "side-panel-close")
						.attrs({ title: "Close side panel", "aria-label": "Close side panel" })
						.on("click", AppMessage.ClickedCloseSidePanel())
						.children(Icon(h, "close")),
				),
		)

const BackdropLayer = (h: H, theme: Theme, appearance: BrowserState["appearance"]) => {
	const style = themeStyle(backdropOf(theme, appearance), theme.origin)
	return h.div.class("backdrop-layer").children(
		h.div.class("backdrop").style({
			"--backdrop": style["--backdrop"] ?? "",
			"--grain": style["--grain"] ?? "0",
			"--top-glow": style["--top-glow"] ?? "1",
		}),
	)
}

/**
 * The window's colour: a layer for each profile's theme, stacked, of which `SwipeProfiles` shows the
 * active profile's, and fades the next one's in over it as a swipe brings it in. All of them as solid as
 * the window's opacity, so the desktop shows through where the window can show it.
 */
export const Backdrops = (h: H, browser: BrowserState | null) =>
	h.div
		.class("backdrops")
		.attr("aria-hidden", "true")
		.style({ "--window-opacity": shownWindowOpacity(browser).toFixed(2) })
		.children(
			browser === null
				? BackdropLayer(h, DEFAULT_THEME, "Light")
				: browser.profiles.map((profile) =>
						BackdropLayer(
							h,
							browser.themes.find((theme) => theme.id === profile.themeId) ?? DEFAULT_THEME,
							browser.appearance,
						),
					),
		)
