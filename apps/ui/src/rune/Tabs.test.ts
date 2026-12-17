import { expect, it } from "vitest"
import { backdropOf, DEFAULT_THEME } from "@bark/protocol"
import { compileStyles, styleEnvironment, themePaint } from "./Styles.ts"

type Computed = ReturnType<ReturnType<typeof compileStyles>>
const environment = { hidden: false, top: false, lights: false, light: true }
const part = (name: string, tag = "div", extra: ReadonlyArray<readonly [string, string]> = []) => ({
	tag,
	attrs: new Map([["class", name], ...extra]),
})
/** The last of `parts`, each computed inside the one before it. */
const nested = (
	compute: ReturnType<typeof compileStyles>,
	...parts: ReadonlyArray<ReturnType<typeof part>>
): Computed => {
	let at: Computed | undefined
	for (const each of parts) at = compute(each, at)
	if (at === undefined) throw new Error("no part")
	return at
}

it("sizes a tab row from its rule and takes the close button out of it until it is pointed at", () => {
	const compute = compileStyles(environment)
	const row = compute(part("tab", "li"))
	expect(row.attrs).toMatchObject({ height: "36", radius: "17", hover: "ink-hover", hot: "1", fades: "1" })
	const select = compute(part("tab-select", "button"), row)
	expect(select.attrs).toMatchObject({ gap: "10", "padding-left": "10", "padding-right": "4", grow: "1" })
	// The title runs to the row's end and fades over its last 16 points, as its mask does.
	expect(
		nested(compute, part("tab", "li"), part("tab-select"), part("tab-title"), part("", "text")).attrs,
	).toMatchObject({ fade: "16" })
	const close = compute(part("tab-close", "button"), row)
	expect(close.attrs).toMatchObject({
		width: "24",
		height: "24",
		radius: "7.8",
		collapse: "4",
		reveal: "1",
		color: "ink-muted",
		hoverColor: "ink-text",
	})
	expect(compute(part("close-morph", "span"), close).attrs).toMatchObject({
		glyph: "close-bars",
		width: "14",
		color: "ink-muted",
		hoverColor: "ink-text",
	})
	const keep = compute(part("tab-close keeps", "button"), row)
	expect(compute(part("close-morph", "span"), keep).attrs.glyph).toBe("close-level")
	const sound = compute(part("tab-sound", "button"), row)
	expect(sound.attrs).toMatchObject({ width: "24", height: "24", radius: "8" })
	expect(compute(part("icon icon-sound", "span"), sound).attrs).toMatchObject({ width: "14", height: "14" })
})

it("raises the open tab as a card with no hover of its own, and tints its close button's", () => {
	const compute = compileStyles(environment)
	const row = compute(part("tab active", "li"))
	expect(row.attrs).toMatchObject({ fill: "ink-card", shadow: "card", fades: "1" })
	expect(row.attrs.hover).toBeUndefined()
	expect(compute(part("tab-close", "button"), row).attrs.hover).toBe("ink-text@0.08")
	// A row a tab would fold into, and the lines that say where one would land.
	expect(compute(part("tab drop-onto", "li")).attrs).toMatchObject({
		fill: "ink-accent@0.16",
		ringWidth: "1.5",
	})
	expect(compute(part("tab drop-before", "li")).attrs.before).toBe("6 -2 6 - - 2 1 ink-accent")
	expect(compute(part("tab drop-after", "li")).attrs.after).toBe("6 - 6 -2 - 2 1 ink-accent")
})

it("has a folder's header say where it is, for the folder's preview", () => {
	const compute = compileStyles(environment)
	expect(compute(part("pinned-folder-header", "div")).attrs.anchor).toBe("1")
})

it("lights a picked row short of the open tab's card", () => {
	const compute = compileStyles(environment)
	expect(compute(part("tab picked", "li")).attrs.fill).toBe("ink-accent@0.12")
	expect(compute(part("tab active picked", "li")).attrs.fill).toBe("ink-card")
	expect(compute(part("tab", "li")).attrs.fill).toBeUndefined()
})

