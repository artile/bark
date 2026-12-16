/**
 * What floats on the web's site surface: the site controls with their boost section, the permission
 * and sign-in prompts under the address, Bark's own menus and the find bar. Each recipe is the
 * `styles.css` rule for the same class, in the same measures.
 */
import type { BrowserState } from "@bark/protocol"
import { MENU_MARGIN, MENU_ROW_HEIGHT, MENU_WIDTH } from "../menu-nav.ts"
import { addressAnchor } from "../top-bar.ts"
import type { Node } from "./Host.ts"
import { nativeStyle, type ShellStyle } from "./Styles.ts"

type Size = { width: number; height: number }
type Attrs = Record<string, string>

/** `.site-layer`'s `--site-width`, and the permission and sign-in prompts' (`.prompt-layer`). */
const SITE_WIDTH = 304
const PROMPT_WIDTH = 320
/** `--site-arrow-height`: how far the arrow stands over the panel. Its glyph is 36 by 15. */
const ARROW_HEIGHT = 14
const ARROW_WIDTH = 36
/** `.find-bar`: 340 by 44, 16 into the view the shell fits round it (`findBounds`). */
const FIND_BAR = { left: 16, top: 16, width: 340, height: 44 }

/**
 * Where a panel hangs under the point its arrow starts from, as `.site-layer` places it: centred on
 * the point but 8 from the window's sides, 3 under the arrow's tip, and no taller than leaves 12 at
 * the window's foot. `arrow` is where the tip is, along the panel's own top edge.
 */
export const hungBox = (x: number, bottom: number, width: number, window: Size) => {
	const left = Math.max(8, Math.min(x - width / 2, window.width - width - 8))
	const top = bottom + ARROW_HEIGHT + 3
	const arrow = Math.max(26, Math.min(width - 26, x - left))
	return { left, top, maxHeight: Math.max(1, window.height - top - 12), arrow }
}

/** The point a popover's arrow starts from: the sliders button's foot, or the address for a prompt. */
const hangOf = (popover: Node, state: BrowserState, width: number) => {
	const overlay = state.overlay
	if (popover.has("prompt-popover") || overlay?._tag !== "SiteControls") return addressAnchor(state, width)
	const { anchor } = overlay
	return { x: anchor.x + anchor.width / 2, bottom: anchor.y + anchor.height, detached: false }
}

