import { Option, Schema } from "effect"
import { resolveStyle, Style, type Color } from "@bark/mod-ui/style"
import {
	type Backdrop,
	type BrowserState,
	FLOATING_EDGE,
	FLOATING_MARGIN,
	FLOATING_RADIUS,
	floatingKeep,
	hexOfHsl,
	SIDEBAR_WIDTH,
	CONTENT_INSET,
	TOP_BAR_HEIGHT,
} from "@bark/protocol"
import { activeTab } from "../tabs.ts"
import { sidebarFavoritesColumns, sidebarFavoriteWidth } from "../favorites-grid.ts"
import {
	shownTheme,
	shownWindowOpacity,
	themeTokens,
	blendedColors,
	grainOpacity,
	averageColor,
	windowVeil,
	menuSurfaceOf,
	sidebarColors,
	WINDOW_BUTTON_FILLS,
	EXTENSION_BADGE_FILL,
} from "../theme.ts"
import { isLight } from "../top-bar.ts"
import { luminanceOf } from "../contrast.ts"
import { mixOklab, mixSrgb } from "./mix.ts"
import { sitePaint, siteTurn, themedSitePaint } from "../site-paint.ts"
import { dressTab, styleTab, tabGlyph, tabPaint, tabRecipes } from "./Tabs.ts"
import { dressFoot, footContext, footRecipes, styleFoot } from "./Foot.ts"
import { dressPage, pageRecipes, stylePage } from "./Page.ts"
import type { Part as TabPart } from "./Tabs.ts"
import type { Part as FootPart } from "./Foot.ts"
import { always, cascade, type Part, rule, type Rule, selector } from "./rules.ts"
import { numberRow } from "./Wire.ts"
import { PART, STATES, statesOf } from "../part.ts"

type Insets = readonly [top: number, right: number, bottom: number, left: number]
/**
 * Roles only the shell paints, from the web's fixed tokens: the dim behind a sheet (`--palette-dim`),
 * the popover and menu surface (`--site-surface-*`, a gradient) and the tiles and wells on it
 * (`--site-tile`, `--site-well`). On that surface: a raised key (`--site-button`), what is switched
 * on and the glyph on it (`--site-on`, `--site-on-glyph`), what is refused (`--site-blocked`), the
 * hairline between rows (`--site-arrow-line`) and a button's label under it (`--site-tip`). They stay
 * out of the portable mod vocabulary.
 */
type ShellRole =
	| "scrim"
	| "sheet"
	| "tile"
	| "tile-hover"
	| "well"
	| "well-hover"
	| "raised"
	| "raised-hover"
	| "on"
	| "on-glyph"
	| "blocked"
	| "rule"
	| "tip"
	| "tip-text"
/**
 * The web's shadow tokens: `card` (`--card-shadow`, a raised row), `field` (`--field-shadow`, an edge
 * and a sheen with no drop), `page` (`--page-shadow`), `palette` (`--palette-shadow`, sheets in the
 * palette colour) and `site` (`--site-shadow` with its rim and edge, popovers and menus). On the
 * site surface: `key` (a raised key of the site controls' top row), `button` (a prompt's answer),
 * `bar` (the find bar, which floats lower), `tip` (a key's label) and `knob` (a switch's thumb).
 * `new-menu` is the plus menu's own (`.new-menu`), the same in both schemes.
 */
type Elevation =
	| "card"
	| "field"
	| "page"
	| "palette"
	| "site"
	| "key"
	| "button"
	| "bar"
	| "tip"
	| "knob"
	| "new-menu"
export interface ShellStyle extends Omit<Style, "background" | "foreground"> {
	background?: Color | ShellRole
	foreground?: Color | ShellRole
	inset?: Insets
	margin?: Insets
	align?: "stretch" | "center"
	justify?: "center" | "end" | "between"
	hover?: Color | ShellRole
	press?: Color | ShellRole
	/** The ink under the pointer, as `:hover { color }`: it reaches the text and glyphs that inherit it. */
	hoverForeground?: Color | ShellRole
	/** A radius for each corner, from the top left clockwise, where they differ. */
	radii?: readonly [number, number, number, number]
	/** `round` keeps circular arcs (CSS `corner-shape: round`), to sit flush with a page's own corners. */
	corners?: "round"
	/** `true` is `card`. */
	shadow?: boolean | Elevation
	/** A hairline just inside the box, as CSS `box-shadow: inset 0 0 0 0.5px` draws one. */
	ring?: Color | ShellRole
	/** Its width in points, 0.5 unless set (1.5 for the web's selection rings). */
	ringWidth?: number
	/** Exact type from the web rule, over the `font` token: points, weight, points of tracking. */
	size?: number
	weight?: number
	tracking?: number
	/** Line height as a multiple of the size (the web root's is 1.3). */
	leading?: number
	/** `tabular` keeps digits one width, for counts and shortcuts that change in place. */
	numeric?: "tabular"
	reveal?: boolean
	windowDrag?: boolean
	fullHeight?: boolean
}
/** What a part hands down to the text and glyphs inside it, as CSS inherits `color` and `font`. */
export const INHERITED = ["color", "size", "weight", "tracking", "leading", "numeric"] as const
const tool: ShellStyle = {
	layout: "row",
	width: 28,
	height: 28,
	justify: "center",
	radius: 7,
	foreground: "muted",
	hover: "hover",
	press: "pressed",
}
const strip: ShellStyle = { layout: "row", gap: 2 }

