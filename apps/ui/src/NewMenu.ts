/**
 * The bottom bar's plus menu, after Arc's: a dark card above the plus, which turns into a cross while it
 * is open, with what can be made new (a profile, a folder, a Pull Requests live folder, a tab) and the theme. It is drawn in the overlay's view
 * while `BrowserState.overlay` is `NewMenu`; a row runs its action, and the shell closes the menu as it
 * does (`apps/shell/src/browser.ts`). A press outside it, the plus again or Escape closes it. The arrow
 * keys move through its rows and Enter runs the highlighted one.
 *
 * It leaves as the site controls do: it keeps drawing what it last showed, with `leaving` on its layer,
 * until its exit is over, then tells the shell (`FinishedOverlayExit`).
 */
import {
	type ActionId,
	actionAvailable,
	actionOf,
	actionTitle,
	BrowserState,
	hasOverlay,
	Rect,
} from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Layer, Schema, Stream } from "effect"
import { type Glyph, Icon } from "./Icon.ts"
import { ariaShortcuts, primaryKeys } from "./keys.ts"
import {
	closeOverlay,
	finishExit,
	NEW_MENU_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"
import { runAction, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme, themeStyle } from "./theme.ts"

/** The menu's rows in groups, a rule between each; New Tab is last, nearest the plus. */
const GROUPS: ReadonlyArray<ReadonlyArray<{ readonly id: ActionId; readonly glyph: Glyph }>> = [
	[
		{ id: "NewProfile", glyph: "space" },
		{ id: "NewPrivateProfile", glyph: "private" },
		{ id: "NewFolder", glyph: "folder" },
		{ id: "NewPullRequestsFolder", glyph: "pull-request" },
	],
	[
		{ id: "EditTheme", glyph: "brush" },
		{ id: "ImportFromArc", glyph: "import" },
		{ id: "ImportBookmarks", glyph: "import" },
	],
	[{ id: "NewTab", glyph: "new-tab" }],
]
const ROWS = GROUPS.flat()

const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

const NewMenuMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	PressedArrow: { by: Schema.Literals([-1, 1]) },
	PressedEnter: {},
	HoveredRow: { index: Schema.Int, at: Point },
	LeftRow: { index: Schema.Int },
	ClickedRow: { id: Schema.String },
	CompletedWaitForExit: {},
})

const NewMenuModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the menu showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** The row under the pointer or chosen with the arrow keys, by its place in `ROWS`. */
	highlighted: Schema.NullOr(Schema.Int),
	/** Scrolling by keyboard moves rows under a still pointer. Ignore those mouse enters. */
	pointer: Schema.NullOr(Point),
})
type NewMenuModel = typeof NewMenuModel.Type

const NewMenuDef = Html.component({ name: "NewMenu", model: NewMenuModel, message: NewMenuMessage })

type H = Component.Helper<typeof NewMenuDef>

/** The plus the menu stands over, while it is open, which is all that says it is. */
const anchorOf = (browser: BrowserState | null): Rect | null =>
	hasOverlay(browser, "NewMenu") ? browser.overlay.anchor : null

/** The rows that can run now, by their place in `ROWS`. */
const enabledIndexes = (browser: BrowserState) =>
	ROWS.flatMap((row, index) => (actionAvailable(row.id, browser) ? [index] : []))

/** The next enabled row from the highlighted one, round the menu; from none, the first or the last. */
const step = (model: NewMenuModel, by: 1 | -1) => {
	if (model.browser === null) return model.highlighted
	const enabled = enabledIndexes(model.browser)
	if (enabled.length === 0) return null
	const at = model.highlighted === null ? -1 : enabled.indexOf(model.highlighted)
	const next = at === -1 ? (by === 1 ? 0 : enabled.length - 1) : (at + by + enabled.length) % enabled.length
	return enabled[next] ?? null
}

const MenuButton = Html.ref("NewMenu.row", "button")

const Row = (h: H, browser: BrowserState, index: number, highlighted: number | null) => {
	const row = ROWS[index]
	if (row === undefined) return null
	const action = actionOf(row.id)
	const enabled = actionAvailable(row.id, browser)
	const keys = primaryKeys(browser, row.id)
	return h.button
		.ref(MenuButton.at(String(index)))
		.class("new-menu-row", highlighted === index && "highlighted")
		.attrs({ role: "menuitem", tabindex: "-1", "aria-keyshortcuts": ariaShortcuts(browser, row.id) })
		.disabled(!enabled)
		.on("click", NewMenuMessage.ClickedRow({ id: row.id }))
		.on("mouseenter", ({ x, y }) => NewMenuMessage.HoveredRow({ index, at: { x, y } }))
		.on("mouseleave", NewMenuMessage.LeftRow({ index }))
		.children(
			Icon(h, row.glyph),
			h.span.class("new-menu-title").children(actionTitle(action, browser)),
			keys.length > 0 && h.kbd.class("new-menu-shortcut").children(...keys.map((key) => h.span(key))),
		)
}