it("marks one open row for the list to show: not a live folder's item, nor a shut folder's hidden copy", () => {
	const compute = compileStyles(environment)
	const list = (...parts: ReadonlyArray<ReturnType<typeof part>>) =>
		nested(compute, part("profile-pane active"), part("tab-scroll"), ...parts).attrs.follow
	expect(list(part("tab active", "li"))).toBe("1")
	expect(list(part("tab live-folder-item active", "li"))).toBeUndefined()
	expect(list(part("pinned-folder-body folded"), part("tab active", "li"))).toBeUndefined()
	expect(list(part("pinned-folder-body"), part("tab active", "li"))).toBe("1")
	// Another profile's pane, swiped beside the one on screen, has no open row to show.
	expect(nested(compute, part("profile-pane"), part("tab active", "li")).attrs.follow).toBeUndefined()
})

it("shows a press on a row's button over the row's hover, and none on the open tab's card", () => {
	const compute = compileStyles(environment)
	const pressed = "ink-pressed@0.48|ink-pressed@0.35"
	// `.tab:not(.active):has(.tab-select:active)`, `.pinned-folder-header:has(.pinned-folder-toggle:active)`.
	expect(compute(part("tab-select", "button"), compute(part("tab", "li"))).attrs.press).toBe(pressed)
	expect(
		compute(part("pinned-folder-toggle", "button"), compute(part("pinned-folder-header"))).attrs.press,
	).toBe(pressed)
	expect(
		compute(part("tab-select", "button"), compute(part("tab active", "li"))).attrs.press,
	).toBeUndefined()
	expect(compute(part("new-tab", "button")).attrs.press).toBe("ink-pressed")
})

it("gives Today the list's room under its tabs to drop on, and never less than its tabs take", () => {
	const compute = compileStyles(environment)
	const zone = compute(part("today-zone"))
	// `flex: 1 0 auto`: grown, and `rigid` so a long list above it does not squeeze it.
	expect(zone.attrs).toMatchObject({ grow: "1", rigid: "1" })
	expect(zone.attrs.minHeight).toBeUndefined()
	// `min-height: 36px`, a row to drop on with no tabs, kept by its list.
	expect(compute(part("tabs", "ul"), zone).attrs.minHeight).toBe("36")
	expect(compute(part("tabs", "ul"), compute(part("pinned-zone"))).attrs.minHeight).toBeUndefined()
})