const recipes = new Map<string, ShellStyle>(
	Object.entries({
		// The mod chrome, from the `.sidebar-mod` and `.mod-*` rules. Each part's own `styled`
		// values (the card's fill, the header's type) arrive inline and are not repeated here.
		"sidebar-mod": { margin: [2, 0, 6, 0] },
		"mod-header": { inset: [0, 2, 0, 6] },
		"mod-row": { inset: [4, 6, 4, 6], radius: 7, size: 13, leading: 18 / 13, numeric: "tabular" },
		"mod-pending": { foreground: "muted" },
		"mod-provider": {
			layout: "row",
			height: 36,
			gap: 9,
			inset: [0, 10, 0, 10],
			margin: [2, 0, 6, 0],
			radius: 10,
			foreground: "text",
			background: "key",
			hover: "hover",
			size: 13,
			weight: 550,
		},
		"mod-strip": { ...strip, gap: 4 },
		"mod-compact": { layout: "row", height: 28, background: "key", radius: 7 },
		"mod-expand": {
			layout: "row",
			height: 26,
			inset: [0, 3, 0, 3],
			radius: 6,
			justify: "center",
			foreground: "muted",
			hover: "hover",
		},
		"mod-titlebar": {
			layout: "row",
			height: 44,
			inset: [0, 14, 0, 84],
			size: 12,
			weight: 600,
			windowDrag: true,
		},
		overlay: { foreground: "text" },
		"little-arc": { foreground: "text" },
		"mod-window": { foreground: "text" },
		app: { layout: "row", align: "stretch", foreground: "text" },
		// `.sidebar`: its own edges move the window, as its title bar does. What is in it does not.
		sidebar: { inset: [0, 8, 6, 8], windowDrag: true },
		titlebar: { ...strip, height: 44, inset: [6, 0, 0, 0], windowDrag: true },
		"traffic-lights": { width: 70 },
		"window-buttons": { layout: "row", height: 14, gap: 6, inset: [0, 0, 0, 10] },
		"window-button": { width: 14, height: 14, radius: 7 },
		spacer: { expand: true },
		"icon-button": { ...tool, hoverForeground: "text" },
		"address-button": { ...tool, radius: 8, hoverForeground: "text" },
		"extension-action": {
			layout: "row",
			width: 28,
			height: 28,
			justify: "center",
			radius: 4,
			hover: "pressed",
		},
		// It reaches 10 under the page's rounded top corners, so they show the bar and not the window.
		"top-bar": {
			...strip,
			foreground: "text",
			height: TOP_BAR_HEIGHT + 10,
			windowDrag: true,
			radii: [10, 10, 0, 0],
			corners: "round",
		},
		"top-bar-end": strip,
		extensions: { layout: "row", gap: 5 },
		"address-actions": strip,
		"address-site": { layout: "row", expand: true, fullHeight: true, inset: [0, 8, 0, 8] },
		"address-placeholder": { foreground: "muted" },
		"address-title": { foreground: "muted" },
		"address-path": { foreground: "muted" },
		"address-not-secure": {
			layout: "row",
			gap: 3,
			height: 18,
			inset: [0, 6, 0, 4],
			margin: [0, 6, 0, 0],
			radius: 5,
			size: 11,
			weight: 650,
		},
		"profile-viewport": { expand: true, margin: [0, -8, 0, -8] },
		"profile-track": { expand: true },
		"profile-pane": { expand: true, inset: [6, 8, 0, 8] },
		// The profile's name, its Favorites, and the tab list with its folders, groups and splits.
		...tabRecipes,
		// The sidebar's foot (`Foot.ts`) and what Bark draws where a page goes (`Page.ts`).
		...footRecipes,
		...pageRecipes,
		content: { expand: true },
	} satisfies Record<string, ShellStyle>),
)
/**
 * An extension's badge (`.extension-badge`): what its button says over the tab, over the corner of its 16 point
 * picture (`.extension-action img`), on the colour the extension gave it.
 */
const EXTENSION_BADGE = {
	absolute: "1",
	left: "12",
	top: "15",
	height: "11",
	minWidth: "11",
	"padding-left": "2",
	"padding-right": "2",
	radius: "3",
	size: "9",
	weight: "700",
	color: "#ffffff",
	axis: "row",
	align: "center",
	justify: "center",
	inert: "1",
} satisfies Readonly<Record<string, string>>
type Paint = Record<Color, string>
const shellRoles: ReadonlySet<string> = new Set<ShellRole>([
	"scrim",
	"sheet",
	"tile",
	"tile-hover",
	"well",
	"well-hover",
	"raised",
	"raised-hover",
	"on",
	"on-glyph",
	"blocked",
	"rule",
	"tip",
	"tip-text",
])
const isShellRole = (name: Color | ShellRole): name is ShellRole => shellRoles.has(name)
type Attributes = Record<string, string>
const transparent = (color: string, alpha: number) =>
	color +
	Math.round(alpha * 255)
		.toString(16)
		.padStart(2, "0")
