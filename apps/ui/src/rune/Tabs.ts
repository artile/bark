/**
 * The sidebar's tabs natively: the profile's name, the Favorites grid, the Pinned rows and their folders,
 * the live folders, the divider, New Tab and Today with its groups and splits, one recipe for each class.
 * `Styles.ts` compiles them with the rest.
 */
import { Option, Schema } from "effect"
import { type Hsl, hexOfHsl, rgbOf, ThemeColor } from "@bark/protocol"
import { fromOklab, toOklab } from "../oklab.ts"
import { ringOf } from "../theme.ts"
import type { ShellStyle } from "./Styles.ts"
import { numberRow } from "./Wire.ts"

// Arc's rows: 14 point type in a 36 point row, 17 round, with 5 points between rows.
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
	"profile-header": {
		layout: "row",
		height: 36,
		margin: [0, 0, 2, 0],
		radius: 17,
		foreground: "muted",
		hover: "hover",
		hoverForeground: "text",
		size: 13,
		weight: 650,
		tracking: -0.14,
	},
	"profile-header-toggle": {
		layout: "row",
		gap: 9,
		expand: true,
		fullHeight: true,
		inset: [0, 4, 0, 8],
		radius: 17,
	},
	"profile-header-more": {
		...button,
		width: 24,
		height: 24,
		margin: [0, 6, 0, 0],
		radius: 7,
		press: "pressed",
		reveal: true,
	},
	"profile-glyph": { foreground: "accent" },
	// First in the header and always shown, as Arc's space name has it.
	"profile-chevron": { layout: "row", justify: "center", width: 16, margin: [0, 2, 0, 2] },
	"private-note": { foreground: "muted", size: 11, weight: 550, tracking: 0 },
	"favorites-zone": { margin: [0, 0, 10, 0] },
	favorites: { gap: 8 },
	// Arc's tiles: four 53 point tiles 47 tall and 17 round, 8 apart in a 252 point sidebar.
	"favorite-select": {
		height: 47,
		radius: 17,
		// A squircle's halo squares off at the corners and shows as a box behind the ring.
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
	// The tab a drag carries, lifted off the sidebar: the open row's card, which becomes a Favorite's
	// tile over Favorites (`.drag-ghost-tile`). The host keeps it on the pointer (`drag.rs`).
	"drag-ghost": {
		layout: "row",
		gap: 10,
		height: 36,
		inset: [0, 10, 0, 10],
		radius: 17,
		size: 14,
		background: "card",
		shadow: "card",
		foreground: "text",
	},
	// The room the grid makes for a tab carried over it: an empty tile, as tall as the rest.
	"favorite-gap": { height: 47, radius: 17 },
	"drag-ghost-count": {
		layout: "row",
		justify: "center",
		height: 18,
		inset: [0, 6, 0, 6],
		radius: 9,
		background: "accent",
		foreground: "palette",
		size: 11,
		weight: 700,
		numeric: "tabular",
	},
	"tab-scroll": { expand: true, inset: [0, 8, 8, 8], margin: [0, -8, 0, -8] },
	tabs: { gap: 5 },
	tab: { ...row, hover: "hover" },
	"tab-select": { ...select, inset: [0, 4, 0, 10] },
	"tab-title": { expand: true },
	// Arc's away row: the icon, 4 points, a 4 by 15 slash, 5 points, then the title. The icon and slash
	// are one button, the way back to the pinned page, filled under the pointer.
	"tab-home": { layout: "row", gap: 4, fullHeight: true, inset: [0, 0, 0, 10], radius: 17, hover: "hover" },
	"tab-text": { layout: "column", expand: true, gap: 1 },
	"tab-subtitle": { foreground: "muted", size: 11 },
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
		margin: [0, 0, 5, 0],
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
	if (has("drag-ghost-tile")) {
		recipe.height = 47
		recipe.radius = 17
		recipe.inset = [0, 0, 0, 0]
		recipe.align = recipe.justify = "center"
	}
	if (has("tab-select") && has("away")) recipe.inset = [0, 4, 0, 5]
	// The speaker sits between the icon and the title, which keeps its place as the speaker comes and goes.
	if (has("tab-title") && inside("with-sound")) recipe.margin = [0, 0, 0, 26]
	// A glyph is drawn square: the 4-point slash sits in the middle of 15, the rest given back.
	if (has("icon-slash")) recipe.margin = [0, -5.5, 0, -5.5]
	// Over "Back to Pinned URL" the title takes its own line's height, not the column's.
	if (has("tab-title") && inside("tab-text")) delete recipe.expand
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
	// While ⌘T's bar is open the New Tab row is the open one: the selected tab's fill, shadow and ink.
	if (has("new-tab") && has("opening")) {
		recipe.background = "card"
		recipe.shadow = "card"
		recipe.foreground = "text"
		delete recipe.hover
	}
	if (has("profile-header") && has("private")) {
		recipe.gap = 9
		recipe.inset = [0, 8, 0, 8]
		delete recipe.hover
		delete recipe.hoverForeground
	}
	if (has("profile-emoji") && closest("profile-header", 2) !== undefined) recipe.size = 15
	// Arc's band for a tab held over a collapsed space name: the header's 36 points, across the whole
	// sidebar with square corners, lighter than the sidebar (RE § "A tab dropped on a space's collapsed name").
	if (has("profile-header") && has("drop-pin")) {
		recipe.height = 36
		recipe.radius = 0
		recipe.margin = [-2, -8, 0, -8]
		recipe.inset = [0, 8, 0, 8]
		recipe.background = "card"
		delete recipe.hover
	}
	if (has("tab-title") && closest("live-folder-item", 2)?.includes("draft")) recipe.foreground = "muted"
	if (has("pinned-folder-header") && has("drop-into")) delete recipe.hover
}