const row: ShellStyle = { layout: "row" }
const centred: ShellStyle = { layout: "row", justify: "center" }
// The panel's surface (`--site-surface-*`) with its rim, edge and three shadows (`--site-shadow`).
const surface: ShellStyle = { background: "sheet", shadow: "site" }
const recipes = new Map(
	Object.entries({
		// The site controls (`.site-*`), on a 4px grid.
		"site-actions": { gap: 8 },
		"site-action": {
			...centred,
			height: 40,
			radius: 11,
			background: "raised",
			shadow: "key",
			hover: "raised-hover",
		},
		"site-scroll": { margin: [0, -14, 0, -14], inset: [0, 14, 12, 14] },
		"site-heading": { size: 14, weight: 700, leading: 20 / 14, tracking: -0.21, margin: [14, 0, 6, 0] },
		// Its 2px bottom margin collapses into the next heading's 14, so it adds nothing.
		"site-extensions": { gap: 8 },
		"site-tile": {
			...centred,
			height: 40,
			radius: 11,
			background: "tile",
			foreground: "muted",
			hover: "tile-hover",
		},
		"site-pin": {
			...centred,
			width: 20,
			height: 20,
			radius: 10,
			background: "on",
			foreground: "on-glyph",
		},
		"site-row": { ...row, gap: 12, height: 46, margin: [0, -6, 0, -6], inset: [0, 6, 0, 6], radius: 8 },
		"site-row-icon": {
			...centred,
			width: 34,
			height: 34,
			radius: 17,
			background: "well",
			foreground: "muted",
		},
		"site-row-text": { expand: true },
		"site-row-title": { size: 14, weight: 600, leading: 19 / 14, tracking: -0.14 },
		"site-row-state": {
			size: 12,
			weight: 450,
			leading: 17 / 12,
			foreground: "muted",
			numeric: "tabular",
		},
		"site-zoom": { ...row, gap: 6 },
		"site-round": {
			...centred,
			width: 32,
			height: 32,
			radius: 16,
			background: "well",
			hover: "well-hover",
		},
		// 12 of padding under a 1px rule, which is painted inside the box here.
		"site-footer": { ...row, justify: "between", inset: [13, 0, 0, 0] },
		"site-secure": {
			...row,
			gap: 6,
			height: 32,
			inset: [0, 12, 0, 9],
			radius: 10,
			background: "tile",
			size: 14,
			weight: 650,
			tracking: -0.14,
		},
		// The boost section and its code (`.boost-*`).
		"boost-heading": { ...row, justify: "between" },
		"boost-switch": { ...row, width: 36, height: 22, radius: 11, margin: [10, 0, 0, 0] },
		"boost-settings": { gap: 10, margin: [0, 0, 6, 0] },
		"boost-setting": { gap: 5 },
		"boost-setting-label": { size: 12, weight: 600, foreground: "muted" },
		"boost-chips": { ...row, gap: 6 },
		"boost-chip": { ...centred, expand: true, height: 32, radius: 10, background: "tile", hover: "well" },
		"boost-font": { size: 15, weight: 600 },
		"boost-colors": { size: 12, weight: 600 },
		"boost-swatch": { width: 16, height: 16, radius: 8 },
		"boost-row-button": { ...row, gap: 12, expand: true, fullHeight: true },
		"boost-code": { gap: 10 },
		"boost-code-header": { ...row, gap: 10 },
		"boost-code-title": { size: 15, weight: 700, expand: true },
		"boost-code-label": { gap: 5, size: 12, weight: 600, foreground: "muted" },
		"boost-code-note": { size: 12, weight: 500, leading: 16 / 12, foreground: "muted" },
		"boost-code-buttons": { ...row, justify: "between", gap: 8 },
		"boost-text-button": {
			...centred,
			height: 32,
			inset: [0, 14, 0, 14],
			radius: 10,
			size: 13,
			weight: 650,
			background: "tile",
			hover: "well",
		},
		// The prompts under the address (`.prompt-*`, `.sign-in-*`).
		// Its paragraphs keep the browser's own 1em margins, and two margins that meet collapse into
		// the larger: every block ends up 14 under the one before it, the buttons 16.
		"prompt-glyphs": { ...row, gap: 6 },
		"prompt-text": { size: 14, leading: 20 / 14, margin: [14, 0, 0, 0] },
		"prompt-frame": { size: 12, leading: 16 / 12, foreground: "muted", margin: [14, 0, 0, 0] },
		"prompt-buttons": { gap: 8, margin: [16, 0, 0, 0] },
		"prompt-button": {
			...centred,
			height: 32,
			radius: 10,
			background: "raised",
			shadow: "button",
			hover: "raised-hover",
			size: 13,
			weight: 600,
		},
		"sign-in-fields": { gap: 8, margin: [14, 0, 0, 0] },
		// Bark's own menus (`.bark-menu-*`): `menu-nav.ts` counts on these measures.
		"bark-menu-row": {
			...row,
			gap: 6,
			height: MENU_ROW_HEIGHT,
			inset: [0, 8, 0, 4],
			radius: 7,
			press: "well-hover",
		},
		"bark-menu-check": { ...centred, width: 16 },
		"bark-menu-label": { expand: true },
		"bark-menu-header": { height: 26, inset: [6, 8, 0, 26], size: 11, weight: 600, foreground: "muted" },
		"bark-menu-rule": { height: 1, margin: [4, 8, 4, 8], background: "rule" },
		// The find bar (`.find-*`).
		"find-bar": {
			...row,
			...surface,
			shadow: "bar",
			gap: 2,
			width: FIND_BAR.width,
			height: FIND_BAR.height,
			inset: [0, 6, 0, 14],
			radius: 14,
		},
		"find-count": { size: 12, foreground: "muted", numeric: "tabular", margin: [0, 6, 0, 6] },
		"find-button": {
			...centred,
			width: 28,
			height: 28,
			radius: 8,
			foreground: "muted",
			hover: "tile",
			press: "tile-hover",
		},
	} satisfies Record<string, ShellStyle>).map(([name, style]) => [name, nativeStyle(style, false)]),
)

// A control arrives with the overlay documents' generic button or field recipe. Its own rule
// replaces that box whole, as an author rule replaces the browser's.
const CONTROLS = new Set(["button", "input", "textarea", "hr"])
const BOX = [
	"axis",
	"align",
	"justify",
	"gap",
	"width",
	"height",
	"radius",
	"fill",
	"fillEnd",
	"hover",
	"press",
	"shadow",
	"grow",
	...["padding", "margin"].flatMap((edge) =>
		["top", "right", "bottom", "left"].map((side) => edge + "-" + side),
	),
]