const palette = (tokens: ReturnType<typeof themeTokens>): Paint => {
	const { light } = tokens
	const text = hexOfHsl(tokens.text)
	return {
		text,
		muted: transparent(text, light ? 0.8 : 0.9),
		accent: hexOfHsl(tokens.accent),
		palette: hexOfHsl(tokens.palette),
		line: transparent(text, 0.12),
		field: transparent("#ffffff", light ? 0.46 : 0.1),
		card: transparent("#ffffff", light ? 0.84 : 0.11),
		key: light ? transparent(text, 0.07) : transparent("#ffffff", 0.1),
		hover: transparent("#ffffff", light ? 0.38 : 0.06),
		pressed: transparent("#ffffff", light ? 0.54 : 0.09),
	}
}

// Keep the public mod vocabulary portable. Translate the shell's extra interaction and edge
// geometry alongside it, using the same units, fonts and symbolic colors as styled() in mods.
export const nativeStyle = (style: ShellStyle, bar: boolean): Attributes => {
	const {
		inset,
		margin,
		align,
		justify,
		hover,
		press,
		hoverForeground,
		radii,
		corners,
		shadow,
		ring,
		ringWidth,
		size,
		weight,
		tracking,
		leading,
		numeric,
		reveal,
		windowDrag,
		fullHeight,
		background,
		foreground,
		...portable
	} = style
	const { font, layout, gap, padding, radius, width, height, expand } = resolveStyle(portable)
	const out: Attributes = {}
	const role = (name: Color | ShellRole) => (isShellRole(name) ? name : (bar ? "bar-" : "ink-") + name)
	const set = (name: string, value: string | number | undefined) => {
		if (value !== undefined) out[name] = String(value)
	}
	set("axis", layout)
	set("align", align ?? (layout === "row" ? "center" : undefined))
	set("justify", justify)
	set("size", size ?? font?.size)
	set("weight", weight ?? font?.weight)
	set("tracking", tracking ?? font?.tracking)
	set("leading", leading)
	set("numeric", numeric)
	set("fill", background && role(background))
	if (background === "sheet") out.fillEnd = "sheet-end"
	set("color", foreground && role(foreground))
	set("hover", hover && role(hover))
	set("press", press && role(press))
	set("hoverColor", hoverForeground && role(hoverForeground))
	set("radii", radii && numberRow("radii", radii))
	set("corners", corners)
	set("width", width)
	set("height", fullHeight ? "100%" : height)
	set("gap", gap)
	set("radius", radius)
	if (expand) out.grow = "1"
	if (windowDrag) out.drag = "drag"
	if (reveal) out.reveal = "1"
	if (shadow) out.shadow = shadow === true ? "card" : shadow
	// `color-scheme: var(--bar-scheme)`: on a page's colour a shadow is the page's scheme's, not the theme's.
	if (shadow && bar) out.shadowScheme = "bar-scheme"
	set("ring", ring && role(ring))
	set("ringWidth", ringWidth)
	for (const [i, side] of ["top", "right", "bottom", "left"].entries()) {
		const pad = inset?.[i] ?? padding
		if (pad) set("padding-" + side, pad)
		if (margin?.[i]) set("margin-" + side, margin[i])
	}
	return out
}

interface Element {
	readonly tag: string
	readonly attrs: ReadonlyMap<string, string>
}
interface Computed {
	/** Its tag, which a rule for the parts in it reads (`button > text`). The root has none. */
	tag?: string
	/** The part it is (`part.ts`), if a component declared one. */
	part?: string
	attrs: Attributes
	classes: string[]
	bar: boolean
	/** The text properties this part took from its parent, not from a recipe of its own. */
	inherited: readonly string[]
	/** The part it is in. */
	up?: Computed
	/** The colours it is painted in when they are its own (`bark-tint`), or those of the part it is in. */
	tint?: string
}
// Resize patches only touch the width-dependent boxes. Descent through tab rows would make
// every pointer move proportional to the number of open tabs.
export const sidebarGeometry = (
	classes: readonly string[],
	attrs: Attributes,
	width = SIDEBAR_WIDTH,
	children = 0,
) => {
	if (classes.includes("sidebar")) attrs.width = String(width)
	else if (classes.includes("top-bar")) attrs.left ??= String(width)
	else if (classes.includes("sidebar-edge")) attrs.left = String(width - 6)
	else if (classes.includes("edge-slack")) attrs.width = String(floatingKeep(width))
	else if (classes.includes("spaces")) attrs.room = String(Math.max(0, width - 112))
	// As many columns as keep a tile 47 wide, then as few as keep the rows even (`favorites-grid.ts`).
	else if (classes.includes("favorites"))
		attrs.columns = String(sidebarFavoritesColumns(children, Number(attrs.columnsAt ?? width)))
	// The tab a drag carries is a row as wide as the sidebar's, or a tile as wide as the grid's would be
	// with it in.
	else if (classes.includes("drag-ghost"))
		attrs.width = String(
			classes.includes("drag-ghost-tile")
				? sidebarFavoriteWidth(Number(attrs.favorites ?? 1), width)
				: Math.max(0, width - 16),
		)
	else return false
	return true
}
export const styleEnvironment = (browser: BrowserState | null) => {
	const hidden = browser?.sidebarVisible === false
	return {
		hidden,
		square: browser?.pageSquare === true,
		top: browser?.addressBar === "TopBar",
		lights: hidden && browser?.windowButtons === "System",
		light: shownTheme(browser).backdrop.scheme === "Light",
	}
}
export const paintEnvironment = (browser: BrowserState | null) => ({
	backdrop: shownTheme(browser).backdrop,
	origin: shownTheme(browser).theme.origin,
	page: browser?.addressBar === "TopBar" ? activeTab(browser)?.color : null,
	opacity: shownWindowOpacity(browser),
})

