import { expect, it } from "vitest"
import { backdropOf, PRESET_THEMES } from "@bark/protocol"
import {
	backdropPaint,
	compileStyles,
	nativeStyle,
	sidebarGeometry,
	styleEnvironment,
	themePaint,
} from "./Styles.ts"
import { sidebarFavoriteWidth } from "../favorites-grid.ts"
import { sitePaint } from "../site-paint.ts"
import { shownWindowOpacity } from "../theme.ts"

it("resolves Bark tokens and caches by both native parent and local style", () => {
	const compute = compileStyles(styleEnvironment(null))
	const part = (name: string, style?: string) => {
		const attrs = new Map([["class", name]])
		if (style !== undefined) attrs.set("bark-style", style)
		return { tag: "div", attrs }
	}
	const header = part(
		"mod-heading",
		JSON.stringify({ foreground: "accent", gap: "sm", layout: "row", font: "heading", padding: "xs" }),
	)
	const first = compute(header)
	expect(first.attrs).toMatchObject({
		color: "ink-accent",
		axis: "row",
		gap: "6",
		size: "13",
		weight: "600",
		"padding-left": "4",
	})
	expect(compute(header)).toBe(first)
	expect(compute(header, compute(part("top-bar"))).attrs.color).toBe("bar-accent")
	expect(compute(part("mod-heading", JSON.stringify({ foreground: "text" }))).attrs.color).toBe("ink-text")
	expect(compute(part("mod-heading", "{")).attrs.color).toBeUndefined()
	expect(
		compute(part("mod-heading", JSON.stringify({ foreground: "var(--text)" }))).attrs.color,
	).toBeUndefined()
})

it("paints each onboarding swatch with the same stops as the full theme", () => {
	for (const theme of PRESET_THEMES) {
		for (const scheme of ["Light", "Dark"] as const) {
			const backdrop = backdropOf(theme, scheme)
			const full = themePaint({ backdrop, page: null })
			const preview = backdropPaint(backdrop)
			expect(preview).toEqual({
				fill: full.fill,
				end: full.end,
				scheme: full.scheme,
				middle: full.middle,
			})
		}
	}
})

it("keeps the address foreground on the page palette and the empty start actions in one row", () => {
	const compute = compileStyles(styleEnvironment(null))
	const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
	const app = compute(part("app"))
	const bar = compute(part("top-bar"), app)
	expect(compute(part("address-text"), bar).attrs.color).toBe("bar-text")
	expect(compute(part("tab-title"), app).attrs.color).toBe("ink-text")
	const empty = compute(part("empty-page"), app)
	const start = compute(part("empty-start"), empty)
	expect(empty.attrs.fill).toBe("surface")
	expect(start.attrs).toMatchObject({ width: "100%", maxWidth: "420" })
	expect(compute(part("mark"), start).attrs).toMatchObject({ width: "44", color: "ink-accent" })
	expect(compute(part("empty-search"), start).attrs).toMatchObject({
		axis: "row",
		width: "100%",
		height: "44",
	})
	expect(compute(part("empty-search-keys"), start).attrs.axis).toBe("row")
})

it("wraps native error copy and fills the pane with the sleeping tab snapshot and progress line", () => {
	const compute = compileStyles(styleEnvironment(null))
	const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
	const detail = compute(part("page-problem-detail"))
	expect(compute(part("", "text"), detail).attrs).toMatchObject({ wrap: "1", centerText: "1" })
	expect(compute(part("page-waking-snapshot", "img")).attrs.pin).toBe("0 0 0 0")
	// The line keeps to the pane's top edge and a light crosses it, as the web's gradient slides.
	const line = compute(part("page-waking-line")).attrs
	expect(line).toMatchObject({ pin: "0 0 0 -", height: "2" })
	expect(line.shimmer).toMatch(/^ink-accent /)
})

