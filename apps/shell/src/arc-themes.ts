/**
 * Reads the themes of Arc's spaces from Arc's `StorableSidebar.json` (in `~/Library/Application
 * Support/Arc`), so they can be used in Bark. Each space with a theme becomes one Bark theme named after
 * it. Arc keeps a space's theme as `customInfo.windowTheme.background`: `single` is one look in light
 * and dark mode, `appearanceBased` one for each. Each look is one colour (`blendedSingleColor`) or a
 * gradient (`blendedGradient`), with an intensity, grain (`noiseFactor`) and the appearance the content
 * on it uses.
 */
import { type Backdrop, MAX_THEME_COLORS, type Theme, ThemeColor, ThemeId, ThemeLook } from "@bark/protocol"
import { Option, Schema } from "effect"

/** Arc's colours are extended sRGB: a channel can fall a little outside 0–1, so it is clamped. */
const ArcColor = Schema.Struct({
	red: Schema.Finite,
	green: Schema.Finite,
	blue: Schema.Finite,
	alpha: Schema.optionalKey(Schema.Finite),
})
type ArcColor = typeof ArcColor.Type

const ArcModifiers = Schema.Struct({
	intensityFactor: Schema.optionalKey(Schema.Finite),
	noiseFactor: Schema.optionalKey(Schema.Finite),
})
type ArcModifiers = typeof ArcModifiers.Type

const ArcFill = Schema.Union([
	Schema.Struct({
		blendedSingleColor: Schema.Struct({
			_0: Schema.Struct({ color: ArcColor, modifiers: Schema.optionalKey(ArcModifiers) }),
		}),
	}),
	Schema.Struct({
		blendedGradient: Schema.Struct({
			_0: Schema.Struct({
				baseColors: Schema.Array(ArcColor),
				overlayColors: Schema.optionalKey(Schema.Array(ArcColor)),
				modifiers: Schema.optionalKey(ArcModifiers),
			}),
		}),
	}),
])
type ArcFill = typeof ArcFill.Type

const ArcBackground = Schema.Struct({
	contentOverBackgroundAppearance: Schema.Literals(["light", "dark"]),
	style: Schema.Struct({ color: Schema.Struct({ _0: ArcFill }) }),
})
type ArcBackground = typeof ArcBackground.Type

const ArcWindowBackground = Schema.Union([
	Schema.Struct({ single: Schema.Struct({ _0: ArcBackground }) }),
	Schema.Struct({ appearanceBased: Schema.Struct({ light: ArcBackground, dark: ArcBackground }) }),
])

const ArcSemanticPalette = Schema.Struct({
	appearanceBased: Schema.optionalKey(
		Schema.Struct({
			light: Schema.optionalKey(Schema.Struct({ background: Schema.optionalKey(ArcColor) })),
			dark: Schema.optionalKey(Schema.Struct({ background: Schema.optionalKey(ArcColor) })),
		}),
	),
})
type ArcSemanticPalette = typeof ArcSemanticPalette.Type

const ArcSpace = Schema.Struct({
	id: Schema.String,
	title: Schema.optionalKey(Schema.String),
	customInfo: Schema.Struct({
		windowTheme: Schema.Struct({
			background: ArcWindowBackground,
			semanticColorPalette: Schema.optionalKey(ArcSemanticPalette),
		}),
	}),
})

/**
 * The file, down to the spaces. Arc lists each space after its id, so `spaces` mixes strings and
 * objects, and a space without a theme has no `windowTheme`: each is decoded on its own and the rest
 * skipped.
 */
const ArcSidebar = Schema.fromJsonString(
	Schema.Struct({
		sidebar: Schema.Struct({
			containers: Schema.Array(
				Schema.Struct({ spaces: Schema.optionalKey(Schema.Array(Schema.Json)) }),
			),
		}),
	}),
)

const decodeSidebar = Schema.decodeUnknownOption(ArcSidebar)
const decodeSpace = Schema.decodeUnknownOption(ArcSpace)
const decodeColor = Schema.decodeUnknownSync(ThemeColor)

const channel = (value: number) =>
	Math.round(Math.min(1, Math.max(0, value)) * 255)
		.toString(16)
		.padStart(2, "0")

