/**
 * The keyboard shortcuts sheet (⌘/, or Help ▸ Keyboard Shortcuts): every shortcut, by what it acts on
 * (`shortcut-list.ts`), with a field to search them by name. Escape, ⌘/ again or a press outside closes it.
 *
 * It is drawn in the overlay's view while `BrowserState.overlay` is `Shortcuts`, as a panel like the
 * command palette's (it borrows its look from `.palette-layer`), and fades away as the palette does.
 */
import { BrowserState, hasOverlay } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Layer, Schema, Stream } from "effect"
import { Icon } from "./Icon.ts"
import { displayKeys, isMac } from "./keys.ts"
import { SendShellCommand } from "./SendShellCommand.ts"
import { SheetClose } from "./SheetControls.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { type ShortcutRow, type ShortcutSection, shortcutMatches } from "./shortcut-list.ts"
import { shownTheme, themeStyle } from "./theme.ts"
import {
	closeOverlay,
	finishExit,
	PALETTE_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"

const ShortcutsMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	UpdatedQuery: { value: Schema.String },
	PressedEscape: {},
	ClickedClose: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const ShortcutsModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the sheet showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	query: Schema.String,
})
type ShortcutsModel = typeof ShortcutsModel.Type

const ShortcutsDef = Html.component({ name: "Shortcuts", model: ShortcutsModel, message: ShortcutsMessage })

type H = Component.Helper<typeof ShortcutsDef>

const QueryInput = Html.ref("Shortcuts.query", "input")

const isOpen = (browser: BrowserState | null) => hasOverlay(browser, "Shortcuts")

/** The state it draws: the browser's while it is open, and the one it closed on while it fades. */
const shownOf = (model: ShortcutsModel) => (isOpen(model.browser) ? model.browser : model.leaving)

const Row = (h: H, row: ShortcutRow, mac: boolean) =>
	h.li.class("palette-row", "shortcuts-row").children(
		h.span.class("palette-title").children(row.title),
		h.span
			.class("palette-keys")
			.attr("aria-label", displayKeys(row.keys, mac).join(mac ? "" : "+"))
			.children(displayKeys(row.keys, mac).map((key) => h.kbd.children(key))),
	)

const Section = (h: H, section: ShortcutSection, mac: boolean) =>
	h.section
		.class("shortcuts-section")
		.attr("aria-label", section.title)
		.children(
			h.h2.class("palette-heading").children(section.title),
			h.ul.class("shortcuts-rows").children(section.rows.map((row) => Row(h, row, mac))),
		)

const ShortcutsNoDeps = ShortcutsDef.make({
	init: () => ({ browser: null, leaving: null, query: "" }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const wasOpen = isOpen($.model.browser)
			if (isOpen(state))
				// Opened, or again mid-fade: it starts over on every shortcut, with the field ready to type in.
				return wasOpen
					? $.evolve({ browser: state })
					: $.evolve({ browser: state, leaving: null, query: "" }).run(
							HtmlCommand.focus(QueryInput, silent),
						)
			return wasOpen
				? $.evolve({ browser: state, leaving: $.model.browser }).run(
						waitForExit(PALETTE_EXIT_MS, ShortcutsMessage.CompletedWaitForExit()),
					)
				: $.evolve({ browser: state })
		},
		UpdatedQuery: ($, { value }) => $.evolve({ query: value }),
		PressedEscape: ($) => $.run(closeOverlay),
		ClickedClose: ($) => $.run(closeOverlay),
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(closeOverlay)
			// A press while it fades is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		isOpen(model.browser) &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? ShortcutsMessage.PressedEscape() : undefined,
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => ShortcutsMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model.browser)
		if (browser === null) return h.div.class("palette-layer", "shortcuts-layer")
		const sections = shortcutMatches(model.query, browser.shortcuts)
		return h.div
			.class("palette-layer", "shortcuts-layer", open ? "open" : "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(
				h.div.class("palette-backdrop").on("pointerdown", ShortcutsMessage.PressedOutside()),
				h.div
					.class("palette", "shortcuts")
					.attrs({ role: "dialog", "aria-label": "Keyboard Shortcuts" })
					.attr("inert", open ? undefined : "")
					.children(
						h.div.class("palette-field").children(
							Icon(h, "search"),
							h.input
								.ref(QueryInput)
								.attrs({
									type: "text",
									"aria-label": "Search shortcuts",
									placeholder: "Search keyboard shortcuts…",
									spellcheck: "false",
									autocomplete: "off",
								})
								.value(model.query)
								.on("input", ({ value }) => ShortcutsMessage.UpdatedQuery({ value })),
							SheetClose(h, ShortcutsMessage.ClickedClose()),
						),
						sections.length === 0
							? h.div
									.class("archive-empty")
									.children("No matching shortcuts. Try a different action name.")
							: h.div
									.class("palette-results", "shortcuts-results")
									.children(sections.map((section) => Section(h, section, isMac(browser)))),
					),
			)
	},
})

export const Shortcuts = ShortcutsNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
