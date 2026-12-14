/**
 * Turns a theme's backdrop into what `styles.css` paints with: the window's fill and grain, the
 * appearance the sidebar draws in, and text, accent and panel colours tinted with the theme's hue.
 * The rest of the sidebar's tokens are white and black veils over the fill, so they suit any colour.
 * Also where a colour sits on the theme editor's colour pad, and the colour at a point of it.
 */
import {
	type Backdrop,
	backdropOf,
	type BrowserState,
	DEFAULT_THEME,
	type HapticPattern,
	type Hsl,
	lightnessFor,
	type Scheme,
	hexOf,
	hexOfHsl,
	hslOfHex,
	rgbOf,
	type Theme,
	type ThemeColor,
	MIN_WINDOW_OPACITY,
} from "@bark/protocol"
import { luminanceOf } from "./contrast.ts"

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const css = ({ h, s, l }: Hsl, alpha = 1) =>
	`hsl(${h.toFixed(1)} ${(s * 100).toFixed(1)}% ${(l * 100).toFixed(1)}%${alpha < 1 ? ` / ${alpha.toFixed(3)}` : ""})`

/** The colours' average, as one solid colour: what sits behind text drawn over the fill. */
export const averageColor = (colors: ReadonlyArray<ThemeColor>): ThemeColor => {
	const rgbs = colors.map(rgbOf)
	const mean = (pick: (rgb: (typeof rgbs)[number]) => number) =>
		rgbs.reduce((sum, rgb) => sum + pick(rgb), 0) / Math.max(1, rgbs.length)
	return hexOf({ r: mean((c) => c.r), g: mean((c) => c.g), b: mean((c) => c.b) })
}

/** A colour to add next to `color` in the theme editor: the same, a step round the wheel. */
export const nextColor = (color: ThemeColor): ThemeColor => {
	const hsl = hslOfHex(color)
	return hexOfHsl({ ...hsl, h: (hsl.h + 40) % 360, s: Math.max(hsl.s, 0.4) })
}

/** What a theme's colours fade into as its intensity drops: near white when light, near black when dark. */
const NEUTRAL = { Light: "#f4f4f3", Dark: "#1c1c1e" } as const

/** Move only as far towards black or white as the surface needs, retaining hue and saturation. */
const fitLightness = (color: Hsl, towards: number, fits: (hex: ThemeColor) => boolean): Hsl => {
	if (fits(hexOfHsl(color))) return color
	let near = color.l
	let far = towards
	for (let i = 0; i < 9; i++) {
		const l = (near + far) / 2
		if (fits(hexOfHsl({ ...color, l }))) far = l
		else near = l
	}
	return { ...color, l: far }
}

/**
 * Bound each stop, including imported colours that disagree with the scheme. Weighted sRGB stays
 * linear through gradient interpolation, so a light gradient cannot dip below its stops' lower
 * bound (0.70 corresponds to 0.448 relative luminance). Dark blends cannot exceed their brightest
 * stop's luminance. Leave headroom for the white glow and active card over a dark sidebar.
 */
const readableStop = (color: ThemeColor, scheme: Scheme) => {
	const fits = (hex: ThemeColor) => {
		if (scheme === "Dark") return luminanceOf(hex) <= 0.06
		const { r, g, b } = rgbOf(hex)
		return 0.2126 * r + 0.7152 * g + 0.0722 * b >= 0.7 * 255
	}
	return fits(color) ? color : hexOfHsl(fitLightness(hslOfHex(color), scheme === "Light" ? 1 : 0, fits))
}

/**
 * The colours as the window shows them, as Arc's are: blended with the scheme's neutral by the
 * intensity, preserving the chosen colours wherever they support the scheme's ink.
 */
export const blendedColors = ({ colors, intensity, scheme }: Backdrop): ReadonlyArray<ThemeColor> => {
	const amount = clamp(intensity, 0, 1)
	const neutral = rgbOf(NEUTRAL[scheme])
	return colors.map((color) => {
		const rgb = rgbOf(color)
		const mix = (pick: (value: typeof rgb) => number) =>
			pick(neutral) + (pick(rgb) - pick(neutral)) * amount
		return readableStop(hexOf({ r: mix((c) => c.r), g: mix((c) => c.g), b: mix((c) => c.b) }), scheme)
	})
}