// `scale` under `:active`, by class.
const PRESS_SCALE = new Map(
	Object.entries({
		"site-action": "0.96",
		"site-tile": "0.95",
		"site-round": "0.9",
		"boost-chip": "0.94",
		"prompt-button": "0.97",
	}),
)
// `opacity` under `:disabled`, by class.
const DISABLED = new Map(
	Object.entries({
		"site-row": "0.45",
		"site-round": "0.35",
		"bark-menu-row": "0.4",
		"prompt-button": "0.55",
		"boost-text-button": "0.4",
		"find-button": "0.4",
	}),
)
// The tints as `apps/shell/src/boosts.ts` washes them over the page (`.tint-*`).
const TINTS = new Map(
	Object.entries({
		"tint-rose": "#ffc2cf",
		"tint-amber": "#ffd99a",
		"tint-lime": "#d4f5a3",
		"tint-sky": "#b8dcff",
		"tint-violet": "#d8c8ff",
	}),
)
// A glyph's side in each part that sets one (`.site-action .icon` and the like); 16 elsewhere.
const GLYPHS: readonly (readonly [part: string, side: string])[] = [
	["site-action", "18"],
	["site-row-icon", "18"],
	["site-pin", "12"],
	["bark-menu-check", "14"],
	["bark-menu-row", "14"],
]

// `input::placeholder` and `input::selection`, which every field of the web shares, and the caret
// in the field's own ink.
export const FIELD_INKS = {
	placeholderInk: "ink-muted",
	caret: "ink-text",
	selection: "ink-accent",
	selectionInk: "ink-palette",
}
// Rune sets a field's one line at the top of its box, 1.3 of its size tall: this padding centres it.
const lineInset = (height: number, size: number, side: number): [number, number, number, number] => {
	const pad = (height - size * 1.3) / 2
	return [pad, side, pad, side]
}

// The face a font chip shows its sample in (`.font-*`); a text takes its parent's.
const FACES: readonly (readonly [name: string, face: Attrs])[] = [
	["font-serif", { family: "serif" }],
	["font-mono", { family: "mono", size: "13" }],
	["font-rounded", { family: "rounded" }],
	["font-original", { italic: "1", weight: "500" }],
]
const faceOf = (n: Node) => FACES.find(([name]) => n.has(name))?.[1]

const inPopover = (n: Node) => {
	for (let up = n.parent; up; up = up.parent) if (up.has("site-popover")) return true
	return false
}

// The parts whose glyph lights up under the pointer.
const LIT = ["find-button", "site-tile"]

const within = (n: Node, name: string) => {
	for (let up = n.parent, depth = 0; up && depth < 4; up = up.parent, depth++) if (up.has(name)) return up
	return undefined
}

