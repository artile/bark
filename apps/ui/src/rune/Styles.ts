import { Option, Schema } from "effect"
import { resolveStyle, Style, type Color } from "@bark/mod-ui/style"
import {
	type Backdrop,
	type BrowserState,
	hexOfHsl,
	SIDEBAR_WIDTH,
	CONTENT_INSET,
	TOP_BAR_HEIGHT,
} from "@bark/protocol"
import { activeTab } from "../tabs.ts"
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
} from "../theme.ts"
import { isLight } from "../top-bar.ts"
import { luminanceOf } from "../contrast.ts"
import { mixOklab, mixSrgb } from "./mix.ts"
import { sitePaint, siteTurn, themedSitePaint } from "../site-paint.ts"
import { dressTab, styleTab, tabGlyph, tabPaint, tabRecipes } from "./Tabs.ts"
import { dressFoot, footContext, footRecipes, styleFoot } from "./Foot.ts"
import { dressPage, pageRecipes, stylePage } from "./Page.ts"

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
		"mod-command-space": { expand: true },
		"mod-command-header": { inset: [0, 12, 0, 12] },
		"mod-command-owner": { foreground: "muted" },
		"mod-titlebar": {
			layout: "row",
			height: 44,
			inset: [0, 14, 0, 84],
			size: 12,
			weight: 600,
			windowDrag: true,
		},
		// `.new-tab-mods`: `padding: 0 12px 6px` under its rule.
		"new-tab-mods": { inset: [1, 12, 6, 12] },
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
	set("radii", radii?.join(" "))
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
export const sidebarGeometry = (classes: readonly string[], attrs: Attributes, width = SIDEBAR_WIDTH) => {
	if (classes.includes("sidebar")) attrs.width = String(width)
	else if (classes.includes("top-bar")) attrs.left ??= String(width)
	else if (classes.includes("sidebar-edge")) attrs.left = String(width - 6)
	else if (classes.includes("spaces")) attrs.room = String(Math.max(0, width - 112))
	else if (classes.includes("favorites")) attrs.columns = String(Math.max(1, Math.floor((width - 8) / 60)))
	else return false
	return true
}
export const styleEnvironment = (browser: BrowserState | null) => {
	const hidden = browser?.sidebarVisible === false
	return {
		hidden,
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

// One table on the root. Dragging a theme handle must never rewrite all the rows.
export const themePaint = ({ backdrop, page, opacity = 1, origin }: ThemePaintInputs) => {
	const tokens = themeTokens(backdrop)
	const ink = palette(tokens)
	const bar = { ...ink }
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
	// Preserve the two measured stops of Arc's adaptive indigo swatch only.
	if (
		origin === "Arc" &&
		!tokens.light &&
		backdrop.colors.length === 1 &&
		backdrop.colors[0] === "#191724" &&
		backdrop.intensity === 0.85
	) {
		attrs.fill = "#0e0e20"
		attrs.end = "#150e20"
		ink.text = "#dedfff"
		ink.hover = "#ffffff1a"
		ink.pressed = "#ffffff30"
	}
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
// `.mod-* .icon`: a glyph's size in each part of the mod chrome, and its ink where the rule names one.
const modGlyph = (
	inside: (part: string) => boolean,
	key: boolean,
): readonly [number, ("accent" | "muted")?] | undefined => {
	if (inside("mod-header")) return [15, "accent"]
	if (inside("mod-refresh")) return [14]
	if (inside("mod-provider")) return key ? [18, "accent"] : [14, "muted"]
	if (inside("mod-expand")) return [13]
	if (inside("mod-command-header")) return [12, "muted"]
	return undefined
}
export const compileStyles = ({
	hidden,
	top,
	lights,
	// The scheme a window has before it knows its theme.
	light = true,
}: Omit<ReturnType<typeof styleEnvironment>, "light"> & { readonly light?: boolean }) => {
	const root: Computed = { attrs: {}, classes: [], bar: false, inherited: [] }
	const cache = new WeakMap<Computed, Map<string, Computed>>()
	return (el: Element, parent: Computed = root): Computed => {
		const raw = el.attrs.get("class") ?? ""
		const names = raw.startsWith("app ") ? "app" : raw
		const disabled = el.attrs.has("disabled")
		const inline = el.attrs.get("bark-style")
		const tint = el.attrs.get("bark-tint") ?? parent.tint
		const key = [el.tag, names, disabled, el.attrs.has("inert"), inline, tint].join("|")
		const siblings = cache.get(parent) ?? new Map<string, Computed>()
		const existing = siblings.get(key)
		if (existing) return existing
		const classes = names.split(" ")
		const has = (c: string) => classes.includes(c)
		const inside = (c: string) => parent.classes.includes(c)
		const closest = (name: string, levels: number) => {
			let at: Computed | undefined = parent
			for (let level = 0; level < levels && at; level++, at = at.up)
				if (at.classes.includes(name)) return at.classes
			return undefined
		}
		const part = { tag: el.tag, classes, has, inside, closest, tint, light }
		const bar = has("top-bar") || has("empty-page") || parent.bar
		const recipe: { -readonly [K in keyof ShellStyle]: ShellStyle[K] } = {}
		for (const name of classes) Object.assign(recipe, recipes.get(name))
		if (has("address"))
			Object.assign(
				recipe,
				top
					? {
							...strip,
							expand: true,
							height: 28,
							margin: [0, 0, 0, 6],
							inset: [0, 3, 0, 0],
							radius: 8,
							hover: "hover",
						}
					: {
							...strip,
							height: 36,
							margin: [0, 0, 6, 0],
							inset: [0, 5, 0, 0],
							radius: 17,
							background: "field",
							shadow: "field",
							hover: "pressed",
						},
			)
		if (has("content"))
			recipe.inset = [
				CONTENT_INSET + (top ? TOP_BAR_HEIGHT : 0),
				CONTENT_INSET,
				CONTENT_INSET,
				hidden ? CONTENT_INSET : 0,
			]
		// `.split-pane`: a page with no bar over it floats on the theme by itself. Under the top
		// bar one card frames both (`card`, below), and each pane of a split frames itself (`Host`).
		if (has("split-pane")) {
			recipe.corners = "round"
			if (!top) recipe.shadow = "page"
		}
		if (has("address-site") && !top) recipe.inset = [0, 4, 0, 12]
		if (has("address-actions") && top && !has("open")) recipe.reveal = true
		// The palette's editing reaches the site's parts, which then show the whole URL.
		if (has("address-site") && inside("editing")) classes.push("editing")
		if (has("editing") && has("address")) {
			recipe.background = "card"
			recipe.shadow = true
			delete recipe.hover
		}
		// `.address.editing`: the focus colour rings the card while the palette edits it.
		const editing = has("editing") && has("address")
		// `.address-button.active`: a raised key while the site controls hang from it.
		if (has("active") && has("address-button")) {
			recipe.background = "card"
			recipe.shadow = true
		}
		if (has("copied") || (has("active") && has("address-button"))) recipe.foreground = "accent"
		if (el.tag === "button" && (has("open") || has("opening"))) recipe.background = "hover"
		if (has("top-bar")) recipe.inset = [0, 4, 10, lights ? 68 : 4]
		styleTab(part, recipe)
		// `.live-folder-key` in a mod's header: the refresh button.
		if (has("live-folder-key") && inside("mod-header")) {
			Object.assign(recipe, { ...tool, width: 26, height: 26 })
			classes.push("mod-refresh")
		}
		if (el.tag === "button" && has("mod-row")) recipe.hover = "hover"
		const spot = { tag: el.tag, has, inside, top, ink: bar ? "bar-" : "ink-" }
		styleFoot(spot, recipe)
		stylePage(spot, recipe)
		const handed = footContext(spot)
		if (handed) classes.push(handed)
		if (inline) {
			const style = decodeStyle(inline)
			if (Option.isSome(style)) Object.assign(recipe, style.value)
		}
		const attrs = nativeStyle(recipe, bar)
		dressTab(part, attrs)
		if (has("mod-header")) attrs.minHeight = "24"
		if (has("live-folder-spinner") && inside("mod-header")) attrs["margin-right"] = "6"
		// The name takes the spare room, so a refresh button or a chevron ends the line.
		if (
			(has("live-folder-name") && inside("mod-header")) ||
			(el.tag === "span" && inside("mod-provider") && !has("icon"))
		)
			attrs.grow = "1"
		if (has("mod-row") && inside("mod-list")) attrs["padding-left"] = "24"
		if (el.tag === "text" && inside("mod-row"))
			Object.assign(attrs, { wrap: "1", anywhere: "1", lines: "2" })
		if (has("mod-command-header")) attrs.ruleBottom = "ink-line"
		if (has("mod-command-owner") || (el.tag === "strong" && inside("mod-command-header")))
			attrs.shrink = "1"
		if (el.tag === "strong" && inside("mod-command-header")) attrs.weight = "700"
		if (has("mod-strip")) Object.assign(attrs, { maxWidth: "240", shrink: "1", clip: "1" })
		if (has("new-tab-mods")) Object.assign(attrs, { ruleTop: "ink-line", maxHeight: "185", scroll: "1" })
		if (has("window-button"))
			attrs.fill = disabled
				? "window-idle"
				: has("close")
					? "#ff5f57"
					: has("zoom")
						? "#28c840"
						: "#febc2e"
		// `.extension-action img`: the extension's picture, and over its corner what its button says over the
		// tab, on the colour the extension gave it (`action.setBadgeBackgroundColor`).
		if (el.tag === "img" && inside("extension-action")) attrs.width = attrs.height = "16"
		// `anchor`: its click says where it is, so the extension's popup hangs from it (`HtmlCommand.measure`
		// has nothing else to read, and an unmeasured button would put the popup in the window's corner).
		if (has("extension-action")) attrs.anchor = "1"
		if (has("extension-badge"))
			Object.assign(attrs, {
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
				// An extension that set no colour has Chrome's.
				fill: el.attrs.get("data-color") || "#5f6368",
				inert: "1",
			})
		// `.sidebar > *` and `.window-buttons`: `-webkit-app-region: no-drag`, the gaps in them too.
		if ((inside("sidebar") && !has("titlebar")) || has("window-buttons")) attrs.drag = "none"
		// `.sidebar`: a veil over the see-through window, clear while the window is solid (`themePaint`).
		if (has("sidebar")) attrs.fill = "window-veil"
		// `.titlebar` is a flex row: in the narrowest sidebar the lights' room and the buttons all give.
		if (inside("titlebar") && (has("traffic-lights") || has("icon-button"))) attrs.shrink = "1"
		// `.app::before`: with the top bar on, the bar and the page read as one floating card.
		if (has("content") && top) attrs.card = `${CONTENT_INSET} ${CONTENT_INSET} ${CONTENT_INSET} 10`
		if (has("address-not-secure")) {
			attrs.fill = (bar ? "bar-" : "ink-") + "warning-wash"
			attrs.color = (bar ? "bar-" : "ink-") + "warning"
		}
		// `.sidebar .address-site`: the host keeps some room however many extensions are pinned.
		if (has("address-site") && !top) attrs.minWidth = "64"
		// `.address-site` is one line of text that ends in an ellipsis, whatever spans it holds.
		if (has("address-site")) attrs.line = "1"
		if (inside("address-site") && !has("address-not-secure")) {
			attrs.run = "1"
			// Under the pointer, or while the palette edits it, the path stands in for the title.
			if (has("address-title"))
				Object.assign(attrs, inside("editing") ? { hidden: "1" } : { swap: "rest" })
			if (has("address-path") && !inside("editing")) attrs.swap = "hover"
		}
		// `.top-bar .address-actions`: out of flow 3 from the address's end until the pointer is on it,
		// and 6 further along (`translate: 6px 0`).
		if (attrs.reveal && has("address-actions")) attrs.tucked = "3 6"
		if (has("address") && has("loading")) {
			if (top) attrs.loadingBar = "bar-accent"
			else attrs.loadingBar = "ink-accent"
		}
		if (has("profile-viewport")) attrs.clip = "1"
		const inherited = INHERITED.filter((k) => !attrs[k] && parent.attrs[k])
		for (const k of inherited) attrs[k] = parent.attrs[k] ?? ""
		// What takes its ink from a part takes that part's ink under the pointer too.
		if (parent.attrs.hoverColor && (inherited.includes("color") || !attrs.color))
			attrs.hoverColor = parent.attrs.hoverColor
		// `--focus` in the bar is the bar's own ink, which reads on any page colour.
		if (bar && el.tag === "button") attrs.focusRing = "2 -2 bar-accent"
		if (editing) attrs.shadows = `0 0 0 2 ${bar ? "bar" : "ink"}-accent`
		if (has("top-bar")) {
			attrs.fill = "surface"
			if (hidden) attrs.left = String(CONTENT_INSET)
			attrs.top = attrs.right = String(CONTENT_INSET)
		}

		if (has("sidebar-edge")) {
			attrs.top = "0"
			attrs.height = "100%"
			attrs.width = "6"
		}
		if (
			has("icon-check") &&
			(inside("copied") || inside("done") || inside("little-arc-toast") || inside("icon-button"))
		)
			attrs.confirm = "1"
		if (has("icon-reload") && inside("turned")) attrs.reload = "1"
		// The plus turns into a cross while its menu is open.
		if (has("icon") && inside("new-button")) attrs.turn = inside("open") ? "135" : "0"
		if (has("live-folder-spinner") || has("settings-spinner")) attrs.spinner = "1"
		if (has("loading")) attrs.loading = "1"
		if (has("icon") || has("close-morph") || has("mark")) {
			const glyph = classes.find((c) => c.startsWith("icon-") || c.startsWith("glyph-") || c === "mark")
			if (glyph) attrs.glyph = glyph === "glyph-private" ? "icon-private" : glyph
			attrs.width = attrs.height = inside("address-not-secure") ? "12" : "16"
			const own = tabGlyph(part)
			if (own?.glyph) attrs.glyph = own.glyph
			if (own?.size) attrs.width = attrs.height = String(own.size)
			if (own?.ink) attrs.color = own.ink
			const mod = modGlyph(inside, has("icon-key"))
			if (mod) {
				attrs.width = attrs.height = String(mod[0])
				if (mod[1]) attrs.color = (bar ? "bar-" : "ink-") + mod[1]
			}
		}
		if (el.tag === "hr") {
			attrs.height = "1"
			attrs.fill = "ink-line"
			attrs.grow = "1"
		}

		if (disabled) {
			// A drawn window button with nothing to do greys out at full strength.
			if (!has("window-button")) attrs.opacity = has("mod-provider") ? "0.65" : "0.35"
			delete attrs.hover
			delete attrs.press
			delete attrs.hoverColor
		}
		dressFoot(spot, attrs)
		dressPage(spot, attrs)
		if (
			has("backdrops") ||
			has("address-shine") ||
			(has("profile-pane") && !has("active")) ||
			el.attrs.has("inert") ||
			(hidden && (has("sidebar") || has("sidebar-edge")))
		)
			attrs.hidden = "1"
		const result = { attrs, classes, bar, inherited, up: parent, tint }
		siblings.set(key, result)
		cache.set(parent, siblings)
		return result
	}
}
