import { type Backdrop, hexOf, hexOfHsl, hslOfHex, rgbOf } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { luminanceOf } from "./contrast.ts"
import {
	averageColor,
	backdropFill,
	colorAtPad,
	hapticOf,
	iconTone,
	movedColors,
	nearestHandle,
	nextColor,
	padPointOf,
	shownWindowOpacity,
	shuffledColors,
	themeStyle,
	tintStyle,
	windowVeil,
} from "./theme.ts"

const backdrop = (overrides: Partial<Backdrop>): Backdrop => ({
	colors: ["#26456b"],
	intensity: 1,
	grain: 0,
	scheme: "Dark",
	...overrides,
})

describe("backdropFill", () => {
	it("fills flat with one colour, solid at full intensity", () => {
		expect(backdropFill(backdrop({}))).toBe("linear-gradient(#26456b, #26456b)")
	})

	it("fades the colours into the scheme's neutral as intensity drops", () => {
		expect(backdropFill(backdrop({ intensity: 0 }))).toBe("linear-gradient(#1c1c1e, #1c1c1e)")
		expect(backdropFill(backdrop({ intensity: 0, scheme: "Light" }))).toBe(
			"linear-gradient(#f4f4f3, #f4f4f3)",
		)
	})

	it("pools two colours from opposite corners and blends three from the corners", () => {
		expect(backdropFill(backdrop({ colors: ["#650000", "#0000aa"] }))).toMatch(
			/^radial-gradient\(.*#650000.*radial-gradient\(.*#0000aa.*linear-gradient\(155deg, #650000, #0000aa\)$/,
		)
		const three = backdropFill(backdrop({ colors: ["#650000", "#004000", "#0000aa"] }))
		expect(three).toMatch(
			/^radial-gradient\(.*#650000.*radial-gradient\(.*#0000aa.*linear-gradient\(#004000/,
		)
	})
})

/** Read back the serialized HSL, including CSS rounding and alpha compositing. */
const token = (style: Record<string, string>, name: string) => {
	const [h, s, l, alpha = 1] = style[name]?.match(/[\d.]+/g)?.map(Number) ?? []
	if (h === undefined || s === undefined || l === undefined) throw new Error(`Invalid HSL token ${name}`)
	return { color: hexOfHsl({ h, s: s / 100, l: l / 100 }), alpha }
}

const over = (color: string, alpha: number, background: string) => {
	const fg = rgbOf(color)
	const bg = rgbOf(background)
	const mix = (key: keyof typeof fg) => fg[key] * alpha + bg[key] * (1 - alpha)
	return hexOf({ r: mix("r"), g: mix("g"), b: mix("b") })
}

const contrast = (a: string, b: string) => {
	const x = luminanceOf(a) + 0.05
	const y = luminanceOf(b) + 0.05
	return Math.max(x, y) / Math.min(x, y)
}

it("keeps ink, muted text and accents readable across schemes, stops and card overlays", () => {
	const samples = [
		["#000000", "#ffffff", "#00ffff"],
		["#ffff00", "#0000ff"],
		["#808080"],
		["#ffffff", "#ff00ff", "#000000"],
	]
	for (let h = 0; h < 360; h += 15) {
		for (const l of [0.1, 0.34, 0.5, 0.7, 0.95]) {
			samples.push([hexOfHsl({ h, s: 1, l })])
		}
	}
	for (const scheme of ["Light", "Dark"] as const) {
		for (const intensity of [0, 0.05, 0.5, 1]) {
			for (const colors of samples) {
				const style = themeStyle(backdrop({ colors, intensity, scheme }))
				const text = token(style, "--text").color
				const muted = token(style, "--text-muted")
				const accent = token(style, "--accent").color
				const palette = token(style, "--palette").color
				const stops = new Set(style["--backdrop"]?.match(/#[a-f0-9]{6}/g))
				const row = over(accent, 0.16, palette)
				const light = scheme === "Light"
				const surfaces = [
					palette,
					style["--backdrop-solid"] ?? "",
					...stops,
					row,
					over(text, 0.04, palette),
				]
				for (const stop of stops) {
					const glow = over("#ffffff", light ? 0.38 : 0.05, stop)
					const desktop = light ? "#000000" : "#ffffff"
					const veil = light ? "#ffffff" : "#000000"
					surfaces.push(over(veil, windowVeil(scheme, 0.3), over(stop, 0.3, desktop)))
					surfaces.push(over("#ffffff", light ? 0.84 : 0.11, glow))
				}
				const context = [scheme, colors, intensity].join(" ")
				expect(stops.size, context).toBeGreaterThan(0)
				expect(
					contrast(text, over("#ffffff", light ? 0.84 : 0.11, row)),
					context,
				).toBeGreaterThanOrEqual(4.5)
				expect(contrast(accent, palette), context).toBeGreaterThanOrEqual(4.5)
				expect(contrast(text, over(accent, 0.3, palette)), context).toBeGreaterThanOrEqual(4.5)
				for (const bg of surfaces) {
					expect(contrast(text, bg), context).toBeGreaterThanOrEqual(4.5)
					expect(contrast(over(muted.color, muted.alpha, bg), bg), context).toBeGreaterThanOrEqual(
						4.5,
					)
					expect(contrast(accent, bg), context).toBeGreaterThanOrEqual(3)
				}
			}
		}
	}
})

describe("themeStyle", () => {
	it("matches the exported Arc indigo surface without changing custom colours", () => {
		const night = backdrop({ colors: ["#191724"], intensity: 0.85 })
		const arc = themeStyle(night, "Arc")
		expect(arc["--backdrop"]).toBe("linear-gradient(#0e0e20, #150e20)")
		expect(arc["--top-glow"]).toBe("0")
		expect(arc["--sidebar-ink"]).toBe("#dedfff")
		expect(themeStyle(night)["--backdrop"]).toBe(backdropFill(night))
		const custom = { ...night, intensity: 0.7 }
		expect(themeStyle(custom, "Arc")["--backdrop"]).toBe(backdropFill(custom))
	})

	it("draws light text on a dark backdrop and dark text on a light one", () => {
		const dark = themeStyle(backdrop({}))
		const light = themeStyle(backdrop({ colors: ["#f8e2cf"], scheme: "Light" }))
		expect(dark.colorScheme).toBe("dark")
		expect(light.colorScheme).toBe("light")
		expect(dark["--text"]).toMatch(/ 95\.0%\)$/)
		expect(light["--text"]).toMatch(/ 12\.0%\)$/)
	})

	it("sets the ink and dividers where it is applied, so none is inherited from the system appearance", () => {
		const style = themeStyle(backdrop({ colors: ["#f8e2cf"], scheme: "Light" }))
		expect(style.color).toBe("var(--text)")
		expect(style["--line"]).toContain("var(--text)")
	})

	it("shows Arc's grain plainly at full strength, and none at zero", () => {
		expect(themeStyle(backdrop({ grain: 1 }))["--grain"]).toBe("0.550")
		expect(themeStyle(backdrop({ grain: 0 }))["--grain"]).toBe("0.000")
	})
})

describe("colour helpers", () => {
	it("averages colours and steps round the wheel", () => {
		expect(averageColor(["#000000", "#ffffff"])).toBe("#808080")
		expect(nextColor("#ff0000")).toBe("#ffaa00")
	})
})

describe("the colour pad", () => {
	it("puts red at the top edge, grey in the middle and cyan at the bottom", () => {
		expect(padPointOf("#ff0000")).toEqual({ x: 0.5, y: 0 })
		expect(padPointOf("#808080")).toEqual({ x: 0.5, y: 0.5 })
		const cyan = padPointOf("#00ffff")
		expect(cyan.x).toBeCloseTo(0.5)
		expect(cyan.y).toBeCloseTo(1)
	})

	it("gives back the colour a point shows, at the lightness asked for", () => {
		expect(colorAtPad(padPointOf("#ff0000"), 0.5)).toBe("#ff0000")
		expect(colorAtPad({ x: 0.5, y: 0.5 }, 0.2)).toBe("#333333")
	})

	it("moves the handle nearest the press", () => {
		expect(nearestHandle(["#ff0000", "#00ffff"], { x: 0.5, y: 0.9 })).toBe(1)
		expect(nearestHandle(["#ff0000", "#00ffff"], { x: 0.4, y: 0.1 })).toBe(0)
	})
})

describe("hapticOf", () => {
	it("stays still within a step", () => {
		expect(hapticOf(0.5, 0.52)).toBeNull()
	})

	it("taps a step when a slide passes one", () => {
		expect(hapticOf(0.5, 0.56)).toBe("LevelChange")
	})

	it("taps firmly at either end", () => {
		expect(hapticOf(0.1, 0)).toBe("Alignment")
		expect(hapticOf(0.9, 1)).toBe("Alignment")
	})
})

describe("movedColors", () => {
	const colors = ["#e0b8b8", "#b8e0b8"] as const

	it("takes the others round the wheel with the first", () => {
		const [first, second] = colors.map(hslOfHex)
		const moved = movedColors(colors, 0, padPointOf("#b8b8e0"), "Light").map(hslOfHex)
		const turn = (moved[0]?.h ?? 0) - (first?.h ?? 0)
		expect(moved[1]?.h).toBeCloseTo(((second?.h ?? 0) + turn + 360) % 360, 0)
	})

	it("moves any other colour alone", () => {
		const moved = movedColors(colors, 1, padPointOf("#b8b8e0"), "Light")
		expect(moved[0]).toBe(colors[0])
	})

	it("keeps a dark theme's colours deep", () => {
		const moved = movedColors(["#f0f0f0"], 0, { x: 1, y: 0.5 }, "Dark")
		expect(hslOfHex(moved[0] ?? "#000000").l).toBeLessThanOrEqual(0.35)
	})
})

describe("shuffledColors", () => {
	it("makes pale colours for a light theme and deep ones for a dark one", () => {
		const roll = { hue: 0.3, spread: 0.5, saturation: 0.5 }
		for (const color of shuffledColors(3, "Light", roll)) expect(hslOfHex(color).l).toBeGreaterThan(0.7)
		for (const color of shuffledColors(3, "Dark", roll)) expect(hslOfHex(color).l).toBeLessThan(0.35)
		expect(shuffledColors(2, "Light", roll)).toHaveLength(2)
	})
})

describe("tintStyle", () => {
	it("keeps a vivid icon's hue, lighter on a dark sidebar than on a light one", () => {
		const style = tintStyle(hexOf({ r: 29, g: 155, b: 240 }))
		expect(style["--tint-light"]).toMatch(/^hsl\(204/)
		expect(style["--tint-dark"]).toMatch(/^hsl\(204/)
		expect(style["--tint-dark"]).not.toBe(style["--tint-light"])
	})

	it("rings a black icon near white on a dark sidebar and near black on a light one", () => {
		const style = tintStyle(hexOf({ r: 0, g: 0, b: 0 }))
		expect(style["--tint-dark"]).toBe("hsl(0.0 0.0% 90.0%)")
		expect(style["--tint-light"]).toBe("hsl(0.0 0.0% 16.0%)")
	})
})

describe("iconTone", () => {
	it("marks monochrome white and black icons, and leaves vivid and mid-tone ones alone", () => {
		expect(iconTone(hexOf({ r: 255, g: 255, b: 255 }))).toBe("Light")
		expect(iconTone(hexOf({ r: 36, g: 41, b: 46 }))).toBe("Dark")
		expect(iconTone(hexOf({ r: 128, g: 128, b: 128 }))).toBeNull()
		expect(iconTone(hexOf({ r: 29, g: 155, b: 240 }))).toBeNull()
		expect(iconTone(null)).toBeNull()
	})
})

describe("shownWindowOpacity", () => {
	it("draws the backdrop as chosen where the window shows the desktop through it", () => {
		expect(shownWindowOpacity({ windowOpacity: 0.6, windowTranslucency: "Live" })).toBe(0.6)
	})

	it("keeps the backdrop solid where the window cannot show through it yet", () => {
		expect(shownWindowOpacity({ windowOpacity: 0.6, windowTranslucency: "AfterRestart" })).toBe(1)
		expect(shownWindowOpacity({ windowOpacity: 0.6, windowTranslucency: "Unsupported" })).toBe(1)
		expect(shownWindowOpacity(null)).toBe(1)
	})
})