/**
 * The window's fill, solid, in the blended colours: one colour is flat; two pool from opposite corners
 * over a diagonal between them, so the blend reads as a soft mesh rather than a band; three blend from
 * the corners into the middle one, as Arc's gradients do.
 */
export const backdropFill = (backdrop: Backdrop): string => fillOf(blendedColors(backdrop))

const fillOf = ([first, second, third]: ReadonlyArray<ThemeColor>): string => {
	if (second === undefined) return `linear-gradient(${first}, ${first})`
	if (third === undefined)
		return [
			`radial-gradient(140% 90% at 0% 0%, ${first}, transparent 70%)`,
			`radial-gradient(140% 90% at 100% 100%, ${second}, transparent 70%)`,
			`linear-gradient(155deg, ${first}, ${second})`,
		].join(", ")
	return [
		`radial-gradient(130% 80% at 0% 0%, ${first}, transparent 75%)`,
		`radial-gradient(130% 80% at 100% 100%, ${third}, transparent 75%)`,
		`linear-gradient(${second}, ${second})`,
	].join(", ")
}

/** The most colourful of the colours, which the accent is made from. */
const liveliest = (colors: ReadonlyArray<ThemeColor>): Hsl =>
	colors
		.map(hslOfHex)
		.reduce((best, hsl) =>
			hsl.s * (1 - Math.abs(2 * hsl.l - 1)) > best.s * (1 - Math.abs(2 * best.l - 1)) ? hsl : best,
		)

/**
 * How strongly the grain shows. Arc's grain is a fine film over the colour that is plain to see at
 * full strength without hiding the colour.
 */
export const grainOpacity = (grain: number) => grain * 0.55

/**
 * The backdrop's accent (`--accent`): grey themes keep a neutral one, coloured ones take their liveliest
 * colour, made readable on the sidebar.
 */
export const accentOf = (backdrop: Backdrop): Hsl => accentFor(blendedColors(backdrop), backdrop.scheme)

/** `color` laid over `background` at `alpha`, as the browser composites it. */
const over = (color: ThemeColor, alpha: number, background: ThemeColor): ThemeColor => {
	const fg = rgbOf(color)
	const bg = rgbOf(background)
	const mix = (pick: (rgb: typeof fg) => number) => pick(fg) * alpha + pick(bg) * (1 - alpha)
	return hexOf({ r: mix((c) => c.r), g: mix((c) => c.g), b: mix((c) => c.b) })
}

const contrastOf = (a: ThemeColor, b: ThemeColor) => {
	const [x, y] = [luminanceOf(a) + 0.05, luminanceOf(b) + 0.05]
	return Math.max(x, y) / Math.min(x, y)
}

/** The palette's and the theme editor's surface: the colours' average, nearly white or nearly black. */
const paletteOf = (colors: ReadonlyArray<ThemeColor>, scheme: Scheme): Hsl => {
	const base = hslOfHex(averageColor(colors))
	const tint = Math.min(base.s, 0.35) * 0.6
	return { h: base.h, s: tint, l: scheme === "Light" ? 0.985 : 0.16 }
}

/**
 * What the accent is drawn on besides the palette (`styles.css`): each stop, with the light from above
 * (`.backdrop::before`) and an active card (`--card`) on it, and seen through at the least window opacity
 * against the opposite desktop under its veil.
 */
const accentSurfaces = (colors: ReadonlyArray<ThemeColor>, scheme: Scheme): ReadonlyArray<ThemeColor> => {
	const light = scheme === "Light"
	return [averageColor(colors), ...colors].flatMap((stop) => {
		const glow = over("#ffffff", light ? 0.38 : 0.05, stop)
		const through = over(stop, MIN_WINDOW_OPACITY, light ? "#000000" : "#ffffff")
		return [
			stop,
			glow,
			over("#ffffff", light ? 0.84 : 0.11, glow),
			over(light ? "#ffffff" : "#000000", windowVeil(scheme, MIN_WINDOW_OPACITY), through),
		]
	})
}

