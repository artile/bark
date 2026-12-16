/**
 * The Shortcuts, Archive and History sheets. All use the palette's panel with
 * parts of their own under its field, so they are drawn by the palette's recipes (`Panels.ts`) and
 * these, which come after them as the sheets' rules come after `.palette-*` in the stylesheet.
 */
import type { Node } from "./Host.ts"
import { nativeStyle, type ShellStyle } from "./Styles.ts"

type Size = { width: number; height: number }
type Attributes = Record<string, string>

const SIDES = ["top", "right", "bottom", "left"] as const
// `.sheet-close:focus-visible, .archive-after-choice:focus-visible`: 2px of the muted ink, 2px out.
const FOCUS_RING = "2 2 ink-muted"

// A border is drawn over a part's edge here, where CSS gives it a pixel of its own: a part under a
// rule has that pixel in its inset.
const recipes = new Map<string, Attributes>(
	Object.entries({
		// `.sheet-close`: a round button in the key colour.
		"sheet-close": {
			layout: "row",
			justify: "center",
			width: 30,
			height: 30,
			radius: 15,
			background: "key",
			foreground: "muted",
		},
		"visit-header": { layout: "row", height: 56, inset: [0, 18, 0, 20], gap: 10 },
		"visit-heading": { size: 19, weight: 650, tracking: -0.5 },
		"visit-profile": { layout: "row", gap: 6, foreground: "muted", size: 13 },
		"visit-search": {
			layout: "row",
			height: 40,
			margin: [0, 18, 0, 18],
			inset: [0, 12, 0, 12],
			gap: 9,
			radius: 12,
			background: "key",
			ring: "line",
			ringWidth: 1,
		},
		"visit-filters": { layout: "row", height: 52, inset: [0, 18, 0, 18], gap: 14, size: 12 },
		"visit-date": { layout: "row", gap: 7, foreground: "muted" },
		"visit-list": { expand: true, inset: [4, 12, 8, 12] },
		"visit-day": { size: 12, weight: 600, foreground: "muted", inset: [12, 8, 6, 8] },
		"visit-empty": { expand: true, justify: "center", align: "center", foreground: "muted", gap: 14 },
		"visit-row": { layout: "row", height: 50, gap: 4, radius: 9 },
		"visit-open": { layout: "row", height: 46, gap: 12, radius: 9, expand: true, inset: [0, 10, 0, 8] },
		"visit-time": { width: 62, foreground: "muted", size: 12, numeric: "tabular" },
		"visit-mark": {
			width: 28,
			height: 28,
			justify: "center",
			align: "center",
			background: "line",
			foreground: "accent",
			weight: 600,
			radius: 8,
		},
		"visit-page": { expand: true, gap: 2 },
		"visit-title": { size: 14, weight: 500 },
		"visit-url": { size: 12, foreground: "muted" },
		"visit-source": { layout: "row", gap: 6, size: 11, foreground: "muted" },
		"visit-remove": {
			layout: "row",
			justify: "center",
			width: 26,
			height: 26,
			radius: 7,
			foreground: "muted",
			hover: "line",
		},
		"visit-footer": { layout: "row", gap: 8, inset: [0, 16, 0, 20], height: 48, size: 12 },
		"visit-count": { expand: true, foreground: "muted", numeric: "tabular" },
		"shortcuts-row": { justify: "between", height: 36, size: 13, hover: "key" },
		"archive-after": { layout: "row", gap: 10, inset: [9, 16, 8, 16], size: 12 },
		"archive-after-label": { expand: true, foreground: "muted" },
		"archive-after-choices": { layout: "row", gap: 2, padding: 3, radius: 10, background: "key" },
		"archive-after-choice": {
			layout: "row",
			justify: "center",
			height: 26,
			inset: [0, 10, 0, 10],
			radius: 7,
		},
		"archive-empty": { inset: [29, 24, 32, 24], align: "center", foreground: "muted", size: 13 },
		"archive-forget": {
			layout: "row",
			justify: "center",
			width: 22,
			height: 22,
			radius: 6,
			hover: "line",
		},
	} satisfies Record<string, ShellStyle>).map(([name, style]) => [name, nativeStyle(style, false)]),
)

/** The sheet a part is in, when that is one of these three. */
const sheetOf = (n: Node) => {
	for (let at: Node | undefined = n; at; at = at.parent)
		if (at.has("palette"))
			return at.has("shortcuts") || at.has("archive") || at.has("history-panel") ? at : undefined
	return undefined
}