// A picker preview needs only the gradient. Building text and toolbar roles
// for every swatch also runs the accent contrast search for each of them.
export const backdropPaint = (backdrop: Backdrop, colors = blendedColors(backdrop)) => {
	const attrs: Attributes = {}
	attrs.scheme = backdrop.scheme === "Light" ? "light" : "dark"
	if (colors[0]) {
		attrs.fill = colors[0]
		attrs.end = colors.at(-1) ?? colors[0]
	}
	if (colors.length === 3 && colors[1]) attrs.middle = colors[1]
	return attrs
}

type ThemePaintInputs = Omit<ReturnType<typeof paintEnvironment>, "opacity" | "origin"> & {
	readonly opacity?: number
	readonly origin?: string
}

/**
 * Arc's own indigo dark swatch (`#191724` at 0.85, which its importer gives a dark space) as Arc draws
 * it, measured on its sidebar: the gradient's two ends, the text and the washes over them.
 */
const isArcIndigo = (backdrop: ThemePaintInputs["backdrop"], origin: string | undefined) =>
	origin === "Arc" &&
	backdrop.scheme === "Dark" &&
	backdrop.colors.length === 1 &&
	backdrop.colors[0] === "#191724" &&
	backdrop.intensity === 0.85
const ARC_INDIGO = {
	fill: "#0e0e20",
	end: "#150e20",
	text: "#dedfff",
	hover: "#ffffff1a",
	pressed: "#ffffff30",
}

