import type { BrowserState } from "@bark/protocol"
import { tabSwitcherStyle } from "./TabSwitcher.ts"
import { sheetStyle } from "./Sheets.ts"
import { pageStyle } from "./SettingsPages.ts"
import { popoverStyle } from "./Popovers.ts"
import { commandBarStyle } from "./CommandBar.ts"
import { cardStyle } from "./Cards.ts"
import { settingsStyle } from "./Settings.ts"
import { splitDragStyle } from "./SplitDrag.ts"
import { welcomeStyle } from "./Welcome.ts"
import { importStyle } from "./Imports.ts"
import { peekLittleStyle } from "./PeekLittle.ts"
import type { Node } from "./Host.ts"
import { INHERITED, nativeStyle, type ShellStyle } from "./Styles.ts"

type Size = { width: number; height: number }
export interface Surface {
	size: () => Size
	control: (action: string, data: string) => void
}

const row: ShellStyle = { layout: "row", gap: 6 }
const button: ShellStyle = {
	...row,
	height: 30,
	radius: 7,
	inset: [0, 7, 0, 7],
	hover: "key",
	press: "line",
}
// A sheet in the palette colour (`--palette` under `--palette-shadow`): the palette and what borrows it.
const card: ShellStyle = { background: "palette", radius: 14, shadow: "palette", padding: 10, gap: 6 }
// A small heading over a group of rows.
const eyebrow: ShellStyle = { foreground: "muted", size: 11, weight: 600 }
// These recipes are shared by every row. Compile once, including across resizes.
const buttonAttrs = nativeStyle(button, false)
const recipes = new Map<string, ReturnType<typeof nativeStyle>>()
function group(names: string, style: ShellStyle) {
	const attrs = nativeStyle(style, false)
	for (const name of names.split(" ")) recipes.set(name, attrs)
}
group("spacer", { expand: true })
const PALETTE_FIELD = 52
// The command palette, from the `.palette-*` rules. The Archive and the shortcuts sheet borrow its
// field, rows and headings, as they do on the web.
group("palette-field", {
	...row,
	gap: 12,
	height: PALETTE_FIELD,
	inset: [0, 16, 0, 16],
})
group("palette-input new-menu-title", { expand: true })
group("palette-site-pill", {
	layout: "row",
	height: 24,
	radius: 12,
	corners: "round",
	justify: "center",
	size: 13,
	weight: 600,
	inset: [0, 10, 0, 10],
})
// `padding: 2px 8px 8px` under a 1px rule, which is drawn inside the native box.
group("palette-results", { inset: [3, 8, 8, 8] })
group("palette-heading", { ...eyebrow, tracking: 0.22, inset: [10, 10, 4, 10] })
group("palette-row", { ...row, gap: 12, height: 40, inset: [0, 10, 0, 10], radius: 9, size: 14 })
group("palette-detail", { expand: true, foreground: "muted", size: 13, weight: 400 })
// One line of inline content: its words, then the glyph a mod's view row ends with.
group("palette-hint", { layout: "row", gap: 0, foreground: "muted", size: 12 })
group("palette-keys", { ...row, gap: 3 })
// The plus menu, from the `.new-menu-*` rules: always dark, whatever the theme's scheme.
const NEW_MENU_ROW = 32
group("new-menu-row", {
	...row,
	gap: 8,
	height: NEW_MENU_ROW,
	inset: [0, 7, 0, 7],
	radius: 7,
	weight: 500,
	tracking: -0.13,
})
group("new-menu-shortcut", { ...row, gap: 3, weight: 500 })
group("mod-titlebar", row)

const clamp = (value: number, limit: number) => Math.max(0, Math.min(value, limit))
export function panelStyle(n: Node, a: Record<string, string>, size: Size, state: BrowserState | null) {
	if (welcomeStyle(n, a, size.width, size.height, state)) return
	if (importStyle(n, a, size.width, size.height, state)) return
	// What the main window's rules handed down is not the part's own. It is set aside, so that what a
	// recipe sets is its own whatever the value: the same ink as the one handed down is still a choice.
	const handed = new Map<string, string | undefined>()
	for (const k of n.style?.inherited ?? []) {
		handed.set(k, a[k])
		delete a[k]
	}
	partStyle(n, a, size, state)
	settingsStyle(n, a, size, state)
	sheetStyle(n, a, size)
	tabSwitcherStyle(n, a, size)
	popoverStyle(n, a, size, state)
	cardStyle(n, a, size, state)
	peekLittleStyle(n, a, size, state)
	pageStyle(n, a, size)
	// CSS hands colour and font down the tree. A part keeps what a recipe of its own set and
	// takes the rest from its parent as drawn, so a row's recipe reaches the labels inside it.
	const from = n.parent?.item?.attrs
	for (const k of INHERITED) {
		if (a[k] !== undefined) continue
		const value = from?.[k] ?? handed.get(k)
		if (value !== undefined) a[k] = value
	}
}