const hexOf = ({ red, green, blue }: ArcColor) =>
	decodeColor(`#${channel(red)}${channel(green)}${channel(blue)}`)

const fraction = (value: number | undefined, fallback: number) =>
	value === undefined ? fallback : Math.min(1, Math.max(0, value))

/** A gradient's colours: the ones picked on the wheel, then those blended over them, without the clear ones. */
const fillColors = (fill: ArcFill): ReadonlyArray<ArcColor> =>
	"blendedSingleColor" in fill
		? [fill.blendedSingleColor._0.color]
		: [...fill.blendedGradient._0.baseColors, ...(fill.blendedGradient._0.overlayColors ?? [])]

const fillModifiers = (fill: ArcFill): ArcModifiers | undefined =>
	"blendedSingleColor" in fill ? fill.blendedSingleColor._0.modifiers : fill.blendedGradient._0.modifiers

const backdropOf = ({ contentOverBackgroundAppearance, style }: ArcBackground): Backdrop | undefined => {
	const fill = style.color._0
	const colors = [
		...new Set(
			fillColors(fill)
				.filter((color) => (color.alpha ?? 1) > 0)
				.map(hexOf),
		),
	].slice(0, MAX_THEME_COLORS)
	if (colors.length === 0) return undefined
	const modifiers = fillModifiers(fill)
	return {
		colors,
		intensity: fraction(modifiers?.intensityFactor, 1),
		grain: fraction(modifiers?.noiseFactor, 0),
		scheme: contentOverBackgroundAppearance === "dark" ? "Dark" : "Light",
	}
}

const lookOf = (
	background: typeof ArcWindowBackground.Type,
	palette?: ArcSemanticPalette,
): ThemeLook | undefined => {
	if ("single" in background) {
		const backdrop = backdropOf(background.single._0)
		if (backdrop === undefined) return undefined
		const lightBg = palette?.appearanceBased?.light?.background
		const darkBg = palette?.appearanceBased?.dark?.background
		if (backdrop.scheme === "Light" && darkBg !== undefined) {
			return ThemeLook.cases.Adaptive.make({
				light: backdrop,
				dark: {
					colors: [hexOf(darkBg)],
					intensity: backdrop.intensity,
					grain: backdrop.grain,
					scheme: "Dark",
				},
			})
		}
		if (backdrop.scheme === "Dark" && lightBg !== undefined) {
			return ThemeLook.cases.Adaptive.make({
				light: {
					colors: [hexOf(lightBg)],
					intensity: backdrop.intensity,
					grain: backdrop.grain,
					scheme: "Light",
				},
				dark: backdrop,
			})
		}
		return ThemeLook.cases.Fixed.make({ backdrop })
	}
	const light = backdropOf(background.appearanceBased.light)
	const dark = backdropOf(background.appearanceBased.dark)
	return light === undefined || dark === undefined
		? undefined
		: ThemeLook.cases.Adaptive.make({ light, dark })
}

/** The id an Arc space's theme has in Bark: importing again replaces it rather than adding a copy. */
export const arcThemeId = (spaceId: string) => ThemeId.make(`arc-${spaceId}`)

/**
 * The themes of the spaces in an Arc `StorableSidebar.json`, in Arc's order, or `None` when the text is
 * not that file.
 *
 * BOUNDARY: `text` is a file from disk; it is decoded with Schemas.
 */
export const arcThemes = (text: string): Option.Option<ReadonlyArray<Theme>> =>
	Option.map(decodeSidebar(text), ({ sidebar }) => {
		const spaces = sidebar.containers.flatMap((container) => container.spaces ?? [])
		const themes: Array<Theme> = []
		// An untitled space shows as "Space" in Arc; numbered here so the theme panel tells them apart.
		let untitled = 0
		for (const raw of spaces) {
			const space = decodeSpace(raw)
			if (Option.isNone(space)) continue
			const { background, semanticColorPalette } = space.value.customInfo.windowTheme
			const look = lookOf(background, semanticColorPalette)
			if (look === undefined) continue
			const title = space.value.title?.trim() ?? ""
			const name = title === "" ? `Arc Space ${++untitled}` : title
			themes.push({ id: arcThemeId(space.value.id), name, origin: "Arc", look })
		}
		return themes
	})