/**
 * Margins over WCAG's 3:1 for the sidebar and 4.5:1 for the palette, for the rounding of the colour
 * into CSS.
 */
const SIDEBAR_CONTRAST = 3.1
const PALETTE_CONTRAST = 4.6

/**
 * The accent: the liveliest colour, moved only as far towards black or white as this backdrop's own
 * surfaces need, so a deep dark theme keeps a coloured accent instead of the near white the brightest
 * possible stop would need.
 */
const accentFor = (colors: ReadonlyArray<ThemeColor>, scheme: Scheme): Hsl => {
	const base = hslOfHex(averageColor(colors))
	const lively = liveliest(colors)
	const light = scheme === "Light"
	const accent =
		lively.s < 0.08
			? { h: base.h, s: lively.s, l: light ? 0.3 : 0.8 }
			: {
					h: lively.h,
					s: light ? Math.max(lively.s, 0.5) : Math.max(lively.s, 0.6),
					l: light ? clamp(lively.l, 0.36, 0.5) : clamp(lively.l, 0.62, 0.72),
				}
	const palette = hexOfHsl(paletteOf(colors, scheme))
	const surfaces = accentSurfaces(colors, scheme)
	return fitLightness(
		accent,
		light ? 0 : 1,
		(hex) =>
			contrastOf(hex, palette) >= PALETTE_CONTRAST &&
			contrastOf(hex, over(hex, 0.16, palette)) >= SIDEBAR_CONTRAST &&
			surfaces.every((surface) => contrastOf(hex, surface) >= SIDEBAR_CONTRAST),
	)
}

/**
 * The CSS custom properties, `color-scheme` and the ink a backdrop sets on the element that takes it.
 * `color` and `--line` are set with the rest, not left to inherit: an inherited `color` was resolved
 * further up, against the system appearance and the default theme's `--text`, so a light theme on a dark
 * system would draw the dark scheme's pale ink on its pale surfaces.
 */
export const themeStyle = (backdrop: Backdrop, origin?: Theme["origin"]): Record<string, string> => {
	const colors = blendedColors(backdrop)
	const base = hslOfHex(averageColor(colors))
	const light = backdrop.scheme === "Light"
	const tint = Math.min(base.s, 0.35)
	const text: Hsl = light ? { h: base.h, s: tint, l: 0.12 } : { h: base.h, s: Math.min(tint, 0.3), l: 0.95 }
	const accent = accentFor(colors, backdrop.scheme)
	// Arc exports a semantic surface for this default adaptive swatch. The window itself
	// has a subtle vertical hue shift. Keep user-picked solids and gradients untouched.
	const indigo =
		origin === "Arc" &&
		!light &&
		backdrop.colors.length === 1 &&
		backdrop.colors[0] === "#191724" &&
		backdrop.intensity === 0.85
	return {
		colorScheme: light ? "light" : "dark",
		"--backdrop": indigo ? "linear-gradient(#0e0e20, #150e20)" : fillOf(colors),
		"--top-glow": indigo ? "0" : "1",
		"--sidebar-ink": indigo ? "#dedfff" : css(text),
		"--backdrop-solid": averageColor(colors),
		"--grain": grainOpacity(backdrop.grain).toFixed(3),
		color: "var(--text)",
		"--text": css(text),
		"--text-muted": css(text, light ? 0.82 : 0.9),
		"--hover": light ? "rgb(255 255 255 / 38%)" : "rgb(255 255 255 / 10%)",
		"--pressed": light ? "rgb(255 255 255 / 54%)" : "rgb(255 255 255 / 19%)",
		"--sidebar-shade": light || indigo ? "0" : "0.32",
		"--line": "color-mix(in srgb, var(--text) 12%, transparent)",
		"--accent": css(accent),
		"--focus": "var(--accent)",
		"--palette": css(paletteOf(colors, backdrop.scheme)),
	}
}