function partStyle(
	n: Node,
	a: Record<string, string>,
	{ width: w, height: h }: Size,
	state: BrowserState | null,
) {
	const classes = n.style?.classes ?? []
	const has = (name: string) => classes.includes(name)
	const get = (name: string) => n.attrs.get(name)
	const style = (s: ShellStyle) => Object.assign(a, nativeStyle(s, false))
	const at = (x: number, y: number) => Object.assign(a, { absolute: "1", left: String(x), top: String(y) })
	const full = () => Object.assign(a, { width: "100%", height: "100%" })
	if (n.tag === "text") {
		if (
			n.parent?.tag === "p" ||
			(n.parent?.tag === "strong" && !n.parent.parent?.has("mod-command-header"))
		)
			a.wrap = "1"
		// `.palette-completion { white-space: pre }`: every space typed holds its place under the field's.
		if (n.parent?.has("palette-typed") || n.parent?.has("palette-rest")) a.pre = "1"
		return
	}
	const fraction = get("data-fraction")
	if (fraction !== undefined) {
		style({ height: 5, radius: 3, background: "line" })
		a.progress = String(Number(fraction) * 100)
	}
	const overlay = state?.overlay
	const anchor = overlay && "anchor" in overlay ? overlay.anchor : null
	function panel(width: number, height: number, x = (w - width) / 2, y = (h - height) / 2, look = card) {
		const cw = Math.min(width, Math.max(1, w - 16)),
			ch = Math.min(height, Math.max(1, h - 16))
		style({ ...look, width: cw, height: ch })
		a.panel = "1"
		at(8 + clamp(x - 8, w - cw - 16), 8 + clamp(y - 8, h - ch - 16))
	}
	// The window point a placed panel hangs from, in units of its own box: it opens about it.
	const pivot = (x: number, y: number) => {
		a.pivot = (x - Number(a.left)) / Number(a.width) + " " + (y - Number(a.top)) / Number(a.height)
	}
	if (has("overlay") || has("little-arc") || has("mod-window")) {
		full()
		if (has("overlay")) delete a.fill
		return
	}
	if (n.parent?.has("overlay")) {
		a.layer = "1"
		at(0, 0)
		full()
		if (!n.children.length || has("leaving") || (has("palette-layer") && !has("open"))) a.hidden = "1"
		return
	}
	if (splitDragStyle(n, a, w, h, state)) return
	if (has("backdrop") || n.attrs.has("hidden")) {
		a.hidden = "1"
		return
	}
	if (n.tag === "button" && !has("icon-button") && !has("mod-expand")) Object.assign(a, buttonAttrs)
	for (const name of classes) {
		const recipe = recipes.get(name)
		if (recipe) Object.assign(a, recipe)
	}
	if (has("toast-text")) a.shrink = "1"
	if (n.tag === "hr") {
		delete a.grow
		style({ height: 1, margin: [3, 0, 3, 0] })
	}
	// One key cap for every surface: the web's are 11px, 20 tall and at least 18 wide.
	if (n.tag === "kbd" && !has("new-menu-shortcut")) {
		style({
			layout: "row",
			justify: "center",
			height: 20,
			inset: [0, 4, 0, 4],
			radius: 5,
			background: "key",
			foreground: "muted",
			size: 11,
			weight: 500,
			numeric: "tabular",
		})
		a.minWidth = "18"
	}
	if (
		has("highlighted") ||
		has("selected") ||
		get("aria-pressed") === "true" ||
		get("aria-selected") === "true"
	)
		a.fill = "ink-line"
	// The web keeps a selected segment or row in the text colour and marks it with its fill.
	// Only a picked icon takes the accent, and a primary button inverts.
	if (has("chosen")) a.color = "ink-accent"
	if (n.tag === "button" && has("primary")) style({ background: "text", foreground: "palette" })
	if (
		has("palette-backdrop") ||
		has("site-backdrop") ||
		has("te-outside") ||
		has("dl-outside") ||
		has("bark-menu-backdrop")
	) {
		at(0, 0)
		full()
		if (has("palette-backdrop")) a.fill = "scrim"
	}
	if (has("palette")) {
		// `Settings.ts` sizes and places the Settings sheet.
		if (has("settings")) a.panel = "1"
		else if (n.children.some((c) => c.has("mod-command-header"))) {
			// A mod's command: its header over the box the manifest asked for, edge to edge as on the web.
			const box = Number(n.children.find((c) => c.has("mod-widget"))?.attrs.get("data-height"))
			panel(600, 48 + (Number.isFinite(box) ? box : 0), (w - 600) / 2, h * 0.15, {
				...card,
				padding: 0,
				gap: 0,
			})
			a.clip = "1"
		} else {
			// `.palette`: 18vh down and as tall as what it lists, up to a limit its borrowers raise.
			const width = Math.max(1, Math.min(640, w - 48))
			const limit = has("archive") ? 600 : has("shortcuts") ? 640 : 520
			style({ ...card, padding: 0, gap: 0, radius: 18, width })
			a.panel = "1"
			at((w - width) / 2, h * 0.18)
			a.maxHeight = String(Math.max(1, Math.min(limit, h * 0.82 - 24)))
			a.clip = "1"
		}
	}
	if (has("new-menu")) {
		// `.new-menu`: its right edge 22 past the plus's middle, kept 8 inside the window, and its
		// arrow's tip 4 above the plus. The web never moves it down, so neither does this.
		const middle = anchor ? anchor.x + anchor.width / 2 : 0
		const rows = n.children.find((child) => child.has("new-menu-scroll"))?.children ?? []
		const content = 12 + rows.reduce((sum, c) => sum + (c.tag === "hr" ? 11 : NEW_MENU_ROW), 0)
		const bottom = Math.min(h - 8, anchor?.y ?? h) - 12
		const height = Math.max(1, Math.min(content, bottom - 8))
		const width = Math.max(1, Math.min(NEW_MENU_WIDTH, w - 16))
		const left = Math.max(8, Math.min(middle + 22 - width, w - width - 8))
		const top = Math.max(8, bottom - height)
		const arrow = Math.max(18, Math.min(width - 18, middle - left))
		style({ width, height, radius: 14, padding: 6, gap: 0, shadow: "new-menu" })
		Object.assign(a, { panel: "1", fill: "new-menu", color: NEW_MENU_TEXT })
		at(left, top)
		// A 12 point square on its corner, 5 below the card, over the plus.
		a.arrow = arrow - 6 + " " + (height - 7)
		pivot(left + arrow, top + height + 8)
	}
	if (n.tag === "input" && get("role") === "combobox") {
		a.navigate = "1"
		if (get("data-site-tab")) a.siteTab = "1"
		if (get("data-site-keys")) a.siteKeys = "1"
		const suffix = get("data-completion")
		if (suffix) a.completion = suffix
	}
	if (has("icon") && n.parent?.has("selected")) a.color = "ink-accent"
	if (n.tag === "input" || n.tag === "textarea") {
		const type = get("type") ?? "text"
		a.type = type
		a.placeholder = get("placeholder") ?? ""
		if (type === "checkbox") {
			a.toggle = "1"
			style({
				width: 18,
				height: 18,
				radius: 5,
				background: n.attrs.has("checked") ? "accent" : "field",
			})
		} else {
			style({
				height: n.tag === "textarea" ? 105 : 32,
				justify: "center",
				radius: 6,
				foreground: "text",
			})
			if (n.parent?.has("palette-input")) a.width = "100%"
			else if (n.parent?.item?.attrs.axis === "row") a.grow = "1"
			if (type === "range") {
				a.range = get("value") ?? "0"
				a.min = get("min") ?? "0"
				a.step = get("step") ?? "1"
			} else {
				const palette = n.parent?.has("palette-input")
				const plain = palette || n.parent?.has("find-bar")
				if (plain || n.parent?.has("palette-field") || get("autocomplete") === "username")
					a.autofocus = "1"
				if (n.tag === "textarea") style({ background: "key", padding: 8 })
				else if (!plain) style({ background: "key", inset: [8, 7, 8, 7] })
				else style({ inset: [8, 0, 8, 0] })
			}
		}
	}
	paletteStyle(n, a, w)
	commandBarStyle(n, a, w, h)
	newMenuStyle(n, a)
}

