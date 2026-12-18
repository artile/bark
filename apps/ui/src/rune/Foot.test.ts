import { expect, it } from "vitest"
import { backdropOf, PRESET_THEMES } from "@bark/protocol"
import { bucketRing } from "../native-contract.ts"
import { compileStyles, sidebarGeometry, styleEnvironment, themePaint } from "./Styles.ts"

const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
const styles = () => {
	const compute = compileStyles(styleEnvironment(null))
	/** The attributes of the last part of a path of `class` or `tag.class` steps, outermost first. */
	return (...path: ReadonlyArray<string>) => {
		const computed = path.reduce<ReturnType<typeof compute> | undefined>((parent, step) => {
			const [tag, name] = step.includes(".") ? step.split(".") : ["div", step]
			return compute(part(name ?? "", tag), parent)
		}, undefined)
		return computed?.attrs ?? {}
	}
}

it("piles the media players at the sidebar's foot on an opaque card", () => {
	const attrs = styles()
	expect(attrs("media-stack stacked")).toMatchObject({ pile: "116 8 6", pileFill: "ink-card solid" })
	expect(attrs("media-player playing")).toMatchObject({ height: "116", radius: "12", shadow: "card" })
	// Picture in Picture and mute keep to the card's edges, out of the row the track buttons are centred in.
	expect(attrs("media-controls", "button.media-button start").pin).toBe("0 0 - -")
	expect(attrs("media-controls", "button.media-button end").pin).toBe("- 0 0 -")
	// In a sidebar too narrow for both, the track buttons give mute its room rather than sit under the
	// card's middle: at 164, 128 points inside the card hold 34 for it and the three 30 point buttons.
	expect(
		attrs("sidebar", "media-stack", "media-player playing", "media-controls")["padding-right"],
	).toBeUndefined()
	expect(
		attrs("sidebar narrow-sidebar", "media-stack", "media-player playing", "media-controls")[
			"padding-right"
		],
	).toBe("34")
	expect(attrs("media-controls", "button.media-button primary")).toMatchObject({
		width: "30",
		radius: "15",
		fill: "ink-text@0.08",
	})
	expect(attrs("media-title", "text.").fade).toBe("16")
	// Going to the tab draws no box over the artwork and title; the close button is in the card, no shadow.
	expect(attrs("media-player", "media-head", "button.media-open").hover).toBeUndefined()
	expect(attrs("media-player", "media-head", "button.media-close")).toMatchObject({ reveal: "1" })
	expect(attrs("media-player", "media-head", "button.media-close").shadow).toBeUndefined()
	// The progress bar is a range input, drawn thin.
	expect(attrs("media-timeline", "input.media-seek")).toMatchObject({
		range: "0",
		step: "1",
		slider: "3 9",
	})
	for (const scheme of ["Light", "Dark"] as const) {
		const paint = themePaint({ backdrop: backdropOf(PRESET_THEMES[0]!, scheme), page: null })
		expect(paint.solid).toMatch(/^#[0-9a-f]{6}$/)
		expect(paint["card-solid"]).toMatch(/^#[0-9a-f]{6}$/)
	}
})

it("dims a paused player's picture, which the rule reaches through the button round it", () => {
	const attrs = styles()
	const tile = ["media-head", "media-open", "media-artwork", "media-tile"]
	expect(attrs("media-player playing", ...tile).opacity).toBeUndefined()
	expect(attrs("media-player", ...tile).opacity).toBe("0.9")
})

it("lays the tab's icon as a blur under a player's artwork, which the host fetches", () => {
	const attrs = styles()
	const tile = ["media-head", "media-open", "media-artwork", "media-tile"]
	expect(attrs("media-player playing", ...tile, "img.media-haze")).toMatchObject({
		pin: "0 0 0 0",
		fit: "cover",
		scale: "1.6",
		blur: "7",
		opacity: "0.6",
		saturate: "1.40",
	})
	const art = attrs("media-player playing", ...tile, "img.media-art")
	expect(art).toMatchObject({ pin: "0 0 0 0", fit: "cover", remote: "256", width: "40", height: "40" })
	expect(art.saturate).toBeUndefined()
	expect(attrs("media-player playing", ...tile, "img.media-icon").saturate).toBeUndefined()
	// `.media-player:not(.playing) .media-tile` also takes the colour out of all three.
	expect(attrs("media-player", ...tile, "img.media-haze").saturate).toBe("0.84")
	expect(attrs("media-player", ...tile, "img.media-art").saturate).toBe("0.60")
	expect(attrs("media-player", ...tile, "img.media-icon").saturate).toBe("0.60")
})

it("draws the agent's and the update's bars as their rules do", () => {
	const attrs = styles()
	expect(attrs("agent-bar")).toMatchObject({ height: "32", fill: "ink-accent@0.14", size: "12" })
	expect(attrs("agent-bar", "button.agent-stop")).toMatchObject({ height: "22", fill: "ink-accent" })
	// Arc's ready card: white fading across over the theme, in the theme's own ink.
	expect(attrs("button.update-card ready")).toMatchObject({
		height: "56",
		radius: "11",
		linear: "115 #ffffff@0.94|#ffffff@0.12 0 #ffffff@0.58|#ffffff@0.07 1",
		color: "ink-accent+#000000@0.26|ink-text",
		pressScale: "0.98",
	})
	expect(attrs("button.update-card ready").leans).toBe("1")
	// The heart: a ripple under it, its rim, and the arrow's strip sliding in a clipped window of it.
	const heart = ["button.update-card ready", "span.update-heart"]
	expect(attrs(...heart, "span.icon icon-heart-ring").ripple).toBe("0.43")
	expect(attrs(...heart, "span.update-heart-body").pop).toBe("1")
	expect(attrs(...heart, "span.update-heart-body", "span.icon icon-update-heart-rim")).toMatchObject({
		width: "40",
		height: "37",
	})
	const window = [...heart, "span.update-heart-body", "span.update-arrow-window"]
	expect(attrs(...window)).toMatchObject({ clip: "1", pin: "12.146 7.530 - -" })
	expect(attrs(...window, "span.icon icon-update-arrow-strip")).toMatchObject({
		width: "27.490",
		pin: "-5.891 -2.834 - -",
		bob: "0.10309",
	})
	// What went wrong is a sentence, so it wraps where a status keeps to one line.
	expect(attrs("update-bar failed", "span.update-label", "text.").wrap).toBe("1")
	expect(attrs("update-bar busy", "span.update-label", "text.").wrap).toBeUndefined()
	expect(attrs("update-bar busy", "span.icon icon-reload").turns).toBe("1.2")
})

it("draws the updated card as Arc's: a title a size up, stars round it and rows on tiles", () => {
	const attrs = styles()
	expect(attrs("update-card updated")).toMatchObject({ pop: "1", tilt: "-3", radius: "11" })
	const head = ["update-card updated", "update-card-head"]
	expect(attrs(...head, "update-card-name", "span.update-card-title").size).toBe("14")
	// The largest star past the title's last letter, and glints round its words, each on its own beat.
	expect(attrs(...head, "update-card-name", "span.icon icon-twinkle star-0")).toMatchObject({
		width: "8",
		pin: "96 -3.6 - -",
		breathe: "0.55 1.6",
	})
	expect(attrs(...head, "update-card-name", "span.icon icon-twinkle star-3").breatheDelay).toBe("1.3")
	const row = ["update-card updated", "button.update-card-row"]
	expect(attrs(...row)).toMatchObject({
		height: "30",
		radius: "7",
		hoverColor: "ink-accent+#000000@0.26|ink-text",
	})
	// The rows and the ✕ light under the pointer in a wash the card shows, and each is the hover group
	// its ink darkens in.
	const wash = {
		hover: "ink-accent@0.1|#ffffff@0.07",
		press: "ink-accent@0.16|#ffffff@0.11",
		hoverGroup: "1",
	}
	expect(attrs(...row)).toMatchObject(wash)
	expect(attrs(...head, "button.update-card-close")).toMatchObject(wash)
	expect(attrs(...row, "span.update-card-tile")).toMatchObject({
		width: "21",
		fill: "#000000@0.025|#ffffff@0.04",
	})
	expect(attrs(...row, "span.update-card-tile", "span.icon icon-heart").width).toBe("12.75")
	expect(attrs(...row, "span.icon icon-arrow-right").width).toBe("12")
})

it("leaves the profiles the room the bottom bar's ends do not take", () => {
	const attrs: Record<string, string> = {}
	expect(sidebarGeometry(["spaces"], attrs, 240)).toBe(true)
	expect(attrs.room).toBe("128")
	const style = styles()
	expect(style("spaces").offCentre).toBe("28")
	expect(style("button.space active").color).toBe("ink-accent")
	expect(style("button.space active", "span.profile-emoji").scale).toBe("1.12")
	// An inactive profile's emoji is dimmed, and less so under the pointer — on the text leaf so
	// the scaled wrapper opens no isolated layer over a single glyph.
	expect(style("button.space", "span.profile-emoji")).toMatchObject({ scale: "1" })
	expect(style("button.space", "span.profile-emoji").opacity).toBeUndefined()
	expect(style("button.space", "span.profile-emoji").hoverOpacity).toBeUndefined()
	expect(style("button.space", "span.profile-emoji", "text.")).toMatchObject({
		opacity: "0.6",
		hoverOpacity: "0.9",
	})
	expect(style("button.space active", "span.profile-emoji", "text.").opacity).toBeUndefined()
	expect(style("button.space active", "span.profile-emoji", "text.").hoverOpacity).toBeUndefined()
})

it("rings the bucket while something downloads", () => {
	const attrs = styles()
	expect(attrs("button.bucket busy")).toMatchObject({ color: "ink-accent", arcInset: "3" })
	expect(attrs("button.bucket busy indeterminate").spin).toBe("0.9")
	expect(attrs("button.bucket").arcInset).toBeUndefined()
	expect(bucketRing("40")).toBe("0.4")
	expect(bucketRing(undefined)).toBe("0.25")
	expect(attrs("button.icon-button new-button open").fill).toBe("ink-pressed")
	// `.bucket:active`, `.feedback-button:active`: both give under a press.
	expect(attrs("button.bucket").press).toBe("ink-pressed")
	expect(attrs("button.feedback-button").press).toBe("ink-pressed")
})

it("sets a failed page's copy in the web's sizes and its code in the fixed face", () => {
	const attrs = styles()
	expect(attrs("page-problem")).toMatchObject({ fill: "ink-text@0.05", "padding-left": "24" })
	expect(attrs("h2.page-problem-title")).toMatchObject({ size: "18", weight: "700" })
	// `36ch` as the web measures it: its box is 303.3 wide where the copy takes two lines.
	expect(attrs("p.page-problem-detail", "text.").pretty).toBe("303.3")
	expect(attrs("p.page-problem-code", "text.")).toMatchObject({ family: "mono", anywhere: "1" })
	expect(attrs("button.page-problem-button")).toMatchObject({ height: "32", fill: "ink-accent" })
})

it("frames the start page by itself only when no bar frames it, and lifts its middle", () => {
	const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
	const side = compileStyles({ hidden: false, top: false, lights: false })
	const top = compileStyles({ hidden: false, top: true, lights: false })
	expect(side(part("empty-page")).attrs.shadow).toBe("page")
	expect(top(part("empty-page")).attrs.shadow).toBeUndefined()
	const attrs = styles()
	expect(attrs("empty-page", "empty-start").rise).toBe("8")
	expect(attrs("empty-page", "empty-start", "button.empty-search").fill).toBe("bar-hover")
	expect(attrs("empty-search-keys", "kbd.")).toMatchObject({ minWidth: "20", height: "20", size: "11" })
	expect(attrs("split-divider").grip).toBe("2 36 ink-muted")
})
