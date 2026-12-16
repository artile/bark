/**
 * The browser's own menus (a tab's and a folder's, from the sidebar, and the site controls' "…"), drawn in
 * Bark's look instead of as the system's menus: a card in the site controls' colours, at the point it
 * was opened from and kept inside the window, with its submenus beside it. It is drawn in the overlay's
 * view while `BrowserState.menu` is set, over the site controls when it was opened from them.
 *
 * The shell keeps what each row does (`apps/shell/src/bark-menus.ts`); a row chosen is sent back by its id
 * (`ChooseMenuItem`), and Escape, a press outside or the window losing focus dismiss it (`DismissMenu`).
 * The arrow keys, Home, End, Enter and Space work as in a system menu, and a typed character jumps to
 * the next row that starts with it (`menu-nav.ts`).
 *
 * It leaves as the plus menu does: it keeps drawing what it last showed, with `leaving` on its layer,
 * until its exit is over, then tells the shell (`FinishedOverlayExit`) when it was the overlay.
 */
import { BrowserState, hasOverlay, type MenuEntry, type OpenMenu, ShellCommand } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Layer, Match, Schema, Stream } from "effect"
import { Icon } from "./Icon.ts"
import {
	columnHeight,
	columnOf,
	columnsOf,
	hover,
	isHighlighted,
	isMenuKey,
	isTyped,
	type MenuColumn,
	type MenuCursor,
	NO_CURSOR,
	pressKey,
	typeAhead,
} from "./menu-nav.ts"
import { finishExit, MENU_EXIT_MS, silent, waitForExit, WaitForExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"

const MenuMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	BlurredWindow: {},
	PressedKey: { key: Schema.String },
	TypedCharacter: { typed: Schema.String },
	HoveredRow: { level: Schema.Int, index: Schema.Int },
	LeftRow: { level: Schema.Int, index: Schema.Int },
	ClickedRow: { level: Schema.Int, index: Schema.Int },
	CompletedWaitForExit: {},
})

const MenuModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the menu showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** The submenus open, a row's place at each level (`MenuCursor`). */
	trail: Schema.Array(Schema.Int),
	/** The highlighted row of the deepest open column. */
	highlighted: Schema.NullOr(Schema.Int),
})
type MenuModel = typeof MenuModel.Type

const MenuDef = Html.component({ name: "Menu", model: MenuModel, message: MenuMessage })

type H = Component.Helper<typeof MenuDef>

/** A row, by its column's level and its place in it. */
const MenuRow = Html.ref("Menu.row", "button")
const rowKey = (level: number, index: number) => `${level}:${index}`

/** Brings a row the keys moved to into view, in a menu taller than the window. */
const reveal = (level: number, index: number) =>
	HtmlCommand.scrollIntoView(MenuRow.at(rowKey(level, index)), silent, { block: "nearest" })

const menuOf = (browser: BrowserState | null): OpenMenu | null => browser?.menu ?? null

const cursorOf = (model: MenuModel): MenuCursor => ({ trail: model.trail, highlighted: model.highlighted })

const choose = (menu: OpenMenu, item: number) =>
	send(ShellCommand.cases.ChooseMenuItem.make({ menu: menu.id, item }))

const dismiss = (menu: OpenMenu) => send(ShellCommand.cases.DismissMenu.make({ menu: menu.id }))

const Row = (h: H, row: MenuEntry, level: number, index: number, cursor: MenuCursor | null) => {
	const highlighted = cursor !== null && isHighlighted(cursor, level, index)
	const item = (label: string, enabled: boolean, checked: boolean | null, submenu: boolean) => {
		const button = h.button
			.ref(MenuRow.at(rowKey(level, index)))
			.class("bark-menu-row", highlighted && "highlighted")
			.attrs({ role: checked === null ? "menuitem" : "menuitemradio", tabindex: "-1" })
		const marked = checked === null ? button : button.attr("aria-checked", String(checked))
		const opening = submenu
			? marked.attrs({
					"aria-haspopup": "menu",
					"aria-expanded": String(cursor?.trail[level] === index),
				})
			: marked
		return opening
			.disabled(!enabled)
			.on("mouseenter", MenuMessage.HoveredRow({ level, index }))
			.on("mouseleave", MenuMessage.LeftRow({ level, index }))
			.on("click", MenuMessage.ClickedRow({ level, index }))
			.children(
				h.span.class("bark-menu-check").children(checked === true && Icon(h, "check")),
				h.span.class("bark-menu-label").children(label),
				submenu && Icon(h, "chevron-right"),
			)
	}
	return Match.value(row).pipe(
		Match.tagsExhaustive({
			Action: ({ label, enabled, checked }) => item(label, enabled, checked, false),
			Submenu: ({ label, enabled }) => item(label, enabled, null, true),
			Header: ({ label }) =>
				h.div.class("bark-menu-header").attr("role", "presentation").children(label),
			Separator: () => h.hr.class("bark-menu-rule").attr("role", "separator"),
		}),
	)
}

