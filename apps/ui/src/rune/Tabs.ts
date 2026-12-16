/**
 * The sidebar's tabs natively: the profile's name, the Favorites grid, the Pinned rows and their folders,
 * the live folders, the divider, New Tab and Today with its groups and splits. Each recipe is the CSS rule
 * for the same part (`web/styles.css`); `Styles.ts` compiles them with the rest.
 */
import { Option, Schema } from "effect"
import { type Hsl, hexOfHsl, rgbOf, ThemeColor } from "@bark/protocol"
import { fromOklab, toOklab } from "../oklab.ts"
import { ringOf } from "../theme.ts"
import type { ShellStyle } from "./Styles.ts"

// Arc's rows: 14 point type in a 36 point row with five points between rows.
const row: ShellStyle = { layout: "row", height: 36, radius: 17, size: 14 }
/** A row's button: its icon and name, filling the row. */
const select: ShellStyle = { layout: "row", gap: 10, expand: true, fullHeight: true, radius: 17 }
// A field sets its one line at the top of its box, 1.3 of its size tall: this much above centres it.
const LINE = (26 - 14 * 1.3) / 2
/** A name being typed in place: `.tab-name-input` and `.pinned-folder-input`. */
const field: ShellStyle = {
	expand: true,
	height: 26,
	inset: [LINE, 6, LINE, 6],
	radius: 6,
	size: 14,
	background: "palette",
	foreground: "text",
	ring: "accent",
	ringWidth: 1.5,
}
const button: ShellStyle = {
	layout: "row",
	justify: "center",
	foreground: "muted",
	hover: "hover",
	hoverForeground: "text",
}

export const tabRecipes = {
	"profile-header-row": { layout: "row", height: 34, gap: 2 },
	"profile-options": { ...button, width: 28, height: 28, radius: 8 },
	"profile-header": {
		layout: "row",
		height: 36,
		gap: 9,
		inset: [0, 8, 0, 8],
		margin: [0, 0, 2, 0],
		radius: 17,
		foreground: "muted",
		hover: "hover",
		hoverForeground: "text",
		size: 13,
		weight: 650,
		tracking: -0.14,
	},
	"profile-glyph": { foreground: "accent" },
	"private-note": { foreground: "muted", size: 11, weight: 550, tracking: 0 },
	"favorites-zone": { margin: [0, 0, 10, 0] },
	favorites: { gap: 8 },
	"favorite-select": {
		height: 47,
		radius: 17,
		// A squircle's halo, spread 5 out, squares off at the corners and shows as a box behind the ring.
		corners: "round",
		justify: "center",
		align: "center",
		background: "field",
		shadow: "field",
	},
	"favorite-rename": {
		layout: "row",
		gap: 10,
		height: 36,
		inset: [0, 6, 0, 10],
		margin: [6, 0, 0, 0],
		size: 14,
		radius: 9,
		background: "card",
		shadow: "card",
	},
	"zone-hint": { foreground: "muted", size: 11 },
	"tab-scroll": { expand: true, inset: [0, 8, 8, 8], margin: [0, -8, 0, -8] },
	tabs: { gap: 5 },
	tab: { ...row, hover: "hover" },
	"tab-select": { ...select, inset: [0, 4, 0, 10] },
	"tab-title": { expand: true },
	"tab-rename": { layout: "row", gap: 10, expand: true, height: 36, inset: [0, 6, 0, 10] },
	"tab-name-input": field,
	"tab-close": { ...button, width: 24, height: 24, margin: [0, 6, 0, 0], radius: 7.8, reveal: true },
	"tab-sound": { ...button, width: 24, height: 24, radius: 8 },
	"split-parts": { layout: "row", expand: true, fullHeight: true },
	"split-part": { layout: "row", fullHeight: true },
	"tab-group": { margin: [2, 0, 2, 0] },
	"tab-group-header": { layout: "row", height: 28, inset: [0, 4, 0, 0] },
	"tab-group-toggle": {
		layout: "row",
		gap: 8,
		expand: true,
		fullHeight: true,
		inset: [0, 10, 0, 10],
		foreground: "muted",
		size: 12,
		weight: 600,
	},
	"tab-group-dot": { width: 8, height: 8, radius: 4 },
	"tab-group-name": { expand: true },
	"tab-group-count": { foreground: "muted", weight: 500 },
	"tab-group-tabs": { inset: [0, 0, 0, 6] },
	"pinned-folder-header": { ...row, hover: "hover" },
	"pinned-folder-toggle": { ...select, inset: [0, 10, 0, 10] },
	"pinned-folder-glyph": { layout: "row", inset: [0, 10, 0, 10] },
	"pinned-folder-input": { ...field, margin: [0, 6, 0, 0] },
	"pinned-folder-children": { inset: [0, 0, 0, 14], margin: [2, 0, 0, 0] },
	"pinned-folder-empty": { layout: "row", height: 28, inset: [0, 0, 0, 10], foreground: "muted", size: 12 },
	"live-folders": { gap: 2, margin: [0, 0, 2, 0] },
	"live-folder-header": { ...row, inset: [0, 6, 0, 0], hover: "hover" },
	"live-folder-toggle": { ...select, inset: [0, 4, 0, 8], weight: 600 },
	"live-folder-name": { expand: true },
	"live-folder-count": { margin: [0, 4, 0, 0], foreground: "muted", size: 12, numeric: "tabular" },
	"live-folder-key": { ...button, width: 26, height: 26, radius: 7, press: "pressed" },
	"live-folder-spinner": { width: 12, height: 12, margin: [0, 6, 0, 0], foreground: "muted" },
	"live-folder-failed": {
		layout: "row",
		justify: "center",
		width: 16,
		height: 16,
		radius: 8,
		margin: [0, 4, 0, 0],
		size: 11,
		weight: 700,
	},
	"live-folder-items": { inset: [0, 0, 0, 12] },
	"live-folder-item-glyph": { layout: "row", justify: "center", width: 16, height: 16 },
	"live-folder-empty": { inset: [6, 10, 8, 10], foreground: "muted", size: 12 },
	divider: { layout: "row", height: 15, margin: [2, 10, 2, 10] },
	clear: {
		layout: "row",
		gap: 3,
		inset: [2, 6, 2, 6],
		radius: 5,
		foreground: "muted",
		size: 11,
		hover: "pressed",
		hoverForeground: "text",
		reveal: true,
	},
	"new-tab": {
		...row,
		gap: 10,
		inset: [0, 10, 0, 10],
		margin: [0, 0, 2, 0],
		foreground: "muted",
		hover: "hover",
		hoverForeground: "text",
		press: "pressed",
	},
	"agent-orb": { width: 16, height: 16, radius: 8 },
} satisfies Record<string, ShellStyle>