it("draws a Favorite's tile in its icon's colour, and in the theme's accent without one", () => {
	const compute = compileStyles(environment)
	const tile = (classes: string, tint?: string) =>
		nested(
			compute,
			part(classes, "li", tint === undefined ? [] : [["bark-tint", tint]]),
			part("favorite-select", "button"),
		)
	const rest = tile("favorite")
	expect(rest.attrs).toMatchObject({
		height: "47",
		radius: "17",
		corners: "round",
		fill: "ink-field",
		shadow: "field",
		hover: "favorite-hover",
		pressScale: "0.98",
	})
	// Arc's open tile is still: a thin outline, and no metal that turns.
	const open = tile("favorite active")
	expect(open.attrs).toMatchObject({ fill: "favorite-card", ring: "favorite-ring", ringWidth: "1" })
	expect(open.attrs.metal).toBeUndefined()
	expect(open.attrs.shadows?.split(";")).toEqual([
		"0 0 0 2 favorite-halo",
		"0 4 12 -2 favorite-shadow",
		"0 1 0 0 #ffffffb3 inset",
	])
	expect(open.attrs.shadow).toBeUndefined()
	expect(open.attrs.hover).toBeUndefined()
	// A vivid icon rings in its own hue, and each colour keeps its own tiles.
	const green = tile("favorite tinted active", "#22aa55")
	expect(green.attrs.ring).toMatch(/^#[0-9a-f]{8}$/)
	expect(green.attrs.ring).not.toBe(tile("favorite tinted active", "#2255cc").attrs.ring)
	// Arc's tiles hold a 16 icon, the open one's no larger.
	expect(compute(part("favicon", "img"), open).attrs).toMatchObject({
		width: "16",
		radius: "4",
		scale: "1",
	})
	expect(compute(part("favicon", "img"), rest).attrs.scale).toBe("1")
	// A white icon would vanish on a light card: it is inverted to the theme's ink.
	expect(compute(part("favicon", "img"), tile("favorite icon-light")).attrs.invert).toBe("0.88")
	expect(compute(part("favicon", "img"), tile("favorite icon-dark")).attrs.invert).toBeUndefined()
	const dark = compileStyles({ ...environment, light: false })
	const darkTile = nested(dark, part("favorite icon-dark", "li"), part("favorite-select", "button"))
	expect(dark(part("favicon", "img"), darkTile).attrs.invert).toBe("1")
})

it("gives the theme the roles its Favorites and the agent's orb are painted in", () => {
	for (const scheme of ["Light", "Dark"] as const) {
		const paint = themePaint({ backdrop: backdropOf(DEFAULT_THEME, scheme), page: null })
		for (const role of ["ring", "hover", "card", "halo", "shadow"])
			expect(paint["favorite-" + role]).toMatch(/^#[0-9a-f]{8}$/)
		expect(paint["orb-core"]).toMatch(/^#[0-9a-f]{8}$/)
		expect(paint["orb-glow"]).toMatch(/^#[0-9a-f]{8}$/)
	}
	const compute = compileStyles(environment)
	const orb = compute(part("agent-orb", "span")).attrs
	expect(orb).toMatchObject({ width: "16", height: "16", radius: "8", breathe: "0.72 2.4" })
	expect(orb.shadows).toContain("orb-core")
})

it("opens the empty zones as dashed targets and lets the Favorites scroll with room for the halo", () => {
	const compute = compileStyles(environment)
	expect(compute(part("favorites-zone empty")).attrs).toMatchObject({
		height: "47",
		radius: "17",
		dash: "1.5 ink-line 3 3",
	})
	expect(compute(part("favorites-zone empty")).attrs.fill).toBeUndefined()
	expect(compute(part("pinned-zone empty")).attrs).toMatchObject({ height: "36", radius: "17" })
	const zone = compute(part("favorites-zone")).attrs
	expect(zone).toMatchObject({
		scroll: "1",
		"padding-left": "7",
		"margin-left": "-7",
		"padding-bottom": "10",
	})
	expect(zone.maxHeight).toBeUndefined()
	expect(compute(part("zone-hint", "span")).attrs).toMatchObject({ color: "ink-muted", size: "11" })
})

it("ends the divider's line under Clear and pins Clear past its end", () => {
	const compute = compileStyles(environment)
	const divider = compute(part("divider"))
	expect(divider.attrs).toMatchObject({ height: "15", "margin-left": "10", "margin-right": "10" })
	expect(compute(part("", "hr"), divider).attrs).toMatchObject({
		yields: "48",
		fill: "ink-line",
		grow: "1",
	})
	const clear = compute(part("clear", "button"), divider)
	expect(clear.attrs).toMatchObject({ pin: "- 1.5 -8 1.5", reveal: "1", size: "11", hover: "ink-pressed" })
	expect(compute(part("icon icon-clear", "span"), clear).attrs).toMatchObject({ width: "12", height: "12" })
	const fresh = compute(part("new-tab", "button"))
	expect(fresh.attrs).toMatchObject({
		height: "36",
		"margin-bottom": "5",
		color: "ink-muted",
		hoverColor: "ink-text",
	})
	expect(compute(part("icon icon-plus", "span"), fresh).attrs.glyph).toBe("new-tab-icon-plus")
	// While ⌘T's bar is open it is drawn as the open row, as Arc draws it.
	expect(compute(part("new-tab opening", "button")).attrs).toMatchObject({
		fill: "ink-card",
		shadow: "card",
		color: "ink-text",
	})
})

it("draws a group's rail and dot in its colour and a split's parts as equal columns", () => {
	const compute = compileStyles(environment)
	const group = compute(part("tab-group group-blue", "li"))
	expect(group.attrs.before).toBe("0 6 - 6 3 - 1.5 #3b82f6")
	const dot = nested(
		compute,
		part("tab-group group-blue", "li"),
		part("tab-group-header"),
		part("tab-group-toggle", "button"),
		part("tab-group-dot", "span"),
	)
	expect(dot.attrs).toMatchObject({ width: "8", height: "8", radius: "4", fill: "#3b82f6" })
	expect(compute(part("tab-group-toggle", "button")).attrs).toMatchObject({
		size: "12",
		weight: "600",
		color: "ink-muted",
	})
	expect(compute(part("tabs tab-group-tabs", "ul")).attrs["padding-left"]).toBe("6")

	const parts = nested(compute, part("tab split-row active", "li"), part("split-parts", "ul"))
	expect(parts.attrs.columns).toBe("each")
	const focused = compute(part("split-part focused", "li"), parts)
	const other = compute(part("split-part", "li"), parts)
	expect(other.attrs).toMatchObject({ between: "0 10 - 10 1 - 0 ink-line", hot: "1", shrink: "1" })
	expect(other.attrs.fill).toBeUndefined()
	// In the split on screen the focused tab reads at full strength and the others muted.
	expect(compute(part("tab-select", "button"), focused).attrs.color).toBeUndefined()
	expect(compute(part("tab-select", "button"), other).attrs).toMatchObject({ color: "ink-muted", gap: "8" })
	expect(compute(part("tab-close", "button"), other).attrs).toMatchObject({ width: "20", collapse: "2" })
})

it("styles folders and live folders from their rules", () => {
	const compute = compileStyles(environment)
	const header = compute(part("pinned-folder-header"))
	expect(header.attrs).toMatchObject({ height: "36", radius: "17", hover: "ink-hover" })
	const toggle = compute(part("pinned-folder-toggle", "button"), header)
	expect(toggle.attrs).toMatchObject({ "padding-left": "10", "padding-right": "10", gap: "10" })
	expect(compute(part("icon icon-folder", "span"), toggle).attrs.color).toBe("ink-muted")
	expect(compute(part("pinned-folder-header drop-into")).attrs).toMatchObject({
		fill: "ink-accent@0.16",
		ring: "ink-accent",
	})
	expect(compute(part("tabs pinned-folder-children", "ul")).attrs).toMatchObject({
		"padding-left": "14",
		"margin-top": "2",
	})
	expect(compute(part("pinned-folder-empty", "span")).attrs).toMatchObject({ height: "28", size: "12" })
	expect(compute(part("pinned-folder-input", "input")).attrs).toMatchObject({
		height: "26",
		fill: "ink-palette",
		ring: "ink-accent",
		ringWidth: "1.5",
		selection: "ink-accent",
	})

	const live = compute(part("live-folder-toggle", "button"), compute(part("live-folder-header")))
	expect(live.attrs).toMatchObject({ weight: "600", "padding-left": "8" })
	expect(compute(part("icon icon-folder", "span"), live).attrs).toMatchObject({
		width: "18",
		color: "ink-accent",
	})
	expect(compute(part("live-folder-spinner", "span")).attrs).toMatchObject({
		width: "12",
		spinner: "1",
		spinnerTrack: "0.4",
	})
	expect(compute(part("live-folder-failed", "span")).attrs).toMatchObject({
		fill: "#ef4444@0.18",
		color: "#650b0b|#ffe2df",
	})
	const glyph = (item: string) =>
		nested(
			compute,
			part("tab live-folder-item " + item, "li"),
			part("tab-select", "button"),
			part("live-folder-item-glyph", "span"),
			part("icon icon-pull-request", "span"),
		).attrs.color
	expect(glyph("")).toBe("#095322")
	expect(glyph("draft")).toBe("ink-muted")
	expect(glyph("review")).toBe("ink-accent")
})

it("keeps the profile's name muted until hovered, and the Private one still", () => {
	const compute = compileStyles(styleEnvironment(null))
	const header = compute(part("profile-header"))
	expect(header.attrs).toMatchObject({
		height: "36",
		radius: "17",
		size: "13",
		hover: "ink-hover",
		hoverColor: "ink-text",
		hot: "1",
		hoverGroup: "1",
	})
	const toggle = compute(part("profile-header-toggle", "button"), header)
	expect(toggle.attrs).toMatchObject({ grow: "1", anchor: "1", gap: "9" })
	const more = compute(part("profile-header-more", "button"), header)
	expect(more.attrs).toMatchObject({
		width: "24",
		height: "24",
		radius: "7",
		anchor: "1",
		collapse: "4",
		reveal: "1",
		hover: "ink-hover",
		hoverColor: "ink-text",
	})
	expect(compute(part("icon icon-more", "span"), more).attrs).toMatchObject({ width: "15", height: "15" })
	const quiet = compute(part("profile-header private"))
	expect(quiet.attrs.hover).toBeUndefined()
	expect(quiet.attrs.hoverColor).toBeUndefined()
	expect(quiet.attrs.hoverGroup).toBeUndefined()
	expect(compute(part("profile-header-name", "span"), quiet).attrs.grow).toBe("1")
	expect(compute(part("private-note", "span"), quiet).attrs).toMatchObject({ size: "11", weight: "550" })
})

it("draws a pinned tab's way back as Arc's slash beside its icon, and hides the slash under the pointer", () => {
	const compute = compileStyles(environment)
	const row = compute(part("tab active", "li"))
	const home = compute(part("tab-home", "button"), row)
	expect(home.attrs).toMatchObject({ gap: "4", "padding-left": "10", hover: "ink-hover" })
	const slash = compute(part("icon icon-slash", "span"), home)
	// Drawn square, as every glyph is, with all but its middle 4 points given back: 4 by 15 in the row.
	expect(slash.attrs).toMatchObject({
		glyph: "icon-slash",
		width: "15",
		height: "15",
		color: "ink-text",
		opacity: "0.3",
		"margin-left": "-5.5",
		"margin-right": "-5.5",
	})
	const hovered = compute(part("tab-home hovered", "button"), row)
	expect(compute(part("icon icon-slash", "span"), hovered).attrs.opacity).toBe("0")
	// The title starts 5 after the slash.
	expect(compute(part("tab-select away", "button"), row).attrs["padding-left"]).toBe("5")
})

it("stacks a pinned tab's title over Back to Pinned URL rather than laying one on the other", () => {
	const compute = compileStyles(environment)
	const text = compute(part("tab-text", "span"), compute(part("tab-select away", "button")))
	expect(text.attrs.axis).toBe("column")
	expect(compute(part("tab-title", "span"), text).attrs.grow).toBeUndefined()
	expect(compute(part("tab-subtitle", "span"), text).attrs).toMatchObject({
		size: "11",
		color: "ink-muted",
	})
})

it("shows the Pinned chevron before the profile's name, and draws Arc's band for a tab held over a collapsed name", () => {
	const compute = compileStyles(styleEnvironment(null))
	const header = compute(part("profile-header collapsed"))
	expect(header.attrs).toMatchObject({ hot: "1", hoverGroup: "1" })
	const toggle = compute(part("profile-header-toggle", "button"), header)
	expect(compute(part("profile-header-name", "span"), toggle).attrs.grow).toBe("1")
	// Arc's space name shows its chevron at rest, where the space's icon would be.
	const chevron = compute(part("profile-chevron", "span"), toggle)
	expect(chevron.attrs.reveal).toBeUndefined()
	expect(chevron.attrs).toMatchObject({ width: "16", "margin-left": "2" })
	expect(compute(part("icon icon-chevron-right", "span"), chevron).attrs).toMatchObject({
		width: "14",
		color: "ink-text@0.45",
	})
	const band = compute(part("profile-header collapsed drop-pin"))
	expect(band.attrs).toMatchObject({ height: "36", radius: "0", fill: "ink-card" })
	expect(band.attrs.hover).toBeUndefined()
})

it("puts a row's speaker beside its icon, out of the row's flow, so the title stays where it is", () => {
	const compute = compileStyles(environment)
	const row = compute(part("tab", "li"))
	const sound = compute(part("tab-sound", "button"), row)
	expect(sound.attrs).toMatchObject({ width: "24", height: "24", radius: "8", pin: "34 6 - -" })
	expect(sound.attrs.breathe).toBe("0.68 1.6")
	expect(compute(part("tab-sound muted", "button"), row).attrs.breathe).toBeUndefined()
	const select = compute(part("tab-select with-sound", "button"), row)
	expect(compute(part("tab-title", "span"), select).attrs["margin-left"]).toBe("26")
	expect(
		compute(part("tab-title", "span"), compute(part("tab-select", "button"), row)).attrs["margin-left"],
	).toBeUndefined()
})