/** The theme the window shows, and the backdrop it shows in the system's current appearance. */
export const shownTheme = (browser: BrowserState | null): { theme: Theme; backdrop: Backdrop } => {
	const theme = browser?.themes.find((each) => each.id === browser.themeId) ?? DEFAULT_THEME
	return { theme, backdrop: backdropOf(theme, browser?.appearance ?? "Light") }
}

/**
 * How solid the window's backdrop is drawn: the chosen opacity where the window shows the desktop through
 * it, and solid where it cannot yet, which would show only the window's own plain background.
 */
export const shownWindowOpacity = (
	browser: Pick<BrowserState, "windowOpacity" | "windowTranslucency"> | null,
): number => (browser?.windowTranslucency === "Live" ? browser.windowOpacity : 1)

/**
 * A white or black veil just behind the controls. At window opacity p, even a black desktop
 * behind a light stop of brightness b must give (1 - veil) * p * b + veil >= b. For Dark,
 * use the complementary brightness of the brightest neutral stop over a white desktop.
 */
export const windowVeil = (scheme: Scheme, opacity: number) => {
	const limit = scheme === "Light" ? 0.7 : 0.74
	return (limit * (1 - opacity)) / (1 - limit * opacity)
}

/** A point on the colour pad, each axis from 0 at the left or top to 1. */
export interface PadPoint {
	readonly x: number
	readonly y: number
}

/**
 * Where a colour sits on the colour pad, as on Arc's: the hue goes round the centre, starting with red
 * at the top, and the saturation runs from grey in the centre to full at the edge.
 */
export const padPointOf = (color: ThemeColor): PadPoint => {
	const { h, s } = hslOfHex(color)
	const angle = ((h - 90) * Math.PI) / 180
	return { x: 0.5 + Math.cos(angle) * s * 0.5, y: 0.5 + Math.sin(angle) * s * 0.5 }
}

/** The colour at a point of the pad, keeping the lightness the colour had, so a dark theme stays dark. */
export const colorAtPad = ({ x, y }: PadPoint, lightness: number): ThemeColor => {
	const dx = x - 0.5
	const dy = y - 0.5
	const s = clamp(Math.hypot(dx, dy) * 2, 0, 1)
	const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360
	return hexOfHsl({ h, s, l: lightness })
}

/** The handle nearest `point`, which a press on the pad moves. */
export const nearestHandle = (colors: ReadonlyArray<ThemeColor>, point: PadPoint): number =>
	colors
		.map((color, index) => {
			const at = padPointOf(color)
			return { index, distance: Math.hypot(at.x - point.x, at.y - point.y) }
		})
		.reduce((best, each) => (each.distance < best.distance ? each : best), {
			index: 0,
			distance: Infinity,
		}).index

/** The steps the wave and the dial tap at: the dial's ticks, 5% apart. */
const HAPTIC_STEPS = 20

/**
 * The tap a slide from `from` to `to` makes: a firm one at either end, a step between, and none while it
 * stays within a step.
 */
export const hapticOf = (from: number, to: number): HapticPattern | null => {
	const step = (value: number) => Math.round(clamp(value, 0, 1) * HAPTIC_STEPS)
	if (step(from) === step(to)) return null
	return step(to) === 0 || step(to) === HAPTIC_STEPS ? "Alignment" : "LevelChange"
}

/** The intensity wave's tile: one period, 36 by 22, its crests this far from the middle at full. */
const WAVE_HEIGHT = 8.5

/**
 * The intensity wave's tile as a CSS mask image: a period of a sine whose height follows the intensity,
 * from a straight line at none to `WAVE_HEIGHT` at full.
 */