// One table on the root. Dragging a theme handle must never rewrite all the rows.
export const themePaint = ({ backdrop, page, opacity = 1, origin }: ThemePaintInputs) => {
	const tokens = themeTokens(backdrop)
	const indigo = isArcIndigo(backdrop, origin)
	const theme = palette(tokens)
	// The bar keeps the theme's own ink: only the sidebar is drawn as Arc draws it.
	const bar = { ...theme }
	const ink = indigo
		? { ...theme, text: ARC_INDIGO.text, hover: ARC_INDIGO.hover, pressed: ARC_INDIGO.pressed }
		: theme
	if (page) {
		const light = isLight(page)
		const extreme = light ? luminanceOf(page) > 0.62 : luminanceOf(page) < 0.045
		const solid = light ? "#000000" : "#ffffff"
		const wash = extreme ? solid : light ? "#ffffff" : "#000000"
		bar.text = extreme ? transparent(solid, 0.88) : solid
		bar.muted = extreme ? transparent(solid, 0.8) : solid
		bar.hover = transparent(wash, 0.08)
		bar.pressed = transparent(wash, 0.14)
		bar.accent = bar.text
		bar.card = bar.pressed
	} else if (tokens.light) {
		// With no page colour known the bar and the start page are the white `surface`, on which the
		// sidebar's white washes vanish: the start page's field, its keys and every hover with them. They
		// take the ink's, as a near-white page's bar does.
		bar.hover = transparent("#000000", 0.05)
		bar.pressed = transparent("#000000", 0.09)
	}
	const attrs = backdropPaint(backdrop, tokens.colors)
	if (indigo) Object.assign(attrs, { fill: ARC_INDIGO.fill, end: ARC_INDIGO.end })
	for (const [role, value] of Object.entries(ink)) attrs["ink-" + role] = value
	for (const [role, value] of Object.entries(bar)) attrs["bar-" + role] = value
	// `--bar-scheme`: a bar on a page of the other scheme takes the page's, and what is raised on
	// it casts that scheme's shadow.
	const barLight = page ? isLight(page) : tokens.light
	attrs["bar-scheme"] = barLight ? "light" : "dark"
	// `.address-not-secure`: `--site-blocked` and a tenth of it in the paper, in the scheme of what
	// it sits on.
	for (const [on, light] of [
		["ink", tokens.light],
		["bar", barLight],
	] as const) {
		const warning = sitePaint(light).blocked
		attrs[on + "-warning"] = warning
		attrs[on + "-warning-wash"] = mixSrgb(warning, 0.1, light ? "#ffffff" : "#000000")
	}
	// `--shine`: the light the sidebar's address catches while its page loads.
	attrs["ink-shine"] = tokens.light ? mixSrgb(ink.accent, 0.6, "#ffffff") : "#ffffff"
	// `.window-button:disabled`: a drawn window button with nothing to do.
	attrs["window-idle"] = tokens.light ? "#0000001f" : "#ffffff2e"
	// Settings ▸ Appearance ▸ Window opacity: the window draws its theme this strongly, over the desktop
	// (`windowOpacity`), and the sidebar shields its text with a veil of the scheme's paper (`--veil`).
	attrs.windowOpacity = String(opacity)
	attrs["window-veil"] = transparent(
		tokens.light ? "#ffffff" : "#000000",
		windowVeil(backdrop.scheme, opacity),
	)
	attrs.surface = page ?? (tokens.light ? "#ffffff" : "#1c1c1e")
	// `--backdrop-solid`, and a card on it (`.media-player`): opaque, so what lies behind a card that
	// covers another does not show through it.
	attrs.solid = averageColor(tokens.colors)
	attrs["card-solid"] = mixSrgb("#ffffff", tokens.light ? 0.84 : 0.11, attrs.solid)
	// The site surface (`--site-*`) in the theme's colour, its edges and shadows too: Rune's elevations
	// (`paint.rs`) read them from here.
	Object.assign(attrs, themedSitePaint(tokens.light, attrs.solid))
	// `--cedar` and `--amber`, Bark's own mark (Settings' and About's), turned to the theme's hue as the
	// site surface is, and the deep cedar of its shadow.
	const turn = siteTurn(tokens.light, attrs.solid)
	attrs.cedar = turn("#c2542d")
	attrs.amber = turn("#f2a541")
	attrs["cedar-deep"] = turn("#78280a")
	attrs.focus = ink.accent
	// `--new-menu-surface` and `--new-menu-hover`: the plus menu's dark card, tinted by the accent,
	// and a row of it under the pointer and pressed (`.new-menu-row:active`). The card is always
	// `MENU_STEP` darker than the sidebar it opens over, however deep the theme is.
	attrs["new-menu"] = menuSurfaceOf(
		mixOklab(ink.accent, 0.16, "#120707"),
		sidebarColors(tokens.colors, backdrop.scheme, opacity),
	)
	attrs["new-menu-hover"] = mixSrgb(ink.accent, 0.18, "#392c28")
	attrs["new-menu-press"] = mixSrgb(attrs["new-menu-hover"], 0.92, "#ffffff")
	Object.assign(attrs, tabPaint(tokens.accent, tokens.light))
	attrs.grain = String(grainOpacity(backdrop.grain))
	return attrs
}

const decodeStyle = Schema.decodeUnknownOption(Schema.fromJsonString(Style))

type Recipe = { -readonly [K in keyof ShellStyle]: ShellStyle[K] }
/** What the whole window's styles depend on: where the address is, and whether the page is square. */
interface StyleEnvironment {
	readonly top: boolean
	readonly hidden: boolean
	readonly lights: boolean
	readonly square: boolean
	/** The page's inset from the window's edges: none when it is square (`pageSquare`). */
	readonly inset: number
}
/** A part as the main window's rules see it (`Part` in `rules.ts`, and the tab list's, foot's and page's). */
interface StylePart extends Part, TabPart, FootPart {
	readonly classes: string[]
	readonly el: Element
	/** Whether it is on the page's colour (the top bar, the start page), which has roles of its own. */
	readonly bar: boolean
	readonly env: StyleEnvironment
}
const top = (part: StylePart) => part.env.top
const sidebar = (part: StylePart) => !part.env.top
const square = (part: StylePart) => part.env.square
/** `rule` for the main window: what a part's recipe says, before it is turned to attributes. */
const recipe = rule<StylePart, Recipe>
/** `rule` for the main window: what a part's attributes say. */
const dress = rule<StylePart, Attributes>
/** A step of the recipe, or of the attributes, worked out elsewhere (the tab list's, foot's, page's). */
const everyRecipe = always<StylePart, Recipe>
const everyDress = always<StylePart, Attributes>

const TOP_ADDRESS: ShellStyle = {
	...strip,
	expand: true,
	height: 28,
	margin: [0, 0, 0, 6],
	inset: [0, 3, 0, 0],
	radius: 8,
	hover: "hover",
}
// Arc's address in the sidebar: a row as tall as a tab's, as round, and 8 above Favorites' tiles.
const SIDEBAR_ADDRESS: ShellStyle = {
	...strip,
	height: 36,
	margin: [0, 0, 2, 0],
	inset: [0, 5, 0, 0],
	radius: 17,
	background: "field",
	shadow: "field",
	hover: "pressed",
}