it("moves the window by the sidebar's edges and its bars, and by nothing inside them", () => {
	const compute = compileStyles(styleEnvironment(null))
	const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
	const sidebar = compute(part("sidebar", "aside"))
	// `.sidebar` and `.titlebar` are `-webkit-app-region: drag`, and `.sidebar > *` is not.
	expect(sidebar.attrs.drag).toBe("drag")
	const titlebar = compute(part("titlebar"), sidebar)
	expect(titlebar.attrs.drag).toBe("drag")
	for (const child of ["address", "profile-viewport", "media-stack", "bottom-bar"])
		expect(compute(part(child), sidebar).attrs.drag).toBe("none")
	// The gaps between the window's own buttons are theirs too.
	expect(compute(part("window-buttons"), titlebar).attrs.drag).toBe("none")
	expect(compute(part("spacer"), titlebar).attrs.drag).toBeUndefined()
	expect(compute(part("top-bar", "header")).attrs.drag).toBe("drag")
})

it("turns the plus into a cross while its menu is open, and the reload arrow only once clicked", () => {
	const compute = compileStyles(styleEnvironment(null))
	const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
	const within = (parent: string, child: string) =>
		compute(part(child, "span"), compute(part(parent, "button"))).attrs
	expect(within("icon-button new-button", "icon icon-plus").turn).toBe("0")
	expect(within("icon-button new-button open", "icon icon-plus").turn).toBe("135")
	expect(within("icon-button", "icon icon-plus").turn).toBeUndefined()
	expect(within("icon-button reload-button", "icon icon-reload").reload).toBeUndefined()
	expect(within("icon-button reload-button turned", "icon icon-reload").reload).toBe("1")
	// Arc's reload arrow stays still under the pointer: its head would come off its tangent as it leaned.
	expect(within("icon-button reload-button", "icon icon-reload").hoverTurn).toBeUndefined()
	expect(compute(part("icon-button reload-button", "button")).attrs.leans).toBeUndefined()
	// A shut folder's open tab lands at once under its header. The rows inside it fold.
	expect(within("pinned-folder collapsed", "tabs pinned-folder-children").still).toBe("1")
	expect(within("pinned-folder-clip", "tabs pinned-folder-children").still).toBeUndefined()
})

it("keeps open overlay layers transparent and native drop targets reachable", () => {
	const compute = compileStyles(styleEnvironment(null))
	const attrs = (name: string, tag = "div") => compute({ tag, attrs: new Map([["class", name]]) }).attrs
	expect(attrs("split-drop open").fill).toBeUndefined()
	// The palette's layer is a part with a state, as `palettePart` writes it, not a class.
	const layer = new Map([
		["data-part", "palette-layer"],
		["data-states", "open"],
	])
	expect(compute({ tag: "div", attrs: layer }).attrs.fill).toBeUndefined()
	expect(attrs("bucket open", "button").fill).toBe("ink-hover")
	expect(attrs("favorites-zone empty")).toMatchObject({ height: "47", align: "center" })
	expect(attrs("favorites-zone").scroll).toBe("1")
	expect(attrs("pinned-zone empty")).toMatchObject({ height: "36", align: "center" })
	expect(attrs("profile-viewport").clip).toBe("1")
	expect(attrs("window-button close", "button")).toMatchObject({
		width: "14",
		height: "14",
		radius: "7",
		fill: "#ff5f57",
	})
})

