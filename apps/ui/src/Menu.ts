/**
 * The browser's own menus (a tab's and a folder's, from the sidebar, and the site controls' "…"), drawn in
 * Bark's look instead of as the system's menus: a card in the site controls' colours, at the point it
 * was opened from and kept inside the window, with its submenus beside it. It is drawn in the overlay's
 * view while `BrowserState.menu` is set, over the site controls when it was opened from them.
 *
 * The shell keeps what each row does (`apps/shell/src/bark-menus.ts`); a row chosen is sent back by its id
 * (`ChooseMenuItem`), and Escape, a press outside or the window losing focus dismiss it (`DismissMenu`).
 * The arrow keys, Home, End, Enter and Space work as in a system menu (`menu-nav.ts`).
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
	MENU_ROW_HEIGHT,
	type MenuColumn,
	type MenuCursor,
	NO_CURSOR,
	pressKey,
} from "./menu-nav.ts"
import { finishExit, MENU_EXIT_MS, silent, waitForExit, WaitForExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })

const MenuMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	BlurredWindow: {},
	PressedKey: { key: Schema.String },
	HoveredRow: { level: Schema.Int, index: Schema.Int, at: Point },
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
	/** Scrolling by keyboard moves rows under a still pointer. Ignore those mouse enters. */
	pointer: Schema.NullOr(Point),
})
type MenuModel = typeof MenuModel.Type

const MenuDef = Html.component({ name: "Menu", model: MenuModel, message: MenuMessage })

type H = Component.Helper<typeof MenuDef>

const menuOf = (browser: BrowserState | null): OpenMenu | null => browser?.menu ?? null

const cursorOf = (model: MenuModel): MenuCursor => ({ trail: model.trail, highlighted: model.highlighted })

const choose = (menu: OpenMenu, item: number) =>
	send(ShellCommand.cases.ChooseMenuItem.make({ menu: menu.id, item }))

const dismiss = (menu: OpenMenu) => send(ShellCommand.cases.DismissMenu.make({ menu: menu.id }))

const MenuButton = Html.ref("Menu.row", "button")
const buttonAt = (level: number, index: number) => MenuButton.at(`${level}-${index}`)

const Row = (h: H, row: MenuEntry, level: number, index: number, cursor: MenuCursor) => {
	const highlighted = isHighlighted(cursor, level, index)
	const item = (label: string, enabled: boolean, checked: boolean | null, submenu: boolean) => {
		const button = h.button
			.ref(buttonAt(level, index))
			.class(
				"bark-menu-row",
				highlighted && "highlighted",
				!submenu && label === "Delete Profile…" && "danger",
			)
			.attrs({ role: checked === null ? "menuitem" : "menuitemradio", tabindex: "-1" })
		const marked = checked === null ? button : button.attr("aria-checked", String(checked))
		const opening = submenu
			? marked.attrs({
					"aria-haspopup": "menu",
					"aria-expanded": String(cursor.trail[level] === index),
				})
			: marked
		return opening
			.disabled(!enabled)
			.on("mouseenter", ({ x, y }) => MenuMessage.HoveredRow({ level, index, at: { x, y } }))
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

/** The pivot follows the click if the menu flips left or slides up to fit.
 * A submenu pivots at the near edge, beside the centre of its parent row. */
const Column = (
	h: H,
	menu: OpenMenu,
	column: MenuColumn,
	parent: MenuColumn | undefined,
	cursor: MenuCursor,
) => {
	const row = cursor.trail[column.level - 1]
	const originX =
		parent === undefined ? `${menu.x - column.left}px` : column.left > parent.left ? "0%" : "100%"
	const originY =
		parent === undefined || row === undefined
			? menu.y - column.top
			: parent.top +
				columnHeight(parent.rows.slice(0, row)) +
				(MENU_ROW_HEIGHT - columnHeight([])) / 2 -
				column.top
	return h.div
		.key(`${menu.id}:${cursor.trail.slice(0, column.level).join("-")}`)
		.class("bark-menu", column.level > 0 && "submenu")
		.attrs({ role: "menu", "aria-label": menu.label })
		.style({
			"--menu-own-anchor": `--menu-row-${column.level}`,
			"--menu-parent-anchor": parent === undefined ? "auto" : `--menu-row-${parent.level}`,
			"--menu-left": `${column.left}px`,
			"--menu-top": `${column.top}px`,
			"--menu-height": `${columnHeight(column.rows)}px`,
			transformOrigin: `clamp(0px, ${originX}, 100%) clamp(0px, ${originY}px, 100%)`,
		})
		.children(column.rows.map((row, index) => Row(h, row, column.level, index, cursor)))
}

/** The model's fields for `cursor`. */
const fieldsOf = (cursor: MenuCursor) => ({ trail: cursor.trail, highlighted: cursor.highlighted })

const MenuNoDeps = MenuDef.make({
	init: () => ({ browser: null, leaving: null, trail: [], highlighted: null, pointer: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const was = menuOf($.model.browser)
			const now = menuOf(state)
			if (now !== null)
				return now.id === was?.id
					? $.evolve({ browser: state, leaving: null })
					: $.evolve({ browser: state, leaving: null, pointer: null, ...NO_CURSOR })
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
							: moved.run(
									HtmlCommand.scrollIntoView(
										buttonAt(cursor.trail.length, cursor.highlighted),
										silent,
										{ block: "nearest" },
									),
								)
					},
					Choose: ({ id }) => $.run(choose(menu, id)),
					Dismiss: () => $.run(dismiss(menu)),
				}),
			)
		},
		HoveredRow: ($, { level, index, at }) => {
			const menu = menuOf($.model.browser)
			return menu === null || ($.model.pointer?.x === at.x && $.model.pointer.y === at.y)
				? $.model
				: $.evolve({ ...fieldsOf(hover(menu.items, cursorOf($.model), level, index)), pointer: at })
		},
		// Leaving a row of the deepest column takes its highlight; a submenu stays open for the pointer to reach.
		LeftRow: ($, { level, index }) =>
			$.model.leaving === null && level === $.model.trail.length && $.model.highlighted === index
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
			const done = $.evolve({ leaving: null, pointer: null, ...NO_CURSOR })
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
				({ key }) => (isMenuKey(key) ? MenuMessage.PressedKey({ key }) : undefined),
				{ preventDefault: true, capture: true },
			),
		menuOf(model.browser) !== null && HtmlSubscription.onWindow("blur", MenuMessage.BlurredWindow()),
	],
	view: (h, model) => {
		const leaving = menuOf(model.browser) === null
		const browser = leaving ? model.leaving : model.browser
		const menu = menuOf(browser)
		if (browser === null || menu === null) return h.div.class("bark-menu-layer")
		const cursor = cursorOf(model)
		return h.div
			.class("bark-menu-layer", leaving && "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(
				h.div
					.class("bark-menu-backdrop")
					.on("pointerdown", MenuMessage.PressedOutside())
					.on("contextmenu", MenuMessage.PressedOutside(), { preventDefault: true }),
				columnsOf(menu, cursor.trail).map((column, index, columns) =>
					Column(h, menu, column, columns[index - 1], cursor),
				),
			)
	},
})

export const Menu = MenuNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