const Menu = (h: H, browser: BrowserState, highlighted: number | null) => {
	let offset = 0
	return h.div
		.class("new-menu")
		.attrs({ role: "menu", "aria-label": "New" })
		.children(
			h.div.class("new-menu-scroll").children(
				GROUPS.flatMap((group, groupIndex) => {
					const start = offset
					offset += group.length
					return [
						groupIndex > 0 && h.hr.class("new-menu-rule").attr("role", "separator"),
						...group.map((_, at) => Row(h, browser, start + at, highlighted)),
					]
				}),
			),
		)
}

const isActionId = Schema.is(Schema.Literals(ROWS.map((row) => row.id)))

const NewMenuNoDeps = NewMenuDef.make({
	init: () => ({ browser: null, leaving: null, highlighted: null, pointer: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const wasOpen = anchorOf($.model.browser) !== null
			const isOpen = anchorOf(state) !== null
			if (isOpen)
				return $.evolve({
					browser: state,
					leaving: null,
					highlighted: wasOpen ? $.model.highlighted : null,
					pointer: wasOpen ? $.model.pointer : null,
				})
			return wasOpen
				? $.evolve({ browser: state, leaving: $.model.browser }).run(
						waitForExit(NEW_MENU_EXIT_MS, NewMenuMessage.CompletedWaitForExit()),
					)
				: $.evolve({ browser: state })
		},
		PressedOutside: ($) => {
			if (anchorOf($.model.browser) !== null) return $.run(closeOverlay)
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => $.run(closeOverlay),
		PressedArrow: ($, { by }) => {
			const highlighted = step($.model, by)
			const moved = $.evolve({ highlighted })
			return highlighted === null
				? moved
				: moved.run(
						HtmlCommand.scrollIntoView(MenuButton.at(String(highlighted)), silent, {
							block: "nearest",
						}),
					)
		},
		PressedEnter: ($) => {
			const row = $.model.highlighted === null ? undefined : ROWS[$.model.highlighted]
			if (row === undefined || $.model.browser === null || !actionAvailable(row.id, $.model.browser))
				return $.model
			return $.run(runAction(row.id))
		},
		HoveredRow: ($, { index, at }) =>
			$.model.pointer?.x === at.x && $.model.pointer.y === at.y
				? $.model
				: $.evolve({ highlighted: index, pointer: at }),
		LeftRow: ($, { index }) =>
			$.model.leaving === null && $.model.highlighted === index
				? $.evolve({ highlighted: null })
				: $.model,
		ClickedRow: ($, { id }) =>
			anchorOf($.model.browser) !== null && isActionId(id) ? $.run(runAction(id)) : $.model,
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => NewMenuMessage.ChangedBrowserState({ state })),
			),
		),
		anchorOf(model.browser) !== null &&
			HtmlSubscription.onDocument(
				"keydown",
				({ key }) =>
					key === "Escape"
						? NewMenuMessage.PressedEscape()
						: key === "ArrowUp"
							? NewMenuMessage.PressedArrow({ by: -1 })
							: key === "ArrowDown"
								? NewMenuMessage.PressedArrow({ by: 1 })
								: key === "Enter"
									? NewMenuMessage.PressedEnter()
									: undefined,
				{ preventDefault: true },
			),
	],
	view: (h, model) => {
		const leaving = anchorOf(model.browser) === null
		const browser = leaving ? model.leaving : model.browser
		const anchor = anchorOf(browser)
		if (browser === null || anchor === null) return h.div.class("new-menu-layer")
		return h.div
			.class("new-menu-layer", leaving && "leaving")
			.style({
				...themeStyle(shownTheme(browser).backdrop),
				"--anchor-x": `${anchor.x + anchor.width / 2}px`,
				"--anchor-top": `${anchor.y}px`,
			})
			.children(
				h.div.class("site-backdrop").on("pointerdown", NewMenuMessage.PressedOutside()),
				Menu(h, browser, model.highlighted),
			)
	},
})

export const NewMenu = NewMenuNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