it("paints the shell's own roles, elevations and exact type beside the portable vocabulary", () => {
	const sheet = nativeStyle(
		{
			background: "sheet",
			hover: "tile-hover",
			press: "line",
			shadow: "site",
			ring: "line",
			ringWidth: 1.5,
			font: "small",
			size: 12.5,
			leading: 1.4,
			numeric: "tabular",
		},
		true,
	)
	expect(sheet).toMatchObject({
		fill: "sheet",
		fillEnd: "sheet-end",
		hover: "tile-hover",
		press: "bar-line",
		shadow: "site",
		ring: "bar-line",
		ringWidth: "1.5",
		size: "12.5",
		weight: "400",
		leading: "1.4",
		numeric: "tabular",
	})
	expect(nativeStyle({ background: "card", shadow: true }, false)).toEqual({
		fill: "ink-card",
		shadow: "card",
	})
	for (const theme of PRESET_THEMES)
		for (const scheme of ["Light", "Dark"] as const) {
			const paint = themePaint({ backdrop: backdropOf(theme, scheme), page: null })
			for (const role of ["scrim", "sheet", "sheet-end", "tile", "tile-hover", "well", "well-hover"])
				expect(paint[role]).toMatch(/^#[0-9a-f]{8}$/)
			// `--key` is a dark wash on a light theme and a white one on a dark theme.
			expect(paint["ink-key"]).toMatch(scheme === "Light" ? /12$/ : /^#ffffff1a$/)
		}
})

it("paints popovers and menus in the theme's colour, as Bark's own surface turned to its hue", () => {
	const theme = (id: string) => PRESET_THEMES.find((each) => each.id === id) ?? PRESET_THEMES[0]!
	const paint = (id: string, scheme: "Light" | "Dark") =>
		themePaint({ backdrop: backdropOf(theme(id), scheme), page: null })
	// Bark keeps the web's warm surface, and every theme keeps the refusal red.
	expect(paint("bark", "Light")).toMatchObject({
		sheet: "#fff9f3f7",
		"sheet-end": "#fbeee3f7",
		on: "#4a2a1b",
	})
	expect(paint("ocean", "Light").blocked).toBe("#b3261e")
	const [, r, g, b] = /^#(..)(..)(..)/.exec(paint("ocean", "Light")["sheet-end"] ?? "") ?? []
	expect(Number.parseInt(b!, 16)).toBeGreaterThan(Number.parseInt(r!, 16))
	expect(Number.parseInt(g!, 16)).toBeGreaterThan(Number.parseInt(r!, 16))
	// A grey theme's surface is grey.
	const [, gr, gg, gb] = /^#(..)(..)(..)/.exec(paint("graphite", "Dark").sheet ?? "") ?? []
	const spread = [gr, gg, gb].map((channel) => Number.parseInt(channel!, 16))
	expect(Math.max(...spread) - Math.min(...spread)).toBeLessThan(8)
})

it("hands Rune's elevations the theme's edges, rims and drops, and Bark's own unchanged", () => {
	const theme = (id: string) => PRESET_THEMES.find((each) => each.id === id) ?? PRESET_THEMES[0]!
	const paint = (id: string, scheme: "Light" | "Dark") =>
		themePaint({ backdrop: backdropOf(theme(id), scheme), page: null })
	const roles = [
		"edge",
		"rim",
		"raised-edge",
		"raised-sheen",
		"raised-shadow",
		"drop-near",
		"drop-mid",
		"drop-far",
	]
	for (const [scheme, light] of [
		["Light", true],
		["Dark", false],
	] as const) {
		const bark = paint("bark", scheme)
		for (const [role, color] of Object.entries(sitePaint(light))) expect(bark[role]).toBe(color)
	}
	const channels = (color: string | undefined) =>
		(/^#(..)(..)(..)/.exec(color ?? "") ?? []).slice(1).map((channel) => Number.parseInt(channel, 16))
	const ocean = paint("ocean", "Light")
	for (const role of roles) expect(ocean[role]).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/)
	// Bark's brown edge and umber drops turn blue on Ocean, keeping their alpha.
	for (const role of [
		"edge",
		"raised-edge",
		"raised-shadow",
		"drop-near",
		"drop-mid",
		"drop-far",
		"shade",
	]) {
		const [r, , b] = channels(ocean[role])
		expect(b).toBeGreaterThan(r!)
		expect(ocean[role]?.slice(7)).toBe(
			sitePaint(true)[role as keyof ReturnType<typeof sitePaint>].slice(7),
		)
	}
	// Graphite's are grey in either scheme.
	for (const scheme of ["Light", "Dark"] as const) {
		const graphite = paint("graphite", scheme)
		for (const role of [...roles, "shade"]) {
			const spread = channels(graphite[role])
			expect(Math.max(...spread) - Math.min(...spread)).toBeLessThan(10)
		}
	}
})

it("hands colour and font down and records which of them a part did not set itself", () => {
	const compute = compileStyles(styleEnvironment(null))
	const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
	const app = compute(part("app"))
	const heading = compute(part("profile-header", "button"), app)
	const name = compute(part("profile-header-name"), heading)
	// Arc's quiet ink on the space's name: the text's at 45%.
	expect(name.attrs).toMatchObject({ color: "ink-text@0.45", size: "13", weight: "650" })
	expect(name.inherited).toEqual(expect.arrayContaining(["color", "size", "weight", "tracking"]))
	expect(heading.inherited).toEqual([])
	expect(compute(part("icon-button", "button"), app).inherited).not.toContain("color")
})

it("sizes the mod chrome from the web rules: header, rows, sign-in, toolbar strip and window", () => {
	const compute = compileStyles(styleEnvironment(null))
	const part = (name: string, tag = "div", extra: ReadonlyArray<readonly [string, string]> = []) => ({
		tag,
		attrs: new Map([["class", name], ...extra]),
	})
	const card = compute(part("sidebar-mod mod-list", "section"))
	const header = compute(part("mod-header"), card)
	expect(header.attrs).toMatchObject({ "padding-left": "6", "padding-right": "2", minHeight: "24" })
	expect(compute(part("icon icon-sun", "span"), header).attrs).toMatchObject({
		width: "15",
		height: "15",
		color: "ink-accent",
	})
	expect(compute(part("live-folder-name", "span"), header).attrs.grow).toBe("1")
	const refresh = compute(part("live-folder-key", "button"), header)
	expect(refresh.attrs).toMatchObject({ width: "26", height: "26", radius: "7", hover: "ink-hover" })
	expect(compute(part("icon icon-reload", "span"), refresh).attrs).toMatchObject({
		width: "14",
		height: "14",
	})
	expect(compute(part("live-folder-spinner", "span"), header).attrs["margin-right"]).toBe("6")

	// A numbered list leaves room for the marker. A lone row does not, and only a link lights up.
	const row = compute(part("mod-row", "button"), card)
	expect(row.attrs).toMatchObject({ size: "13", "padding-left": "24", radius: "7", hover: "ink-hover" })
	expect(compute(part("", "text"), row).attrs).toMatchObject({ wrap: "1", anywhere: "1", lines: "2" })
	const lone = compute(part("mod-row mod-pending"), compute(part("sidebar-mod", "section")))
	expect(lone.attrs).toMatchObject({ "padding-left": "6", color: "ink-muted" })
	expect(lone.attrs.hover).toBeUndefined()

	const provider = compute(part("mod-provider", "button"), card)
	expect(provider.attrs).toMatchObject({ height: "36", gap: "9", radius: "10", fill: "ink-key" })
	expect(compute(part("icon icon-key", "span"), provider).attrs).toMatchObject({
		width: "18",
		color: "ink-accent",
	})
	expect(compute(part("", "span"), provider).attrs.grow).toBe("1")
	const chevron = compute(part("icon icon-chevron-right", "span"), provider).attrs
	expect(chevron).toMatchObject({ width: "14", color: "ink-muted" })
	expect(chevron.grow).toBeUndefined()
	const signedOut = compute(part("mod-provider", "button", [["disabled", "true"]]), card).attrs
	expect(signedOut.opacity).toBe("0.65")
	expect(signedOut.hover).toBeUndefined()

	const strip = compute(part("mod-strip"))
	expect(strip.attrs).toMatchObject({ gap: "4", maxWidth: "240", shrink: "1", clip: "1" })
	expect(compute(part("mod-compact"), strip).attrs).toMatchObject({ height: "28", radius: "7" })
	const expand = compute(part("mod-expand", "button"), strip)
	expect(expand.attrs).toMatchObject({ height: "26", radius: "6", "padding-left": "3", justify: "center" })
	expect(expand.attrs.width).toBeUndefined()
	expect(compute(part("icon icon-chevron-down", "span"), expand).attrs.width).toBe("13")

	expect(compute(part("mod-titlebar")).attrs).toMatchObject({
		height: "44",
		"padding-left": "84",
		size: "12",
		weight: "600",
		drag: "drag",
	})
})

it("draws the sidebar's title bar and address as the web's rules do", () => {
	const compute = compileStyles({ hidden: false, top: false, lights: false, light: true })
	const part = (name: string, tag = "div", extra: ReadonlyArray<readonly [string, string]> = []) => ({
		tag,
		attrs: new Map([["class", name], ...extra]),
	})
	const app = compute(part("app"))
	// A glyph takes its button's ink at rest and under the pointer. A disabled button has no hover.
	const button = compute(part("icon-button", "button"), app)
	expect(compute(part("icon icon-back", "span"), button).attrs).toMatchObject({
		color: "ink-muted",
		hoverColor: "ink-text",
	})
	const off = compute(part("icon-button", "button", [["disabled", ""]]), app)
	expect(off.attrs.opacity).toBe("0.35")
	expect(off.attrs.hoverColor).toBeUndefined()
	// In the narrowest sidebar the row is wider than its room, and gives way as a flex row does.
	const titlebar = compute(part("titlebar"), app)
	expect(compute(part("traffic-lights"), titlebar).attrs).toMatchObject({ width: "70", shrink: "1" })
	expect(compute(part("icon-button", "button"), titlebar).attrs.shrink).toBe("1")
	expect(button.attrs.shrink).toBeUndefined()
	const idle = compute(part("window-button minimize", "button", [["disabled", ""]])).attrs
	expect(idle.fill).toBe("window-idle")
	expect(idle.opacity).toBeUndefined()

	const address = compute(part("address loading"), app)
	// Arc's: a row's height and roundness, and a thin bar under it while its page loads.
	expect(address.attrs).toMatchObject({
		height: "36",
		radius: "17",
		"margin-bottom": "2",
		fill: "ink-field",
		shadow: "field",
		hover: "ink-pressed",
		loadingBar: "ink-accent",
	})
	expect(address.attrs.shine).toBeUndefined()
	const site = compute(part("address-site", "button"), address)
	expect(site.attrs).toMatchObject({ line: "1", minWidth: "64", "padding-left": "12" })
	expect(compute(part("address-text", "span"), site).attrs.run).toBe("1")
	// The chip stays a box before the line of text, in the warning colour on its wash.
	const chip = compute(part("address-not-secure", "span"), site)
	expect(chip.attrs).toMatchObject({
		fill: "ink-warning-wash",
		color: "ink-warning",
		height: "18",
		radius: "5",
		size: "11",
		weight: "650",
	})
	expect(chip.attrs.run).toBeUndefined()
	expect(compute(part("icon icon-unlocked", "span"), chip).attrs).toMatchObject({
		width: "12",
		height: "12",
	})
	// The buttons always show here.
	const actions = compute(part("address-actions"), address).attrs
	expect(actions.reveal).toBeUndefined()
	expect(actions.tucked).toBeUndefined()

	const editing = compute(part("address editing"), app).attrs
	expect(editing).toMatchObject({ fill: "ink-card", shadow: "card", shadows: "0 0 0 2 ink-accent" })
	expect(editing.hover).toBeUndefined()
	expect(compute(part("split-pane")).attrs).toMatchObject({
		shadow: "page",
		corners: "round",
		radius: "10",
	})
})

it("draws the top bar on the page's colour, with one card round the bar and the page", () => {
	const compute = compileStyles({ hidden: false, top: true, lights: false, light: true })
	const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
	const app = compute(part("app"))
	const bar = compute(part("top-bar", "header"), app)
	expect(bar.attrs).toMatchObject({
		radii: "10 10 0 0",
		corners: "round",
		height: "44",
		fill: "surface",
		"padding-left": "4",
	})
	expect(bar.attrs.radius).toBeUndefined()
	const lights = compileStyles({ hidden: true, top: true, lights: true, light: true })
	expect(lights(part("top-bar", "header")).attrs).toMatchObject({ "padding-left": "68", left: "8" })
	// The bar's own ink rings what the keyboard is on, whatever the page's colour.
	expect(compute(part("icon-button", "button"), bar).attrs).toMatchObject({
		color: "bar-muted",
		hoverColor: "bar-text",
		focusRing: "2 -2 bar-accent",
	})

	const address = compute(part("address loading"), bar)
	expect(address.attrs).toMatchObject({
		height: "28",
		radius: "8",
		hover: "bar-hover",
		loadingBar: "bar-accent",
	})
	expect(address.attrs.shine).toBeUndefined()
	const site = compute(part("address-site", "button"), address)
	expect(site.attrs.line).toBe("1")
	expect(site.attrs.minWidth).toBeUndefined()
	// The title reads at rest and the path under the pointer, both in the muted ink.
	expect(compute(part("address-title", "span"), site).attrs).toMatchObject({
		color: "bar-muted",
		run: "1",
		swap: "rest",
	})
	expect(compute(part("address-path", "span"), site).attrs).toMatchObject({ run: "1", swap: "hover" })
	// The buttons wait out of flow at the address's end until the pointer is on it, or they are open.
	expect(compute(part("address-actions"), address).attrs).toMatchObject({ reveal: "1", tucked: "3 6" })
	const open = compute(part("address-actions open"), address)
	expect(open.attrs.reveal).toBeUndefined()
	expect(open.attrs.tucked).toBeUndefined()
	expect(compute(part("address-button active", "button"), open).attrs).toMatchObject({
		fill: "bar-card",
		color: "bar-accent",
		radius: "8",
		shadow: "card",
		shadowScheme: "bar-scheme",
	})
	expect(compute(part("address-button copied", "button"), open).attrs.color).toBe("bar-accent")

	// While the palette edits it the whole URL shows, ringed in the bar's ink.
	const editing = compute(part("address editing"), bar)
	expect(editing.attrs).toMatchObject({ fill: "bar-card", shadow: "card", shadows: "0 0 0 2 bar-accent" })
	const edited = compute(part("address-site", "button"), editing)
	expect(compute(part("address-title", "span"), edited).attrs.hidden).toBe("1")
	expect(compute(part("address-path", "span"), edited).attrs.swap).toBeUndefined()

	expect(compute(part("content", "main"), app).attrs).toMatchObject({
		"padding-top": "42",
		card: "8 8 8 10",
	})
	expect(compute(part("split-pane")).attrs.shadow).toBeUndefined()
})

it("washes the start page's field and hovers in ink when no page colour is known", () => {
	const [theme] = PRESET_THEMES
	if (!theme) throw new Error("no preset theme")
	// The bar and the start page are the white surface: a white wash on it would not show.
	const light = themePaint({ backdrop: backdropOf(theme, "Light"), page: null })
	expect(light).toMatchObject({ surface: "#ffffff", "bar-hover": "#0000000d", "bar-pressed": "#00000017" })
	expect(light["ink-hover"]).toBe("#ffffff61")
	// On the dark surface the white washes show, as they do on the sidebar.
	const dark = themePaint({ backdrop: backdropOf(theme, "Dark"), page: null })
	expect(dark["bar-hover"]).toBe(dark["ink-hover"])
	expect(dark["bar-pressed"]).toBe(dark["ink-pressed"])
})

it("gives the bar the scheme, accent and warning ink of the page it sits on", () => {
	const [theme] = PRESET_THEMES
	if (!theme) throw new Error("no preset theme")
	const light = backdropOf(theme, "Light")
	const plain = themePaint({ backdrop: light, page: null })
	expect(plain).toMatchObject({
		"bar-scheme": "light",
		"bar-warning": plain["ink-warning"],
		"window-idle": "#0000001f",
	})
	expect(plain["bar-accent"]).toBe(plain["ink-accent"])
	// A dark page under a light theme: white ink, the dark scheme's warning, and a pressed wash for cards.
	const blue = themePaint({ backdrop: light, page: "#1d4ed8" })
	expect(blue).toMatchObject({
		scheme: "light",
		"bar-scheme": "dark",
		"bar-accent": "#ffffff",
		"bar-card": blue["bar-pressed"],
		"ink-warning": "#b3261e",
		"bar-warning": "#ff9c8f",
	})
	const white = themePaint({ backdrop: backdropOf(theme, "Dark"), page: "#ffffff" })
	expect(white).toMatchObject({
		scheme: "dark",
		"bar-scheme": "light",
		"bar-warning": "#b3261e",
		"ink-shine": "#ffffff",
		"window-idle": "#ffffff2e",
	})
	// The root's own attributes are the palette: no role may be named as an attribute that draws.
	for (const drawn of ["shine", "loadingBar", "card", "shadow"]) expect(plain[drawn]).toBeUndefined()
})

it("draws the window's theme as solid as Settings says, with a veil behind the sidebar's text", () => {
	const [theme] = PRESET_THEMES
	if (!theme) throw new Error("no preset theme")
	const solid = themePaint({ backdrop: backdropOf(theme, "Light"), page: null })
	expect(solid).toMatchObject({ windowOpacity: "1", "window-veil": "#ffffff00" })
	const clear = themePaint({ backdrop: backdropOf(theme, "Dark"), page: null, opacity: 0.3 })
	expect(clear.windowOpacity).toBe("0.3")
	// Black, for a dark theme, and strong enough to keep its text readable over a white desktop.
	expect(clear["window-veil"]).toMatch(/^#000000[0-9a-f]{2}$/)
	expect(parseInt(clear["window-veil"]?.slice(7) ?? "0", 16)).toBeGreaterThan(128)
	const sidebar = compileStyles(styleEnvironment(null))({
		tag: "nav",
		attrs: new Map([["class", "sidebar"]]),
	})
	expect(sidebar.attrs.fill).toBe("window-veil")
})

it("shows the window's opacity only where the host lets the desktop through", () => {
	const browser = (windowTranslucency: "Live" | "AfterRestart" | "Unsupported") => ({
		windowOpacity: 0.4,
		windowTranslucency,
	})
	expect(shownWindowOpacity(browser("Live"))).toBe(0.4)
	expect(shownWindowOpacity(browser("AfterRestart"))).toBe(1)
	expect(shownWindowOpacity(browser("Unsupported"))).toBe(1)
	expect(shownWindowOpacity(null)).toBe(1)
})

it("marks a pinned extension's button as an anchor, so its popup hangs from where it is", () => {
	const compute = compileStyles(styleEnvironment(null))
	const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
	// Rune sends a part's box with its click only when it is an anchor: without one, `measure` reads an
	// empty box and the popup opens in the window's corner.
	expect(compute(part("extension-action", "button")).attrs.anchor).toBe("1")
	expect(compute(part("icon-button", "button")).attrs.anchor).toBeUndefined()
})

it("keeps the Favorites' columns at the width a drag of the sidebar's edge began at", () => {
	const grid = (attrs: Record<string, string>) => {
		sidebarGeometry(["favorites"], attrs, 164, 5)
		return attrs.columns
	}
	expect(grid({})).toBe("2")
	expect(grid({ columnsAt: "260" })).toBe("3")
})

it("sizes the carried tab as a row the sidebar's width and as a tile the grid's would be with it in", () => {
	const card = (classes: string[], attrs: Record<string, string> = {}) => {
		sidebarGeometry(classes, attrs, 260)
		return attrs.width
	}
	expect(card(["drag-ghost"])).toBe("244")
	expect(card(["drag-ghost", "drag-ghost-tile"], { favorites: "3" })).toBe(
		String(sidebarFavoriteWidth(3, 260)),
	)
})

it("draws Arc's indigo dark swatch with the tones measured on Arc's sidebar, and no other theme so", () => {
	const backdrop = { colors: ["#191724"], intensity: 0.85, grain: 0, scheme: "Dark" } as const
	const arc = themePaint({ backdrop, page: null, origin: "Arc" })
	expect(arc).toMatchObject({
		fill: "#0e0e20",
		end: "#150e20",
		"ink-text": "#dedfff",
		"ink-hover": "#ffffff1a",
		"ink-pressed": "#ffffff30",
	})
	// The same colours made in Bark, or Arc's at another strength, keep the theme's own paint.
	const own = themePaint({ backdrop, page: null, origin: "Custom" })
	expect(own.fill).not.toBe("#0e0e20")
	expect(own["ink-text"]).not.toBe("#dedfff")
	expect(
		themePaint({ backdrop: { ...backdrop, intensity: 0.5 }, page: null, origin: "Arc" }).fill,
	).not.toBe("#0e0e20")
	// The top bar keeps the theme's ink.
	expect(arc["bar-text"]).toBe(own["bar-text"])
})