export function popoverStyle(
	n: Node,
	a: Attrs,
	{ width: w, height: h }: Size,
	state: BrowserState | null,
): void {
	const parent = n.parent
	if (n.tag === "text") {
		if (parent?.has("boost-font")) Object.assign(a, faceOf(parent))
		// `.site-row-state` and `.prompt-frame` wrap, the frame anywhere in a long origin.
		if (parent?.has("site-row-state")) a.wrap = "1"
		if (parent?.has("prompt-frame")) Object.assign(a, { wrap: "1", anywhere: "1" })
		return
	}
	const classes = n.style?.classes ?? []
	const has = (name: string) => classes.includes(name)
	const style = (s: ShellStyle) => Object.assign(a, nativeStyle(s, false))
	const disabled = n.attrs.has("disabled")
	let mine = false
	for (const name of classes) {
		const recipe = recipes.get(name)
		if (!recipe) continue
		if (!mine && CONTROLS.has(n.tag)) for (const key of BOX) delete a[key]
		mine = true
		Object.assign(a, recipe)
		const scale = PRESS_SCALE.get(name)
		if (scale !== undefined) a.pressScale = scale
		const faded = DISABLED.get(name)
		if (disabled && faded !== undefined) a.opacity = faded
	}
	if (LIT.some(has) && !disabled) a.hoverGroup = "1"
	// `.site-popover :focus-visible`: the keyboard's ring stands 2 off a control, but inside a row,
	// since rows touch.
	if (n.tag === "button" && !has("site-row") && inPopover(n)) a.focusRing = "2 2 focus"
	if (mine && disabled) {
		delete a.hover
		delete a.press
		delete a.pressScale
	}

	if (has("site-popover") && state) {
		const prompt = has("prompt-popover")
		const width = Math.max(1, Math.min(prompt ? PROMPT_WIDTH : SITE_WIDTH, w - 16))
		const hang = hangOf(n, state, w)
		const box = hungBox(hang.x, hang.bottom, width, { width: w, height: h })
		style({
			...surface,
			width,
			radius: prompt ? 18 : 16,
			inset: prompt ? [16, 16, 16, 16] : [14, 14, 12, 14],
		})
		Object.assign(a, {
			absolute: "1",
			left: String(box.left),
			top: String(box.top),
			maxHeight: String(box.maxHeight),
			panel: "1",
			// It grows out of the arrow's tip, which stands `rise` over the panel's top edge.
			pivot: box.arrow / width + " 0",
			rise: String(ARROW_HEIGHT),
		})
	}
	if (has("site-arrow") && parent && state) {
		const prompt = parent.has("prompt-popover")
		const width = Math.max(1, Math.min(prompt ? PROMPT_WIDTH : SITE_WIDTH, w - 16))
		const hang = hangOf(parent, state, w)
		// With the address in the hidden sidebar there is nothing to point at.
		if (hang.detached) a.hidden = "1"
		Object.assign(a, {
			absolute: "1",
			left: String(
				hungBox(hang.x, hang.bottom, width, { width: w, height: h }).arrow - ARROW_WIDTH / 2,
			),
			top: String(-ARROW_HEIGHT),
			width: String(ARROW_WIDTH),
			height: String(ARROW_HEIGHT + 1),
			glyph: "site-arrow",
			color: "sheet",
			line: "rule",
			inert: "1",
		})
	}
	if (has("site-actions")) {
		a.columns = "4"
		// Over the sections under it, for the label a key shows (`z-index: 1`).
		a.order = "1"
	}
	if (has("site-action")) {
		a.anchor = "1"
		const tip = n.attrs.get("data-tip")
		if (tip !== undefined) a.title = tip
		if (has("done")) {
			a.color = "ink-accent"
			// "Copied", at once and without the pointer.
			if (tip !== undefined) a.hint = tip
		}
	}
	if (has("site-scroll")) Object.assign(a, { scroll: "1", shrink: "1" })
	// The panel's parts come in just behind it, top to bottom (`transition-delay`).
	if (has("site-actions")) a.enter = "0"
	if (has("site-footer")) a.enter = "75"
	if (n.tag === "section" && parent?.has("site-scroll"))
		a.enter = String([25, 50][parent.children.indexOf(n)] ?? 0)
	if (has("site-extensions")) a.columns = "4"
	if (has("site-extension")) a.hoverGroup = "1"
	if (has("site-pin")) {
		a.pin = "- - -5 -5"
		// Half there while the pointer is over the tile, solid while the extension is in the address bar.
		if (!has("pinned")) a.reveal = "0.5"
	}
	if (n.tag === "img" && parent?.has("site-tile")) style({ width: 20, height: 20 })
	if (has("site-row")) a.height = String(Math.max(42, Math.min(46, h * 0.055)))
	if (has("site-row") && n.tag === "button" && !disabled) a.hover = "tile-hover"
	if (has("site-row-icon") || has("site-row-state")) {
		const line = within(n, "site-row")
		const icon = has("site-row-icon")
		if (line?.has("blocked")) {
			a.color = "blocked"
			if (icon) a.fill = "blocked@0.18"
		} else if (icon && line?.has("on")) Object.assign(a, { fill: "on", color: "on-glyph" })
	}
	if (has("site-round")) a.anchor = "1"
	if (has("site-footer")) a.ruleTop = "ink-line"
	if (has("site-secure") && has("insecure")) Object.assign(a, { fill: "blocked@0.14", color: "blocked" })

	if (has("boost-switch")) {
		const on = has("on")
		Object.assign(a, {
			switch: on ? "on" : "off",
			switchSize: "36 22 3",
			switchTrack: "well",
			switchOn: "on",
			switchKnob: on ? "on-glyph" : "sheet",
		})
	}
	if (has("boost-settings") && has("off")) a.opacity = "0.5"
	if (has("boost-chip") && has("chosen")) {
		Object.assign(a, { fill: "on", color: "on-glyph" })
		delete a.hover
	}
	if (has("boost-font")) Object.assign(a, faceOf(n))
	if (has("boost-swatch")) {
		const tint = classes.map((name) => TINTS.get(name)).find((wash) => wash !== undefined)
		// No tint is an empty ring with a stroke through it, in the chip's own ink.
		if (tint === undefined) Object.assign(a, { glyph: "tint-none", opacity: "0.6" })
		else Object.assign(a, { fill: tint, ring: "#0000001f", ringWidth: "1" })
	}
	if (has("boost-text-button")) {
		if (has("danger")) a.color = "blocked"
		if (has("primary")) {
			Object.assign(a, { fill: "on", color: "on-glyph" })
			delete a.hover
		}
	}
	if (has("boost-code-field")) {
		for (const key of BOX) delete a[key]
		style({
			height: 132,
			inset: [8, 10, 8, 10],
			radius: 10,
			background: "tile",
			foreground: "text",
			size: 12,
			weight: 400,
			leading: 1.45,
		})
		Object.assign(a, FIELD_INKS, { family: "mono", focusRing: "2 0" })
	}

	if (has("prompt-text")) Object.assign(a, { rich: "1", anywhere: "1" })
	if (n.tag === "strong" && parent?.has("prompt-text")) a.weight = "700"
	if (has("prompt-buttons")) a.columns = has("two") ? "2" : "3"
	if (has("prompt-button") && has("primary")) {
		Object.assign(a, { fill: "on", color: "on-glyph" })
		delete a.hover
	}
	if (has("sign-in-field")) {
		for (const key of BOX) delete a[key]
		style({
			height: 32,
			inset: lineInset(32, 13, 10),
			radius: 10,
			background: "well",
			foreground: "text",
			size: 13,
		})
		// `.sign-in-field:focus` rings it by 2 and the popover's `:focus-visible` outline, which a
		// field with the caret always wears, lies 2 further out: one band of 4.
		Object.assign(a, FIELD_INKS, { focusRing: "4 0" })
	}

	if (has("bark-menu")) {
		const width = Math.max(1, Math.min(MENU_WIDTH, w - MENU_MARGIN * 2))
		const height = Number(n.attrs.get("data-height"))
		const top = Math.max(MENU_MARGIN, Math.min(Number(n.attrs.get("data-top")), h - height - MENU_MARGIN))
		const left = Math.max(
			MENU_MARGIN,
			Math.min(Number(n.attrs.get("data-left")), w - width - MENU_MARGIN),
		)
		style({
			...surface,
			width,
			height,
			padding: 5,
			radius: 12,
		})
		// If the menu flips left or slides up, keep the opening pivot at the click.
		const menu = state?.menu
		if (menu && !has("submenu")) {
			const bounded = (fraction: number) => Math.max(0, Math.min(1, fraction))
			const visible = Math.max(1, Math.min(height, h - top - MENU_MARGIN))
			a.pivot = bounded((menu.x - left) / width) + " " + bounded((menu.y - top) / visible)
		}
		Object.assign(a, {
			absolute: "1",
			left: String(left),
			top: String(top),
			maxHeight: String(Math.max(1, h - top - MENU_MARGIN)),
			panel: "1",
			scroll: "1",
			gap: "0",
		})
	}
	// The highlight follows the pointer and the arrow keys through the model, one row at a time.
	if (has("bark-menu-row") && has("highlighted") && !disabled) a.fill = "tile-hover"
	if (has("icon-chevron-right") && parent?.has("bark-menu-row")) a.opacity = "0.6"

	if (has("find-bar")) {
		Object.assign(a, { absolute: "1", left: String(FIND_BAR.left), top: String(FIND_BAR.top) })
	}
	if (n.tag === "input" && parent?.has("find-bar")) {
		for (const key of BOX) delete a[key]
		// The bar's whole height takes the click (`height: 100%`).
		style({ expand: true, inset: lineInset(FIND_BAR.height, 14, 0), foreground: "text", size: 14 })
		Object.assign(a, FIELD_INKS, { caret: "ink-accent" })
	}
	if (has("icon") && parent) {
		if (parent.has("find-bar")) Object.assign(a, { color: "ink-muted", "margin-right": "8" })
		// `.find-button:hover` and `.site-tile:hover` also turn their glyph to `--text`.
		if (LIT.some((part) => parent.has(part)) && !parent.attrs.has("disabled")) a.hoverColor = "ink-text"
		const side = GLYPHS.find(([part]) => parent.has(part))?.[1]
		if (side !== undefined) a.width = a.height = side
		// `.site-pin .icon`: `rotate: 35deg`.
		if (parent.has("site-pin")) a.turn = "35"
	}
}
