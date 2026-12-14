/**
 * The shell owns the Control-Tab gesture, including release and cancellation. The
 * overlay only paints the current cursor. Looking at a card never wakes its tab.
 */
import { BrowserState, hasOverlay, ShellCommand, type Tab, TabId } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Layer, Schema, Stream } from "effect"
import { Favicon } from "./Icon.ts"
import {
	closeOverlay,
	finishExit,
	silent,
	TAB_SWITCHER_EXIT_MS,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { displayAddress, titleOf } from "./tabs.ts"
import { shownTheme, themeStyle } from "./theme.ts"
import "./tab-switcher.css"

const TabSwitcherMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ClickedTab: { id: TabId },
	PressedOutside: {},
	FailedPreview: { url: Schema.String },
	CompletedWaitForExit: {},
})

const TabSwitcherModel = Schema.Struct({
	/** Only keep the last open state, through the short exit fade. */
	shown: Schema.NullOr(BrowserState),
	leaving: Schema.Boolean,
	failed: Schema.Array(Schema.String),
})
const TabSwitcherDef = Html.component({
	name: "TabSwitcher",
	model: TabSwitcherModel,
	message: TabSwitcherMessage,
})
type H = Component.Helper<typeof TabSwitcherDef>
const List = Html.ref("TabSwitcher.list", "div")
const Card = Html.ref("TabSwitcher.card", "button")
const closed = { shown: null, leaving: false, failed: [] }

// The active profile's tabs are in the top-level list. All other profiles
// keep their own lists. Never show another profile's pages in a private window.
const tabFor = (browser: BrowserState, id: TabId) => {
	const current = browser.tabs.find((tab) => tab.id === id)
	if (current) return current
	const active = browser.profiles.find((p) => p.id === browser.activeProfileId)
	if (!active || active.private) return
	for (const profile of browser.profiles) {
		if (profile.private || profile.id === active.id) continue
		const tab = profile.tabs.find((tab) => tab.id === id)
		if (tab) return tab
	}
}

const TabCard = (h: H, tab: Tab, index: number, selected: boolean, failed: ReadonlyArray<string>) => {
	const title = titleOf(tab)
	const url = tab.snapshot
	const preview = url !== null && !failed.includes(url)
	return h.button
		.key(tab.id)
		.ref(Card.at(tab.id))
		.class("tab-switcher-card")
		.attrs({
			role: "option",
			type: "button",
			tabindex: "-1",
			id: `switch-tab-${index}`,
			"aria-selected": String(selected),
			"aria-label": title,
			title: [title, displayAddress(tab.url)].filter(Boolean).join(" — "),
		})
		.on("click", TabSwitcherMessage.ClickedTab({ id: tab.id }))
		.children(
			h.span
				.class("tab-switcher-preview")
				.style({ "--tab-color": tab.tint ?? tab.color ?? "var(--accent)" })
				.children(
					preview
						? h.img
								.attrs({ src: url, alt: "", draggable: "false", decoding: "async" })
								.on("error", TabSwitcherMessage.FailedPreview({ url }))
						: h.span.class("tab-switcher-fallback").children(Favicon(h, tab)),
				),
			h.span
				.class("tab-switcher-label")
				.children(Favicon(h, tab), h.span.class("tab-switcher-title").children(title)),
		)
}

export const TabSwitcher = TabSwitcherDef.make({
	init: () => closed,
	update: {
		ChangedBrowserState: ($, { state }) => {
			const { shown, leaving } = $.model
			if (hasOverlay(state, "TabSwitcher")) {
				const opening = shown === null || leaving
				const next = $.evolve({ shown: state, leaving: false, failed: opening ? [] : $.model.failed })
				const focused = opening ? next.run(HtmlCommand.focus(List, silent)) : next
				const id = state.overlay.tabs[state.overlay.selected]
				if (
					!id ||
					(!opening &&
						hasOverlay(shown, "TabSwitcher") &&
						shown.overlay.tabs[shown.overlay.selected] === id)
				)
					return focused
				return focused.run(
					HtmlCommand.scrollIntoView(Card.at(id), silent, { inline: "nearest", block: "nearest" }),
				)
			}
			if (!shown) return $.model
			if (state.overlay !== null) return $.evolve(closed)
			return leaving
				? $.model
				: $.evolve({ leaving: true }).run(
						waitForExit(TAB_SWITCHER_EXIT_MS, TabSwitcherMessage.CompletedWaitForExit()),
					)
		},
		PressedOutside: ($) => ($.model.leaving ? $.model : $.run(closeOverlay)),
		ClickedTab: ($, { id }) =>
			$.model.leaving ? $.model : $.run(send(ShellCommand.cases.CommitTabSwitcher.make({ id }))),
		FailedPreview: ($, { url }) =>
			$.model.shown === null ? $.model : $.evolve({ failed: [...$.model.failed, url] }),
		CompletedWaitForExit: ($) => ($.model.leaving ? $.evolve(closed).run(finishExit) : $.model),
	},
	subscriptions: () => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => TabSwitcherMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const browser = model.shown
		if (!hasOverlay(browser, "TabSwitcher")) return h.div
		const { tabs, selected } = browser.overlay
		const { theme, backdrop } = shownTheme(browser)
		return h.div
			.class("tab-switcher-layer", model.leaving ? "leaving" : "open")
			.style(themeStyle(backdrop, theme.origin))
			.attr("inert", model.leaving ? "" : undefined)
			.children(
				h.div.class("tab-switcher-backdrop").on("pointerdown", TabSwitcherMessage.PressedOutside()),
				h.div
					.ref(List)
					.class("tab-switcher")
					.attrs({
						role: "listbox",
						"aria-label": "Recent Tabs",
						"aria-orientation": "horizontal",
						tabindex: "-1",
						"aria-activedescendant": `switch-tab-${selected}`,
					})
					.children(
						tabs.map((id, i) => {
							const tab = tabFor(browser, id)
							return tab && TabCard(h, tab, i, i === selected, model.failed)
						}),
					),
			)
	},
}).pipe(Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)))