/** What a part of these sheets adds to the palette's recipe for it. `a` already holds that one. */
export function sheetStyle(n: Node, a: Attributes, { width: w, height: h }: Size) {
	const classes = n.style?.classes ?? []
	const has = (name: string) => classes.includes(name)
	// A recipe here names every inset its part has, and a button comes with some of its own.
	const apply = (name: string) => {
		const recipe = recipes.get(name)
		if (!recipe) return
		if (n.tag === "button") for (const side of SIDES) delete a["padding-" + side]
		Object.assign(a, recipe)
	}
	// The close button is the same one on every sheet that has it, Settings included.
	if (has("sheet-close")) {
		apply("sheet-close")
		// `--key` under the pointer becomes `--line`: the difference between the two, laid over it.
		Object.assign(a, { hover: "ink-text@0.05", pressScale: "0.96", focusRing: FOCUS_RING })
		delete a.press
		return
	}
	// `.sheet-close:hover { color: var(--text) }`.
	if (has("icon") && n.parent?.has("sheet-close")) {
		Object.assign(a, { color: "ink-muted", hoverColor: "ink-text" })
		// `.palette-field .icon`: 18 in a sheet's field, 16 in the head of Settings.
		if (n.parent.parent?.has("palette-field")) a.width = a.height = "18"
		return
	}
	const sheet = sheetOf(n)
	if (!sheet) return
	if (n.tag === "text") {
		if (n.parent?.has("archive-empty")) a.wrap = a.centerText = "1"
		if (n.parent?.has("archive-after-choice") && !n.parent.has("selected")) a.hoverColor = "ink-text"
		return
	}
	if (sheet.has("history-panel")) {
		if (n === sheet) {
			// Keep the panel stable as a new query replaces its rows and the list scrolls.
			const width = Math.max(1, Math.min(760, w - 32))
			const height = Math.max(1, Math.min(700, h - 48))
			delete a.maxHeight
			Object.assign(a, nativeStyle({ width, height, radius: 22 }, false), {
				left: String((w - width) / 2),
				top: String((h - height) / 2),
			})
			return
		}
		for (const name of classes) apply(name)
		if (has("visit-list") || has("visit-empty") || has("visit-footer")) a.ruleTop = "ink-line"
		if (has("visit-list")) Object.assign(a, { scroll: "1", scrollMargin: "8", shrink: "1" })
		if (has("visit-open") || has("visit-page") || has("visit-profile")) a.shrink = a.clip = "1"
		if (has("visit-title") || has("visit-url")) a.clip = "1"
		if (n.tag === "button") a.focusRing = FOCUS_RING
		if (n.parent?.has("visit-header") && has("icon"))
			Object.assign(a, { color: "ink-accent", width: "22", height: "22" })
		if (n.parent?.has("visit-date") && n.tag === "input") {
			delete a.grow
			a.width = "105"
			if (n.attrs.get("aria-invalid") === "true") a.ring = "ink-accent"
		}
		if (n.parent?.has("visit-search") && n.tag === "input") {
			delete a.fill
			for (const side of SIDES) delete a["padding-" + side]
			Object.assign(a, {
				autofocus: "1",
				navigate: "1",
				size: "15",
				caret: "ink-accent",
				"padding-top": "6",
			})
		}
		return
	}
	if (n === sheet) {
		// `.palette.shortcuts`, `.palette.archive`: as tall as what they list, up to their own limit.
		delete a.height
		a.maxHeight = String(Math.max(1, Math.min(has("shortcuts") ? 640 : 600, h * 0.82 - 24)))
		return
	}
	for (const name of classes) apply(name)
	// The list gives way to the sheet's limit and scrolls, where the palette's fills a fixed panel.
	if (has("palette-results")) {
		delete a.grow
		a.shrink = "1"
	}
	if (has("shortcuts-row")) delete a.press
	// `.shortcuts-section + .shortcuts-section`: a rule and some air between two groups.
	if (has("shortcuts-section") && n.parent?.children[0] !== n)
		Object.assign(a, { "margin-top": "8", "padding-top": "1", ruleTop: "ink-line" })
	if (has("palette-heading") && n.parent?.has("shortcuts-section")) {
		delete a.height
		Object.assign(a, nativeStyle({ inset: [14, 10, 6, 10], size: 12, tracking: 0 }, false))
	}
	if (has("archive-after") || has("archive-empty")) a.ruleTop = "ink-line"
	if (has("archive-after-label")) a.shrink = "1"
	if (has("archive-after-choice")) {
		// `.archive-after-choice.selected`: the chosen one is a card, the rest only brighten.
		delete a.hover
		delete a.press
		if (has("selected")) Object.assign(a, nativeStyle({ background: "card", shadow: "card" }, false))
		else delete a.fill
		// Its label brightens under the pointer with no fill, so the button is its own hover group.
		if (!has("selected")) Object.assign(a, { color: "ink-muted", hoverGroup: "1" })
		a.focusRing = FOCUS_RING
	}
	if (has("archive-forget")) {
		// Shown on the highlighted row only, a little quiet until the pointer is on it.
		if (!n.parent?.has("highlighted")) a.opacity = "0"
		delete a.press
	}
	// `opacity: 0.78` until the pointer is on it. A glyph takes one of the theme's inks, and the muted
	// one is the text's at about that share.
	if (has("icon") && n.parent?.has("archive-forget"))
		Object.assign(a, { width: "14", height: "14", color: "ink-muted", hoverColor: "ink-text" })
	if (has("archive-row")) {
		delete a.hover
		delete a.press
	}
}