/** What a part's recipe says beyond its classes' own: where it is and what state it is in. */
const RECIPES: ReadonlyArray<Rule<StylePart, Recipe>> = [
	recipe(".address", TOP_ADDRESS, top),
	recipe(".address", SIDEBAR_ADDRESS, sidebar),
	// Square in full screen (`pageSquare`), what the UI draws in the page's place, and the bar over it, has
	// square corners too.
	recipe(".split-pane, .empty-page, .page-waking, .page-problem", { radius: 0 }, square),
	recipe(".top-bar", (_, r) => delete r.radii, square),
	// Square, as the shell lays the page: no inset but the top bar's room.
	recipe(".content", ({ env }, r) => {
		r.inset = [
			env.top ? CONTENT_INSET + TOP_BAR_HEIGHT : env.inset,
			env.inset,
			env.inset,
			env.hidden ? env.inset : 0,
		]
	}),
	// `.split-pane`: a page with no bar over it floats on the theme by itself. Under the top
	// bar one card frames both (`card`, below), and each pane of a split frames itself (`Host`).
	recipe(".split-pane", { corners: "round" }),
	recipe(".split-pane", { shadow: "page" }, sidebar),
	recipe(".address-site", { inset: [0, 4, 0, 12] }, sidebar),
	recipe(".address-actions:not(.open)", { reveal: true }, top),
	// The palette's editing reaches the site's parts, which then show the whole URL.
	recipe(".editing > .address-site", ({ classes }) => classes.push("editing")),
	recipe(".editing.address", (_, r) => {
		r.background = "card"
		r.shadow = true
		delete r.hover
	}),
	// `.address-button.active`: a raised key while the site controls hang from it.
	recipe(".active.address-button", { background: "card", shadow: true }),
	recipe(".copied, .active.address-button", { foreground: "accent" }),
	recipe("button.open, button.opening", { background: "hover" }),
	recipe(".top-bar", ({ env }, r) => {
		r.inset = [0, 4, 10, env.lights ? 68 : 4]
	}),
	everyRecipe(styleTab),
	// `.live-folder-key` in a mod's header: the refresh button.
	recipe(".mod-header > .live-folder-key", ({ classes }, r) => {
		Object.assign(r, { ...tool, width: 26, height: 26 })
		classes.push("mod-refresh")
	}),
	recipe("button.mod-row", { hover: "hover" }),
	everyRecipe(styleFoot),
	everyRecipe(stylePage),
	everyRecipe((part) => {
		const handed = footContext(part)
		if (handed) part.classes.push(handed)
	}),
	// A mod's `styled` values, inline, over every rule.
	recipe("[bark-style]", ({ el }, r) => {
		const style = decodeStyle(el.attrs.get("bark-style"))
		if (Option.isSome(style)) Object.assign(r, style.value)
	}),
]

/** `.mod-* .icon`: a glyph's size in each part of the mod chrome, and its ink where the rule names one. */
const MOD_GLYPHS: ReadonlyArray<readonly [(part: Part) => boolean, number, ("accent" | "muted")?]> = [
	[selector(".mod-header > *"), 15, "accent"],
	[selector(".mod-refresh > *"), 14],
	[selector(".mod-provider > .icon-key"), 18, "accent"],
	[selector(".mod-provider > *"), 14, "muted"],
	[selector(".mod-expand > *"), 13],
]