export const waveMask = (intensity: number): string => {
	const a = WAVE_HEIGHT * clamp(intensity, 0, 1)
	const n = (value: number) => Number(value.toFixed(2))
	// Four quarter periods, each a cubic close to a sine's, from the middle up, down through it and back.
	const path = `M0 11C3 ${n(11 - a * 0.59)} 6 ${n(11 - a)} 9 ${n(11 - a)}S15 ${n(11 - a * 0.59)} 18 11s6 ${n(a)} 9 ${n(a)} 6 ${n(-a * 0.41)} 9 ${n(-a)}`
	const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 36 22' fill='none' stroke='black' stroke-width='2.6' stroke-linecap='round'><path d='${path}'/></svg>`
	return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

/**
 * The colours with colour `index` moved to `point` on the pad. The first colour leads: the others turn
 * round the wheel and move in or out with it, so they keep the same harmony with it. Any colour keeps its
 * lightness, brought into `scheme`'s range, so a light theme stays pale and a dark one deep.
 */
export const movedColors = (
	colors: ReadonlyArray<ThemeColor>,
	index: number,
	point: PadPoint,
	scheme: Scheme,
): ReadonlyArray<ThemeColor> => {
	const moved = colors.map((color, at) =>
		at === index ? colorAtPad(point, lightnessFor(hslOfHex(color).l, scheme)) : color,
	)
	const from = colors[index]
	const to = moved[index]
	if (index !== 0 || from === undefined || to === undefined) return moved
	const before = hslOfHex(from)
	const after = hslOfHex(to)
	// A grey leader has no hue to turn from, so the others keep theirs.
	const turn = before.s < 0.02 ? 0 : after.h - before.h
	return moved.map((color, at) => {
		if (at === 0) return color
		const hsl = hslOfHex(color)
		return hexOfHsl({
			h: (hsl.h + turn + 360) % 360,
			s: clamp(hsl.s + after.s - before.s, 0, 1),
			l: lightnessFor(hsl.l, scheme),
		})
	})
}

/** What a roll of the dice gives the shuffle: each a fraction from 0 to 1. */
export interface Roll {
	readonly hue: number
	readonly spread: number
	readonly saturation: number
}

/** Each colour's lightness in a shuffled theme, by scheme: one middle, one deeper, one lighter. */
const SHUFFLE_LIGHTNESS = { Light: [0.86, 0.79, 0.91], Dark: [0.26, 0.18, 0.3] } as const

/**
 * `count` colours that go together, from a roll: neighbours on the wheel, up to 50° apart, as soft as a
 * theme suits, and as light or deep as `scheme` wants.
 */
export const shuffledColors = (count: number, scheme: Scheme, roll: Roll): ReadonlyArray<ThemeColor> => {
	const hue = roll.hue * 360
	const spread = 15 + roll.spread * 35
	const saturation = scheme === "Light" ? 0.45 + roll.saturation * 0.45 : 0.4 + roll.saturation * 0.3
	const offsets = [0, spread, -spread]
	return SHUFFLE_LIGHTNESS[scheme]
		.slice(0, clamp(count, 1, 3))
		.map((l, index) => hexOfHsl({ h: (hue + (offsets[index] ?? 0) + 360) % 360, s: saturation, l }))
}

/**
 * A Favorite's ring in its icon's main colour, for each scheme the sidebar can draw in: vivid colours
 * keep their hue and are lightened or deepened until they stand out from the sidebar; black and white
 * icons (X's, Notion's) ring in near white on a dark sidebar and near black on a light one.
 */
export const tintStyle = (tint: ThemeColor) => {
	const hsl = hslOfHex(tint)
	const vivid = hsl.s >= 0.2 && hsl.l > 0.08 && hsl.l < 0.95
	const ring = (scheme: Scheme) =>
		vivid
			? css({
					h: hsl.h,
					s: Math.max(hsl.s, 0.55),
					l: scheme === "Light" ? clamp(hsl.l, 0.38, 0.55) : clamp(hsl.l, 0.6, 0.74),
				})
			: css({ h: 0, s: 0, l: scheme === "Light" ? 0.16 : 0.9 })
	return { "--tint-light": ring("Light"), "--tint-dark": ring("Dark") }
}

/**
 * Whether a Favorite's icon is monochrome light or dark, and would vanish against a card of the same
 * tone (a white GitHub icon on a light card, or a black one on a dark card). Vivid and mid-tone icons
 * read on either side, and return `null`.
 */
export const iconTone = (tint: ThemeColor | null): Scheme | null => {
	if (tint === null) return null
	const { s, l } = hslOfHex(tint)
	if (s >= 0.2) return null
	if (l >= 0.85) return "Light"
	if (l <= 0.22) return "Dark"
	return null
}