/** `.group-*`: the colour a tab group's dot and rail are drawn in. */
const GROUP = new Map([
	["group-gray", "#8a8a8a"],
	["group-blue", "#3b82f6"],
	["group-purple", "#8b5cf6"],
	["group-pink", "#ec4899"],
	["group-red", "#ef4444"],
	["group-orange", "#f97316"],
	["group-yellow", "#eab308"],
	["group-green", "#22c55e"],
	["group-cyan", "#06b6d4"],
])

type Rgba = readonly [red: number, green: number, blue: number, alpha: number]
const rgba = (hex: ThemeColor, alpha = 1): Rgba => {
	const { r, g, b } = rgbOf(hex)
	return [r / 255, g / 255, b / 255, alpha]
}
const white = (alpha: number): Rgba => [1, 1, 1, alpha]
const hex8 = (color: Rgba) =>
	"#" +
	color
		.map((channel) =>
			Math.round(Math.min(1, Math.max(0, channel)) * 255)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")
/** CSS `color-mix(in srgb, a share, b)`, which mixes with each colour's alpha counted in. */
const mix = (a: Rgba, share: number, b: Rgba): Rgba => {
	const alpha = a[3] * share + b[3] * (1 - share)
	const channel = (i: 0 | 1 | 2) =>
		alpha === 0 ? 0 : (a[i] * a[3] * share + b[i] * b[3] * (1 - share)) / alpha
	return [channel(0), channel(1), channel(2), alpha]
}
/** The colour's hue at an OKLab `lightness`, with that share of its chroma. */
const lit = ([r, g, b]: Rgba, lightness: number, chroma: number): Rgba => {
	const [, u, v] = toOklab([r, g, b])
	return [...fromOklab([lightness, u * chroma, v * chroma]), 1]
}
/**
 * What drawn over `base` shows `target`. A hover here is laid over the part's fill, where the CSS rule
 * swaps the background for another.
 */
const laidOver = (base: Rgba, target: Rgba): Rgba => {
	const alpha = 1 - (1 - target[3]) / (1 - base[3])
	if (alpha <= 0) return [0, 0, 0, 0]
	const channel = (i: 0 | 1 | 2) => (target[i] * target[3] - (1 - alpha) * base[i] * base[3]) / alpha
	return [channel(0), channel(1), channel(2), alpha]
}

/**
 * A Favorite's tile in its ring's colour: `.favorite-select:hover`, the open tile's card
 * (`.favorite.active .favorite-select`), its ring (`::before`) and the halo and shadow round it.
 */
const tilePaint = (ring: Rgba, light: boolean) => {
	const rest = white(light ? 0.46 : 0.1)
	const pressed = white(light ? 0.54 : 0.09)
	return {
		ring: hex8(ring),
		hover: hex8(laidOver(rest, mix(ring, 0.12, pressed))),
		card: hex8(light ? mix(ring, 0.06, white(0.88)) : mix(ring, 0.14, white(0.22))),
		halo: hex8([ring[0], ring[1], ring[2], 0.16]),
		shadow: hex8(mix(ring, 0.3, [0, 0, 0, 0.22])),
	}
}
type TilePaint = ReturnType<typeof tilePaint>
const decodeTint = Schema.decodeUnknownOption(ThemeColor)
const TILE_ROLES = ["ring", "hover", "card", "halo", "shadow"] as const

/**
 * The roles a Favorite with no colour of its own draws in, from the theme's accent (`.favorite`'s
 * `--ring`). They sit on the root with the other roles, so a theme edit never rewrites the tiles.
 */
export const tabPaint = (accent: Hsl, light: boolean): Record<string, string> => {
	const ink = rgba(hexOfHsl(accent))
	const paint = tilePaint(mix(ink, light ? 0.8 : 0.55, white(1)), light)
	return {
		...Object.fromEntries(TILE_ROLES.map((role) => ["favorite-" + role, paint[role]])),
		// The agent's orb: its rim's bright core and the glow round it. On a dark
		// sidebar the orb glows in the accent; on a light one it is drawn as ink in it.
		"orb-core": hex8(light ? lit(ink, 0.8, 0.95) : mix(white(1), 0.72, ink)),
		"orb-glow": hex8(light ? lit(ink, 0.78, 1) : mix(mix(white(1), 0.45, ink), 0.55, white(0))),
	}
}
const themed: TilePaint = {
	ring: "favorite-ring",
	hover: "favorite-hover",
	card: "favorite-card",
	halo: "favorite-halo",
	shadow: "favorite-shadow",
}

/** A part as `compileStyles` sees it: its own classes and those of the parts it is in. */
export interface Part {
	readonly tag: string
	readonly classes: ReadonlyArray<string>
	readonly has: (name: string) => boolean
	/** Whether its parent has the class. */
	readonly inside: (name: string) => boolean
	/** The classes of the nearest part with the class `name`, at most `levels` above it. */
	readonly closest: (name: string, levels: number) => ReadonlyArray<string> | undefined
	/** The colour of its icon, in a Favorite that has one (`Tab.tint`, as `bark-tint` carries it). */
	readonly tint: string | undefined
	/** Whether the sidebar is drawn dark on light. */
	readonly light: boolean
}
type Recipe = { -readonly [K in keyof ShellStyle]: ShellStyle[K] }
type Attributes = Record<string, string>

/** The part's own recipe, where its state or where it sits changes the rule. */
export const styleTab = ({ tag, has, inside, closest }: Part, recipe: Recipe) => {
	if (has("tab") && has("active")) {
		recipe.background = "card"
		recipe.shadow = "card"
		delete recipe.hover
	}
	if (has("favicon")) {
		recipe.width = recipe.height = 16
		recipe.radius = 4
		recipe.align = recipe.justify = "center"
		// An icon that cannot be read falls back to its letter, on the same tile.
		if (has("placeholder") || tag === "img") {
			recipe.background = "accent"
			recipe.foreground = "palette"
			recipe.size = 10
			recipe.weight = 700
		}
	}
	if (has("empty") && (has("favorites-zone") || has("pinned-zone"))) {
		recipe.height = has("favorites-zone") ? 47 : 36
		recipe.radius = 17
		recipe.align = recipe.justify = "center"
	} else if (has("favorites-zone")) {
		// It scrolls in a window too short for it, and a scroller cuts what is drawn past its edge:
		// the room is the open tile's halo and shadow, taken back from what is round the zone.
		recipe.inset = [7, 7, 10, 7]
		recipe.margin = [-7, -7, 0, -7]
	}
	if (has("tab-title") && inside("with-sound")) recipe.margin = [0, 0, 0, 26]
	if (has("tab-select") && inside("split-part")) {
		recipe.gap = 8
		recipe.inset = [0, 2, 0, 10]
		const split = closest("split-row", 3)
		if (split?.includes("active") && !closest("split-part", 1)?.includes("focused"))
			recipe.foreground = "muted"
	}
	if (has("tab-close") && inside("split-part")) {
		recipe.width = recipe.height = 20
		recipe.margin = [0, 4, 0, 0]
	}
	if (has("new-tab") && has("opening")) {
		recipe.background = "hover"
		recipe.foreground = "text"
	}
	if (has("profile-header") && inside("profile-header-row")) recipe.expand = true
	if (has("profile-header") && has("private")) {
		delete recipe.hover
		delete recipe.hoverForeground
	}
	if (has("profile-emoji") && inside("profile-header")) recipe.size = 15
	if (has("tab-title") && closest("live-folder-item", 2)?.includes("draft")) recipe.foreground = "muted"
	if (has("pinned-folder-header") && has("drop-into")) delete recipe.hover
}

/** What a recipe cannot say: the attributes the native host reads for the part. */
export const dressTab = ({ tag, classes, has, inside, closest, tint, light }: Part, attrs: Attributes) => {
	const ink = (role: string) => "ink-" + role
	if (tag === "text" && inside("tab-title")) attrs.fade = "16"
	// `.private-note`: `margin-left: auto`.
	if (has("profile-header-name") && closest("profile-header", 1)?.includes("private")) attrs.grow = "1"
	if (has("tab-group-name") || has("live-folder-name")) attrs.shrink = "1"

	const favorite = has("favorite") ? undefined : closest("favorite", 2)
	if (has("favorite")) {
		if (has("drop-before")) attrs.before = `-5 6 - 6 2 - 1 ${ink("accent")}`
		if (has("drop-after")) attrs.after = `- 6 -5 6 2 - 1 ${ink("accent")}`
		// `.favorite.driven`: an agent is acting on it.
		if (has("driven")) Object.assign(attrs, { ring: ink("accent"), ringWidth: "1.5" })
	}
	if (has("favorite-select") && favorite) {
		const paint = Option.match(decodeTint(tint), {
			onNone: () => themed,
			onSome: (color) => tilePaint(rgba(hexOfHsl(ringOf(color, light ? "Light" : "Dark"))), light),
		})
		attrs.pressScale = "0.98"
		attrs.fades = "1"
		if (favorite.includes("active")) {
			attrs.fill = paint.card
			attrs.shadows = [
				`0 0 0 2 ${paint.halo}`,
				`0 4 12 -2 ${paint.shadow}`,
				`0 1 0 0 ${light ? "#ffffffb3" : "#ffffff29"} inset`,
			].join(";")
			delete attrs.shadow
			// A static outline keeps the selected tile legible without scheduling idle frames.
			attrs.ring = paint.ring
			attrs.ringWidth = "1"
		} else attrs.hover = paint.hover
	}
	if (has("favicon") && favorite) {
		attrs.scale = "1"
		// A white icon would vanish on a light card and a black one dims on a dark one.
		if (tag === "img" && light && favorite.includes("icon-light")) attrs.invert = "0.88"
		if (tag === "img" && !light && favorite.includes("icon-dark")) attrs.invert = "1"
	}
	if (has("empty") && (has("favorites-zone") || has("pinned-zone"))) attrs.dash = `1.5 ${ink("line")} 3 3`
	if (has("favorites-zone") && !has("empty")) attrs.scroll = "1"

	if (has("tab")) {
		attrs.fades = "1"
		if (!has("split-row") && !has("live-folder-item")) attrs.hot = "1"
		if (has("drop-onto")) Object.assign(attrs, dropTarget(ink))
	}
	if (has("split-part")) {
		attrs.hot = attrs.shrink = "1"
		// `.split-part + .split-part::before`: a hairline between two of a split's tabs.
		attrs.between = `0 10 - 10 1 - 0 ${ink("line")}`
	}
	if (has("split-parts")) attrs.columns = "each"
	if (has("tab") || has("pinned-folder")) {
		if (has("drop-before")) attrs.before = `6 -2 6 - - 2 1 ${ink("accent")}`
		if (has("drop-after")) attrs.after = `6 - 6 -2 - 2 1 ${ink("accent")}`
	}
	if (has("pinned-folder-header") && has("drop-into")) Object.assign(attrs, dropTarget(ink))
	// A shut folder's open tab, drawn under its header, is there at once and not folded in.
	if (has("pinned-folder-children") && inside("pinned-folder")) attrs.still = "1"
	if (has("tab-sound")) {
		attrs.pin = "34 6 - -"
		if (!has("muted")) attrs.breathe = "0.68 1.6"
	}
	if (has("tab-close")) {
		const split = inside("split-part")
		// `.tab > .tab-close` and a split part's take no room until their row is pointed at.
		if (split || inside("tab")) attrs.collapse = split ? "2" : "4"
		if (closest("tab", split ? 3 : 1)?.includes("active")) attrs.hover = ink("text") + "@0.08"
	}
	// `.tab-group::before`: the group's colour down its side, short of the block's top and bottom.
	if (has("tab-group")) attrs.before = `0 6 - 6 3 - 1.5 ${groupColor(classes)}`
	if (has("tab-group-dot")) attrs.fill = groupColor(closest("tab-group", 3) ?? [])
	if (has("tab-agent")) attrs.justify = "center"
	// A ring of light at the orb's edge, which the web draws with a shader: its core a point wide,
	// the glow falling off to both sides, and the whole of it breathing.
	if (has("agent-orb")) {
		attrs.shadows = [
			"0 0 0 0.75 orb-core",
			"0 0 0 0.75 orb-core inset",
			"0 0 2.5 1.25 orb-glow",
			"0 0 2.5 1.25 orb-glow inset",
		].join(";")
		// A fill too faint to see keeps the glow outside the ring out of its middle.
		attrs.fill = "#ffffff01"
		attrs.breathe = "0.72 2.4"
	}
	if (has("tab-name-input") || has("pinned-folder-input"))
		Object.assign(attrs, {
			placeholderInk: ink("muted"),
			selection: ink("accent"),
			selectionInk: ink("palette"),
		})
	// `.today-zone`: as tall as its tabs, and the rest of the list's room below them to drop a tab on
	// (`flex: 1 0 auto`). Its `min-height` is on its list: a floor of its own would stand in for the tabs'
	// height, and Today would give way under a long Pinned list.
	if (has("today-zone")) Object.assign(attrs, { grow: "1", rigid: "1" })
	if (has("tabs") && inside("today-zone")) attrs.minHeight = "36"
	// `border: 1.5px solid` at 40% of the muted ink, under the arc.
	if (has("live-folder-spinner")) attrs.spinnerTrack = "0.4"
	if (has("live-folder-failed")) {
		attrs.fill = "#ef4444@0.18"
		attrs.color = "#650b0b|#ffe2df"
	}
	// `.clear`: out of the line's flow at its end, 8 past it.
	if (has("clear")) attrs.pin = "- 1.5 -8 1.5"
	if (tag === "hr" && inside("divider")) attrs.yields = "48"
	// `.pinned-folder-header:has(.pinned-folder-toggle:active)`, `.tab:not(.active):has(.tab-select:active)`:
	// what laid over the row's hover shows its pressed fill, in each scheme. The press is the button's, so
	// it stops short of a row's close button.
	const rowPressed = has("tab-select") && inside("tab") && !closest("tab", 1)?.includes("active")
	if (has("pinned-folder-toggle") || rowPressed)
		attrs.press = `${ink("pressed")}@0.48|${ink("pressed")}@0.35`
}

/** `.icon` in a part of the tab list: the glyph it draws, its size, and its ink where the rule names one. */
export const tabGlyph = ({
	has,
	inside,
	closest,
	light,
}: Part): { glyph?: string; size?: number; ink?: string } | undefined => {
	// `.close-bar`: two bars crossed, and level on a row whose button unpins it (`.removes`).
	if (has("close-morph")) return { glyph: inside("removes") ? "close-level" : "close-bars", size: 14 }
	if (inside("tab-close") || inside("tab-sound")) return { size: 14 }
	if (inside("clear")) return { size: 12 }
	if (inside("new-tab")) return { glyph: "new-tab-icon-plus" }
	if (inside("live-folder-key")) return { size: 18 }
	if (inside("live-folder-toggle")) return { size: 18, ink: "ink-accent" }
	if (inside("live-folder-item-glyph")) {
		const item = closest("live-folder-item", 3)
		if (item?.includes("draft")) return { ink: "ink-muted" }
		if (item?.includes("review")) return { ink: "ink-accent" }
		return { ink: light ? "#095322" : "#72ef90" }
	}
	if (closest("pinned-folder-header", 2)) return { ink: "ink-muted" }
	return undefined
}

/** `.tab.drop-onto` and `.pinned-folder-header.drop-into`: where a dragged tab would fold in. */
const dropTarget = (ink: (role: string) => string): Attributes => ({
	fill: ink("accent") + "@0.16",
	ring: ink("accent"),
	ringWidth: "1.5",
})

/** A tab group's colour, for its dot and the rail down its side. */
const groupColor = (classes: ReadonlyArray<string>) =>
	classes.map((name) => GROUP.get(name)).find((color) => color !== undefined) ?? "#8a8a8a"