/** The plus menu's own colours (`.new-menu`): light text on a dark card in every theme. */
const NEW_MENU_WIDTH = 248
const NEW_MENU_TEXT = "#fbf3ee"

/**
 * The command palette's parts, from the `.palette-*` rules: the query in its own larger type, the
 * results under a rule, and rows whose title, detail and hint share the line as the web's do.
 */
function paletteStyle(n: Node, a: Record<string, string>, w: number) {
	const has = (name: string) => n.has(name)
	const style = (s: ShellStyle) => Object.assign(a, nativeStyle(s, false))
	const row = n.parent
	const siteColor = n.attrs.get("data-site-color")
	const siteInk = n.attrs.get("data-site-ink")
	if (has("palette-site-pill")) {
		a.clip = "1"
		a.maxWidth = String(Math.max(48, Math.min(232, (w - 96) * 0.4)))
	}
	if (has("palette-input")) Object.assign(a, { height: "100%", justify: "center", clip: "1" })
	// `.palette-field input`: the field's full height, with no box of its own.
	if (n.tag === "input" && (row?.has("palette-input") || row?.has("palette-field"))) {
		// Rune sets a field's line at the top of its box, so the padding centres it.
		const pad = (PALETTE_FIELD - 17 * 1.3) / 2
		for (const side of ["right", "left"]) delete a["padding-" + side]
		style({ height: PALETTE_FIELD, size: 17, weight: 400, tracking: -0.17, inset: [pad, 0, pad, 0] })
		delete a.fill
		Object.assign(a, {
			caret: n.attrs.get("data-site-caret") ?? "ink-accent",
			selection: siteColor ?? "ink-accent",
			selectionInk: siteInk ?? "ink-palette",
			placeholderInk: "ink-muted",
		})
	}
	// While the pill is active only an empty Backspace belongs to the palette.
	if (n.tag === "input" && siteColor) a.siteSearch = "1"
	// The completion lies over the query in the same type: the typed part, unseen, holds its place.
	if (has("palette-completion")) {
		style({ layout: "row", gap: 0, size: 17, weight: 400, tracking: -0.17 })
		Object.assign(a, { absolute: "1", left: "0", top: "0", width: "100%", height: "100%", inert: "1" })
	}
	if (has("palette-typed")) a.opacity = "0"
	if (has("palette-rest")) Object.assign(a, { fill: "ink-accent@0.3", shrink: "1" })
	if (has("palette-results")) {
		// `scroll-padding: 8px` under a rule. Empty, it and its rule are not drawn.
		Object.assign(a, { scroll: "1", scrollMargin: "8", ruleTop: "ink-line", shrink: "1" })
		if (!n.children.length) a.hidden = "1"
	}
	const lit = row?.has("highlighted")
	if (siteColor && siteInk && (has("palette-site-pill") || has("palette-row"))) {
		Object.assign(a, { fill: siteColor, color: siteInk })
		const rim = n.attrs.get("data-site-rim")
		if (rim) Object.assign(a, { ring: rim, ringWidth: "1" })
	} else if (has("palette-row") && has("highlighted")) {
		Object.assign(a, { fill: "ink-accent+ink-palette@0.16", ring: "ink-accent@0.15", ringWidth: "1" })
	}
	// `.palette-field` is muted and its input is not: only the glyph takes the field's colour.
	if (has("icon") && row?.has("palette-field")) a.color = "ink-muted"
	if (row?.has("palette-row")) {
		const ink = row.attrs.get("data-site-ink")
		if (has("icon")) a.color = lit ? (ink ?? "ink-text") : "ink-muted"
		if (has("palette-hint") && lit) a.color = ink ?? "ink-text"
		if (ink && (has("palette-detail") || has("palette-title"))) a.color = ink
		// `flex-shrink: 0; max-width: 62%` of the row inside its padding and the list's.
		if (has("palette-title"))
			Object.assign(a, { maxWidth: String((Math.min(640, w - 48) - 36) * 0.62), clip: "1" })
	}
	if (
		(has("icon") || has("favicon")) &&
		(row?.has("palette-row") || row?.has("palette-field") || row?.has("new-menu-row"))
	)
		a.width = a.height = "18"
	// `.palette-keys kbd`: a size up from the other surfaces' caps, with an edge and a lip.
	if (n.tag === "kbd" && row?.has("palette-keys")) {
		style({ height: 22, inset: [0, 5, 0, 5], radius: 6, size: 12 })
		const on = row.parent?.has("highlighted")
		Object.assign(a, {
			minWidth: "22",
			fill: on ? "ink-card" : "ink-text@0.04",
			color: on ? "ink-text" : "ink-muted",
			ring: "ink-line",
			ringWidth: "1",
			lip: "ink-line",
		})
	}
}

function newMenuStyle(n: Node, a: Record<string, string>) {
	if (n.has("new-menu-scroll")) Object.assign(a, { scroll: "1", shrink: "1" })
	if (n.has("icon") && n.parent?.has("new-menu-row")) a.width = a.height = "16"
	if (n.has("new-menu-rule"))
		Object.assign(a, nativeStyle({ height: 1, margin: [5, 10, 5, 10] }, false), { fill: "#ffffff1f" })
	if (n.has("new-menu-shortcut")) a.color = NEW_MENU_TEXT + "e6"
	if (!n.has("new-menu-row")) return
	// The pointer and the arrow keys both move `highlighted`: there is no hover of its own.
	delete a.hover
	a.press = "new-menu-press"
	if (n.attrs.has("disabled")) {
		a.opacity = "0.4"
		delete a.press
	} else if (n.has("highlighted")) a.fill = "new-menu-hover"
}