/** What the attributes the recipe made say beyond it, before what the part inherits. */
const DRESSES: ReadonlyArray<Rule<StylePart, Attributes>> = [
	everyDress(dressTab),
	dress(".mod-header", { minHeight: "24" }),
	dress(".mod-header > .live-folder-spinner", { "margin-right": "6" }),
	// The name takes the spare room, so a refresh button or a chevron ends the line.
	dress(".mod-header > .live-folder-name, .mod-provider > span:not(.icon)", { grow: "1" }),
	dress(".mod-list > .mod-row", { "padding-left": "24" }),
	dress(".mod-row > text", { wrap: "1", anywhere: "1", lines: "2" }),
	dress(".mod-strip", { maxWidth: "240", shrink: "1", clip: "1" }),
	dress(".window-button", (part, a) => {
		a.fill =
			part.attr("disabled") !== undefined
				? "window-idle"
				: WINDOW_BUTTON_FILLS[part.has("close") ? "close" : part.has("zoom") ? "zoom" : "minimize"]
	}),
	// `.extension-action img`: the extension's picture, and over its corner what its button says over the
	// tab, on the colour the extension gave it (`action.setBadgeBackgroundColor`).
	dress(".extension-action > img", { width: "16", height: "16" }),
	// `anchor`: its click says where it is, so the extension's popup hangs from it (`HtmlCommand.measure`
	// has nothing else to read, and an unmeasured button would put the popup in the window's corner).
	// The narrow sidebar's "…" opens its menu where it is, so its click says where that is.
	dress(".extension-action, .navigation-more", { anchor: "1" }),
	dress(".extension-badge", ({ el }, a) =>
		Object.assign(a, EXTENSION_BADGE, { fill: el.attrs.get("data-color") || EXTENSION_BADGE_FILL }),
	),
	// `.sidebar > *` and `.window-buttons`: `-webkit-app-region: no-drag`, the gaps in them too.
	dress(".sidebar > :not(.titlebar), .window-buttons", { drag: "none" }),
	// `.sidebar`: a veil over the see-through window, clear while the window is solid (`themePaint`).
	dress(".sidebar", { fill: "window-veil" }),
	// `.titlebar` is a flex row: in the narrowest sidebar the lights' room and the buttons all give.
	// A narrow sidebar's row gives neither: the lights, the system's at 18 or the drawn ones, end 64 in,
	// and with no gaps they and three 28 point buttons fit the least sidebar, 148 inside.
	dress(".titlebar.narrow", { gap: "0" }),
	dress(".narrow > .traffic-lights", { width: "64" }),
	dress(".titlebar:not(.narrow) > .traffic-lights, .titlebar:not(.narrow) > .icon-button", { shrink: "1" }),
	// `.app::before`: with the top bar on, the bar and the page read as one floating card.
	dress(
		".content",
		({ env }, a) => {
			a.card = numberRow("card", [CONTENT_INSET, env.inset, env.inset, env.square ? 0 : 10])
		},
		top,
	),
	dress(".address-not-secure", ({ ink }, a) => {
		a.fill = ink + "warning-wash"
		a.color = ink + "warning"
	}),
	// `.sidebar .address-site`: the host keeps some room however many extensions are pinned.
	dress(".address-site", { minWidth: "64" }, sidebar),
	// `.address-site` is one line of text that ends in an ellipsis, whatever spans it holds.
	dress(".address-site", { line: "1" }),
	dress(".address-site > :not(.address-not-secure)", { run: "1" }),
	// Under the pointer, or while the palette edits it, the path stands in for the title.
	dress(".address-site.editing > .address-title:not(.address-not-secure)", { hidden: "1" }),
	dress(".address-site:not(.editing) > .address-title:not(.address-not-secure)", { swap: "rest" }),
	dress(".address-site:not(.editing) > .address-path:not(.address-not-secure)", { swap: "hover" }),
	// `.top-bar .address-actions`: out of flow 3 from the address's end until the pointer is on it,
	// and 6 further along (`translate: 6px 0`).
	dress(".address-actions", (_, a) => {
		if (a.reveal) a.tucked = numberRow("tucked", [3, 6])
	}),
	dress(".address.loading", { loadingBar: "bar-accent" }, top),
	// Arc's sidebar address is calm while its page loads: a thin bar under it, no light sweeping across.
	dress(".address.loading", { loadingBar: "ink-accent" }, sidebar),
	dress(".profile-viewport", { clip: "1" }),
]

/** What the attributes say over what the part inherits. */
const FINISHES: ReadonlyArray<Rule<StylePart, Attributes>> = [
	// `--focus` in the bar is the bar's own ink, which reads on any page colour.
	dress("button", { focusRing: numberRow("focusRing", [2, -2], "bar-accent") }, ({ bar }) => bar),
	// `.address.editing`: the focus colour rings the card while the palette edits it.
	dress(".editing.address", ({ bar }, a) => {
		a.shadows = `0 0 0 2 ${bar ? "bar" : "ink"}-accent`
	}),
	dress(".top-bar", ({ env }, a) => {
		a.fill = "surface"
		if (env.hidden) a.left = String(env.inset)
		a.top = String(CONTENT_INSET)
		a.right = String(env.inset)
	}),
	dress(".sidebar-edge", { top: "0", height: "100%", width: "6" }),
	// `.sidebar-edge-drop`: out of flow down either side of the tab list while a tab is dragged, and lit
	// while the tab is held there, on its way to the profile beside it.
	dress(".sidebar-edge-drop.previous", { pin: numberRow("pin", [0, 0, null, 0]), width: "6" }),
	dress(".sidebar-edge-drop:not(.previous)", { pin: numberRow("pin", [null, 0, 0, 0]), width: "6" }),
	dress(".sidebar-edge-drop.held", { fill: "ink-accent@0.35", radius: "3" }),
	// `.edge-zone`: where the pointer brings the hidden sidebar out (`EdgeZones`), from the window's edge:
	// the strip along it over everything, and the slack, as wide as all that keeps the floating sidebar
	// out (`sidebarGeometry`), over the page and under the sidebar.
	dress(".edge-zone", { absolute: "1", left: "0", top: "0", height: "100%" }),
	dress(".edge-zone.edge-strip", { width: String(FLOATING_EDGE), order: "3" }),
	dress(".edge-zone.edge-slack", { order: "1" }),
	// `.sidebar.floating`: out over the page, its margin in from the window's edges, on the theme's own
	// backdrop (`Host.ts`) with Arc's corners. Rune moves it while it slides (`floating` lines). It is over
	// the page's card, and what it shows there (the start page, a waking tab's snapshot).
	dress(".sidebar.floating", {
		floating: String(FLOATING_MARGIN),
		radius: String(FLOATING_RADIUS),
		clip: "1",
		order: "2",
	}),
	dress(
		".copied > .icon-check, .done > .icon-check, .little-arc-toast > .icon-check, .icon-button > .icon-check",
		{
			confirm: "1",
		},
	),
	dress(".turned > .icon-reload", { reload: "1" }),
	// The plus turns into a cross while its menu is open.
	dress(".new-button.open > .icon", { turn: "135" }),
	dress(".new-button:not(.open) > .icon", { turn: "0" }),
	dress(".live-folder-spinner", { spinner: "1" }),
	dress(".loading", { loading: "1" }),
	dress(".icon, .close-morph, .mark", (part, a) => {
		const glyph = part.classes.find(
			(c) => c.startsWith("icon-") || c.startsWith("glyph-") || c === "mark",
		)
		if (glyph) a.glyph = glyph === "glyph-private" ? "icon-private" : glyph
		a.width = a.height = part.inside("address-not-secure") ? "12" : "16"
		const own = tabGlyph(part)
		if (own?.glyph) a.glyph = own.glyph
		if (own?.size) a.width = a.height = String(own.size)
		if (own?.ink) a.color = own.ink
		const mod = MOD_GLYPHS.find(([test]) => test(part))
		if (mod) {
			a.width = a.height = String(mod[1])
			if (mod[2]) a.color = part.ink + mod[2]
		}
	}),
	dress("hr", { height: "1", fill: "ink-line", grow: "1" }),
	dress("[disabled]", (part, a) => {
		// A drawn window button with nothing to do greys out at full strength.
		if (!part.has("window-button")) a.opacity = part.has("mod-provider") ? "0.65" : "0.35"
		delete a.hover
		delete a.press
		delete a.hoverColor
	}),
	everyDress(dressFoot),
	everyDress(dressPage),
	dress(".address-shine, .profile-pane:not(.active), [inert]", { hidden: "1" }),
	dress(".sidebar:not(.floating), .sidebar-edge", { hidden: "1" }, ({ env }) => env.hidden),
]

