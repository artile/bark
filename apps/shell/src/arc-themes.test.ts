import { ThemeLook } from "@bark/protocol"
import { Option } from "effect"
import { describe, expect, it } from "vitest"
import { arcThemeId, arcThemes } from "./arc-themes.ts"

const color = (red: number, green: number, blue: number, alpha = 1) => ({
	red,
	green,
	blue,
	alpha,
	colorSpace: "extendedSRGB",
})

const modifiers = (intensityFactor: number, noiseFactor: number) => ({
	overlay: "grain",
	intensityFactor,
	noiseFactor,
})

type ArcColorJson = ReturnType<typeof color>

/** A theme's fill as Arc writes it: one colour, or a gradient of several. */
interface ArcFillJson {
	readonly blendedSingleColor?: { readonly _0: ArcFillBody }
	readonly blendedGradient?: { readonly _0: ArcFillBody }
}

interface ArcFillBody {
	readonly color?: ArcColorJson
	readonly baseColors?: ReadonlyArray<ArcColorJson>
	readonly overlayColors?: ReadonlyArray<ArcColorJson>
	readonly modifiers: ReturnType<typeof modifiers>
	readonly translucencyStyle?: string
	readonly wheel?: { readonly complimentary: Readonly<Record<string, never>> }
}

const single = (appearance: "light" | "dark", fill: ArcFillJson) => ({
	contentOverBackgroundAppearance: appearance,
	isVibrant: true,
	style: { color: { _0: fill } },
})

/** Spaces as Arc writes them: each after its id, with the theme in `customInfo.windowTheme`. */
const sidebarFile = (spaces: ReadonlyArray<object>) =>
	JSON.stringify({
		version: 1,
		sidebar: {
			containers: [
				{ global: {} },
				{ spaces: spaces.flatMap((space, index) => [`id-${index}`, space]), items: [] },
			],
		},
	})

const solidSpace = {
	id: "SOLID",
	title: "Work",
	customInfo: {
		iconType: { icon: "planet" },
		windowTheme: {
			primaryColorPalette: {},
			background: {
				single: {
					_0: single("dark", {
						blendedSingleColor: {
							_0: {
								color: color(0.147, 0.27, 0.42),
								modifiers: modifiers(0.8, 0.2),
								translucencyStyle: "light",
							},
						},
					}),
				},
			},
		},
	},
}

const adaptiveSpace = {
	id: "ADAPTIVE",
	title: "Home",
	customInfo: {
		windowTheme: {
			background: {
				appearanceBased: {
					light: single("light", {
						blendedGradient: {
							_0: {
								baseColors: [color(0.78, 0.79, 1.01), color(1.02, 0.9, 0.9)],
								overlayColors: [],
								modifiers: modifiers(0.5, 0),
								wheel: { complimentary: {} },
							},
						},
					}),
					dark: single("dark", {
						blendedGradient: {
							_0: {
								baseColors: [color(0.003, 0.008, 0.124), color(0.1, -0.0005, 0.12)],
								modifiers: modifiers(0.8, 0),
							},
						},
					}),
				},
			},
		},
	},
}

const themesOf = (spaces: ReadonlyArray<object>) => Option.getOrThrow(arcThemes(sidebarFile(spaces)))

describe("arcThemes", () => {
	it("reads a one-colour theme with its intensity, grain and appearance", () => {
		expect(themesOf([solidSpace])).toEqual([
			{
				id: arcThemeId("SOLID"),
				name: "Work",
				origin: "Arc",
				look: ThemeLook.cases.Fixed.make({
					backdrop: { colors: ["#25456b"], intensity: 0.8, grain: 0.2, scheme: "Dark" },
				}),
			},
		])
	})

	it("reads a theme for each appearance, clamping Arc's extended colours", () => {
		const [theme] = themesOf([adaptiveSpace])
		expect(theme?.look).toEqual(
			ThemeLook.cases.Adaptive.make({
				light: { colors: ["#c7c9ff", "#ffe6e6"], intensity: 0.5, grain: 0, scheme: "Light" },
				dark: { colors: ["#010220", "#1a001f"], intensity: 0.8, grain: 0, scheme: "Dark" },
			}),
		)
	})

	it("adds a gradient's overlay colours and leaves out clear ones", () => {
		const space = {
			id: "OVERLAY",
			customInfo: {
				windowTheme: {
					background: {
						single: {
							_0: single("light", {
								blendedGradient: {
									_0: {
										baseColors: [color(1, 0, 0)],
										overlayColors: [color(0, 0, 0, 0), color(0, 0, 1)],
										modifiers: modifiers(1, 0.95),
									},
								},
							}),
						},
					},
				},
			},
		}
		const [theme] = themesOf([space])
		expect(theme?.look).toEqual(
			ThemeLook.cases.Fixed.make({
				backdrop: { colors: ["#ff0000", "#0000ff"], intensity: 1, grain: 0.95, scheme: "Light" },
			}),
		)
	})

	it("skips spaces without a theme and numbers untitled ones", () => {
		const untitled = { ...solidSpace, id: "UNTITLED", title: undefined }
		const plain = { id: "PLAIN", title: "No theme", customInfo: {} }
		expect(
			themesOf([plain, untitled, solidSpace, { ...untitled, id: "AGAIN" }]).map(({ name }) => name),
		).toEqual(["Arc Space 1", "Work", "Arc Space 2"])
	})

	it("is None for a file that is not Arc's sidebar", () => {
		expect(Option.isNone(arcThemes("{}"))).toBe(true)
		expect(Option.isNone(arcThemes("not json"))).toBe(true)
	})

	it("turns a single light Arc theme with an appearanceBased dark palette into an Adaptive theme", () => {
		const spaceWithDarkPalette = {
			id: "CATALYST",
			title: "Catalyst",
			customInfo: {
				windowTheme: {
					background: {
						single: {
							_0: single("light", {
								blendedSingleColor: {
									_0: {
										color: color(1, 0.52, 0.34),
										modifiers: modifiers(0.8, 0),
									},
								},
							}),
						},
					},
					semanticColorPalette: {
						appearanceBased: {
							light: { background: color(0.96, 0.92, 0.89) },
							dark: { background: color(0.196, 0.055, 0) },
						},
					},
				},
			},
		}
		const themes = Option.getOrThrow(arcThemes(sidebarFile([spaceWithDarkPalette])))
		expect(themes).toHaveLength(1)
		expect(themes[0]?.look).toEqual(
			ThemeLook.cases.Adaptive.make({
				light: { colors: ["#ff8557"], intensity: 0.8, grain: 0, scheme: "Light" },
				dark: { colors: ["#320e00"], intensity: 0.8, grain: 0, scheme: "Dark" },
			}),
		)
	})
})