const Column = (h: H, menu: OpenMenu, column: MenuColumn, cursor: MenuCursor | null) =>
	h.div
		.key(`${column.level}`)
		.class("bark-menu", column.level > 0 && "submenu")
		.attrs({
			role: "menu",
			"data-height": String(columnHeight(column.rows)),
			"data-left": String(column.left),
			"data-top": String(column.top),
			"aria-label": menu.label,
		})
		.children(column.rows.map((row, index) => Row(h, row, column.level, index, cursor)))

/** The model's fields for `cursor`. */
const fieldsOf = (cursor: MenuCursor) => ({ trail: cursor.trail, highlighted: cursor.highlighted })

const MenuNoDeps = MenuDef.make({
	init: () => ({ browser: null, leaving: null, trail: [], highlighted: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const was = menuOf($.model.browser)
			const now = menuOf(state)
			if (now !== null)
				return now.id === was?.id
					? $.evolve({ browser: state, leaving: null })
					: $.evolve({ browser: state, leaving: null, ...NO_CURSOR })
			return was === null
				? $.evolve({ browser: state })
				: $.evolve({ browser: state, leaving: $.model.browser }).run(
						waitForExit(MENU_EXIT_MS, MenuMessage.CompletedWaitForExit()),
					)
		},
		PressedOutside: ($) => {
			const menu = menuOf($.model.browser)
			return menu === null ? $.model : $.run(dismiss(menu))
		},
		BlurredWindow: ($) => {
			const menu = menuOf($.model.browser)
			return menu === null ? $.model : $.run(dismiss(menu))
		},
		PressedKey: ($, { key }) => {
			const menu = menuOf($.model.browser)
			if (menu === null || !isMenuKey(key)) return $.model
			const outcome = pressKey(menu.items, cursorOf($.model), key)
			return Match.value(outcome).pipe(
				Match.tagsExhaustive({
					Move: ({ cursor }) => {
						const moved = $.evolve(fieldsOf(cursor))
						return cursor.highlighted === null
							? moved
							: moved.run(reveal(cursor.trail.length, cursor.highlighted))
					},
					Choose: ({ id }) => $.run(choose(menu, id)),
					Dismiss: () => $.run(dismiss(menu)),
				}),
			)
		},
		TypedCharacter: ($, { typed }) => {
			const menu = menuOf($.model.browser)
			if (menu === null) return $.model
			const cursor = typeAhead(menu.items, cursorOf($.model), typed)
			const moved = $.evolve(fieldsOf(cursor))
			return cursor.highlighted === null
				? moved
				: moved.run(reveal(cursor.trail.length, cursor.highlighted))
		},
		HoveredRow: ($, { level, index }) => {
			const menu = menuOf($.model.browser)
			return menu === null
				? $.model
				: $.evolve(fieldsOf(hover(menu.items, cursorOf($.model), level, index)))
		},
		// Leaving a row of the deepest column takes its highlight; a submenu stays open for the pointer to reach.
		LeftRow: ($, { level, index }) =>
			level === $.model.trail.length && index === $.model.highlighted
				? $.evolve({ highlighted: null })
				: $.model,
		ClickedRow: ($, { level, index }) => {
			const menu = menuOf($.model.browser)
			if (menu === null) return $.model
			const cursor = hover(menu.items, cursorOf($.model), level, index)
			const row =
				cursor.highlighted === null
					? undefined
					: columnOf(menu.items, cursor.trail)[cursor.highlighted]
			return row?._tag === "Action" && row.enabled
				? $.run(choose(menu, row.id))
				: $.evolve(fieldsOf(cursor))
		},
		CompletedWaitForExit: ($) => {
			if ($.model.leaving === null) return $.model
			// Only a menu that was the overlay ends its exit; one over the site controls leaves them to it.
			const wasOverlay = hasOverlay($.model.leaving, "Menu")
			const done = $.evolve({ leaving: null, ...NO_CURSOR })
			return wasOverlay ? done.run(finishExit) : done
		},
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => MenuMessage.ChangedBrowserState({ state })),
			),
		),
		menuOf(model.browser) !== null &&
			HtmlSubscription.onDocument(
				"keydown",
				(pressed) =>
					isMenuKey(pressed.key)
						? MenuMessage.PressedKey({ key: pressed.key })
						: isTyped(pressed)
							? MenuMessage.TypedCharacter({ typed: pressed.key })
							: undefined,
				{ preventDefault: true, capture: true },
			),
		menuOf(model.browser) !== null && HtmlSubscription.onWindow("blur", MenuMessage.BlurredWindow()),
	],
	view: (h, model) => {
		const leaving = menuOf(model.browser) === null
		const browser = leaving ? model.leaving : model.browser
		const menu = menuOf(browser)
		if (browser === null || menu === null) return h.div.class("bark-menu-layer")
		const cursor = leaving ? null : cursorOf(model)
		return h.div.class("bark-menu-layer", leaving && "leaving").children(
			h.div
				.class("bark-menu-backdrop")
				.on("pointerdown", MenuMessage.PressedOutside())
				.on("contextmenu", MenuMessage.PressedOutside(), { preventDefault: true }),
			columnsOf(menu, leaving ? [] : model.trail).map((column) => Column(h, menu, column, cursor)),
		)
	},
})

export const Menu = MenuNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