export const compileStyles = ({
	hidden,
	top,
	lights,
	square = false,
	// The scheme a window has before it knows its theme.
	light = true,
}: Omit<ReturnType<typeof styleEnvironment>, "light" | "square"> & {
	readonly light?: boolean
	readonly square?: boolean
}) => {
	const root: Computed = { attrs: {}, classes: [], bar: false, inherited: [] }
	const env: StyleEnvironment = { top, hidden, lights, square, inset: square ? 0 : CONTENT_INSET }
	const cache = new WeakMap<Computed, Map<string, Computed>>()
	return (el: Element, parent: Computed = root): Computed => {
		const names = el.attrs.get("class") ?? ""
		const tint = el.attrs.get("bark-tint") ?? parent.tint
		const key = `${el.tag}|${names}|${el.attrs.get(PART) ?? ""}|${el.attrs.get(STATES) ?? ""}|${el.attrs.has("disabled") ? "1" : ""}|${el.attrs.has("inert") ? "1" : ""}|${el.attrs.get("bark-style") ?? ""}|${tint ?? ""}`
		const siblings = cache.get(parent) ?? new Map<string, Computed>()
		const existing = siblings.get(key)
		if (existing) return existing
		// A part's states are read as its classes are, by the shared rules (`.selected`, `button.primary`).
		const classes = [...names.split(" "), ...statesOf(el.attrs)]
		const has = (c: string) => classes.includes(c)
		const bar = has("top-bar") || has("empty-page") || parent.bar
		const part: StylePart = {
			tag: el.tag,
			classes,
			has,
			attr: (name) => el.attrs.get(name),
			inside: (c) => parent.classes.includes(c),
			parentTag: parent.tag,
			closest: (name, levels) => {
				let at: Computed | undefined = parent
				for (let level = 0; level < levels && at; level++, at = at.up)
					if (at.classes.includes(name)) return at.classes
				return undefined
			},
			tint,
			light,
			top,
			ink: bar ? "bar-" : "ink-",
			el,
			bar,
			env,
		}
		const made: Recipe = {}
		for (const name of classes) Object.assign(made, recipes.get(name))
		const attrs = cascade(DRESSES, part, nativeStyle(cascade(RECIPES, part, made), bar))
		const inherited = INHERITED.filter((k) => !attrs[k] && parent.attrs[k])
		for (const k of inherited) attrs[k] = parent.attrs[k] ?? ""
		// What takes its ink from a part takes that part's ink under the pointer too.
		if (parent.attrs.hoverColor && (inherited.includes("color") || !attrs.color))
			attrs.hoverColor = parent.attrs.hoverColor
		cascade(FINISHES, part, attrs)
		const result = {
			tag: el.tag,
			part: el.attrs.get(PART),
			attrs,
			classes,
			bar,
			inherited,
			up: parent,
			tint,
		}
		siblings.set(key, result)
		cache.set(parent, siblings)
		return result
	}
}