/** What a recipe cannot say: the attributes the native host reads for the part. */
export const dressTab = ({ tag, classes, has, inside, closest, tint, light }: Part, attrs: Attributes) => {
	const ink = (role: string) => "ink-" + role
	if (tag === "text" && inside("tab-title")) attrs.fade = "16"
	// A folder's header says where it is when the pointer comes onto it, for its preview to open beside.
	if (has("pinned-folder-header")) attrs.anchor = "1"
	// The name takes the room: the private note (`margin-left: auto`) sits at the end.
	if (has("profile-header-name")) attrs.grow = "1"
	// The header is a row the pointer and keyboard light, showing its options button on hover.
	// At rest its name is Arc's quiet ink, the text's at 45%, and the text's own under the pointer.
	if (has("profile-header") && !has("private")) {
		Object.assign(attrs, { hot: "1", hoverGroup: "1", color: ink("text") + "@0.45" })
	}
	// The toggle button says where the name is for keyboard rename (F2 / ⌘Return).
	if (has("profile-header-toggle")) attrs.anchor = "1"
	// The ⋯ button takes no room until the header is pointed at, and anchors the profile menu where it sits.
	if (has("profile-header-more")) Object.assign(attrs, { anchor: "1", collapse: "4" })
	if (has("tab-group-name") || has("live-folder-name")) attrs.shrink = "1"

	// The open row of the profile on screen, and the list that shows it: when another row becomes
	// the open one the list scrolls just far enough to show it (`reveal.rs`). One row is: not the
	// copy a shut folder keeps folded away (the row under its header is the one shown), nor a live
	// folder's item for the same page. Folders nest without end, so the pane is looked for far up.
	// The mark's value is the tab's, which the host fills in (`Host.ts`). Only a tab's row or New Tab's
	// asks how far up its pane is, which a long list's every part would otherwise.
	const shown = () =>
		closest("profile-pane", 256)?.includes("active") === true &&
		!has("live-folder-item") &&
		closest("folded", 256) === undefined
	if (((has("tab") && has("active")) || (has("new-tab") && has("opening"))) && shown()) attrs.follow = "1"
	// A tab a link opened behind the page: its row comes into view too, the open row staying open.
	else if (has("tab") && has("behind") && shown()) attrs.followBehind = "1"
	if (has("tab-scroll") && closest("profile-pane", 1)?.includes("active")) attrs.followList = "1"

	const favorite = has("favorite") ? undefined : closest("favorite", 2)
	if (has("favorite")) {
		if (has("drop-before"))
			attrs.before = numberRow("before", [-5, 6, null, 6, 2, null, 1], ink("accent"))
		if (has("drop-after")) attrs.after = numberRow("after", [null, 6, -5, 6, 2, null, 1], ink("accent"))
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
			// Arc's open tile is still: a thin outline in its icon's colour, and no moving metal to draw.
			attrs.ring = paint.ring
			attrs.ringWidth = "1"
		} else attrs.hover = paint.hover
	}
	if (has("favicon") && favorite) {
		// The open tile's icon stays the size of the others, as Arc's does.
		attrs.scale = "1"
		// A white icon would vanish on a light card and a black one dims on a dark one.
		if (tag === "img" && light && favorite.includes("icon-light")) attrs.invert = "0.88"
		if (tag === "img" && !light && favorite.includes("icon-dark")) attrs.invert = "1"
	}
	if (has("empty") && (has("favorites-zone") || has("pinned-zone"))) attrs.dash = `1.5 ${ink("line")} 3 3`
	if (has("favorites-zone") && !has("empty")) attrs.scroll = "1"
	if (has("favorite-gap")) attrs.dash = `1.5 ${ink("line")} 3 3`

	// A tab a drag carries stays in its place faded, its card on the pointer (`.lifted`).
	if ((has("tab") || has("favorite") || has("split-part")) && has("lifted")) attrs.opacity = "0.35"
	if (has("tab")) {
		attrs.fades = "1"
		if (!has("split-row") && !has("live-folder-item")) attrs.hot = "1"
		if (has("drop-onto")) Object.assign(attrs, dropTarget(ink))
		// `.tab.picked`: one of the rows picked with ⌘/⇧-click, lit short of the open one's card.
		else if (has("picked") && !has("active")) attrs.fill = ink("accent") + "@0.12"
	}
	if (has("split-part")) {
		attrs.hot = attrs.shrink = "1"
		// `.split-part + .split-part::before`: a hairline between two of a split's tabs.
		attrs.between = numberRow("between", [0, 10, null, 10, 1, null, 0], ink("line"))
	}
	if (has("split-parts")) attrs.columns = "each"
	if (has("tab") || has("pinned-folder")) {
		if (has("drop-before"))
			attrs.before = numberRow("before", [6, -2, 6, null, null, 2, 1], ink("accent"))
		if (has("drop-after")) attrs.after = numberRow("after", [6, null, 6, -2, null, 2, 1], ink("accent"))
	}
	if (has("pinned-folder-header") && has("drop-into")) Object.assign(attrs, dropTarget(ink))
	// A shut folder's open tab, drawn under its header, is there at once and not folded in.
	if (has("pinned-folder-children") && inside("pinned-folder")) attrs.still = "1"
	// `.tab > .tab-sound`: out of the row's flow, beside the icon, so muting never moves the title.
	if (has("tab-sound") && inside("tab")) {
		attrs.pin = numberRow("pin", [34, 6, null, null])
		if (!has("muted")) attrs.breathe = "0.68 1.6"
	}
	if (has("tab-close")) {
		const split = inside("split-part")
		// `.tab > .tab-close` and a split part's take no room until their row is pointed at.
		if (split || inside("tab")) attrs.collapse = split ? "2" : "4"
		if (closest("tab", split ? 3 : 1)?.includes("active")) attrs.hover = ink("text") + "@0.08"
	}
	// `.tab-group::before`: the group's colour down its side, short of the block's top and bottom.
	if (has("tab-group"))
		attrs.before = numberRow("before", [0, 6, null, 6, 3, null, 1.5], groupColor(classes))
	if (has("tab-group-dot")) attrs.fill = groupColor(closest("tab-group", 3) ?? [])
	if (has("tab-agent")) attrs.justify = "center"
	// Under the pointer the way back shows the pinned page's icon alone; the slash keeps its room, so the
	// title stays put.
	if (has("icon-slash")) attrs.opacity = closest("tab-home", 1)?.includes("hovered") ? "0" : "0.3"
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
	if (has("clear")) attrs.pin = numberRow("pin", [null, 1.5, -8, 1.5])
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
	// `.close-bar`: two bars crossed, and level on a row whose button keeps it pinned (`.keeps`).
	if (has("close-morph")) return { glyph: inside("keeps") ? "close-level" : "close-bars", size: 14 }
	// Arc's `TabCellSlash`: the text's ink at 30% (the part's opacity), black on light and white on dark.
	if (has("icon-slash")) return { size: 15, ink: "ink-text" }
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
	if (inside("profile-chevron")) return { size: 14, ink: "ink-text@0.45" }
	if (inside("profile-header-more")) return { size: 15 }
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
