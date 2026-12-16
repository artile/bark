import type { Node } from "./Host.ts"
import { nativeStyle, type ShellStyle } from "./Styles.ts"

/** One row of at most five previews. Fit the existing window without horizontal scrolling. */
export function tabSwitcherStyle(
	node: Node,
	attrs: Record<string, string>,
	size: { width: number; height: number },
) {
	if (node.has("tab-switcher-backdrop")) {
		Object.assign(attrs, {
			absolute: "1",
			top: "0",
			left: "0",
			width: "100%",
			height: "100%",
			fill: "scrim",
		})
		return
	}
	const strip = node.has("tab-switcher") ? node : node.parent?.has("tab-switcher") ? node.parent : null
	const style = (look: ShellStyle) => Object.assign(attrs, nativeStyle(look, false))
	if (strip) {
		const count = Math.max(1, strip.children.length)
		const width = Math.min(size.width - 32, count * 194 + 16)
		const tile = Math.max(1, Math.floor((width - 16) / count) - 8)
		if (node === strip) {
			style({
				layout: "row",
				height: 184,
				width: Math.max(1, width),
				gap: 8,
				padding: 12,
				radius: 20,
				background: "palette",
				shadow: "palette",
			})
			Object.assign(attrs, {
				panel: "1",
				absolute: "1",
				left: String(Math.max(0, (size.width - width) / 2)),
				top: String(Math.max(0, (size.height - 184) / 2)),
			})
		} else {
			const selected = node.attrs.get("aria-selected") === "true"
			style({
				layout: "column",
				align: "stretch",
				width: tile,
				height: 160,
				padding: 7,
				gap: 7,
				radius: 13,
				background: selected ? "key" : "palette",
				foreground: "text",
				hover: "hover",
				press: "pressed",
				...(selected && { ring: "accent", ringWidth: 2 }),
			})
		}
	} else if (node.has("tab-switcher-preview")) {
		style({ height: 116, radius: 8, align: "center", justify: "center", background: "field" })
		attrs.clip = "1"
	} else if (node.has("tab-switcher-image")) {
		Object.assign(attrs, { width: "100%", height: "100%" })
	} else if (node.has("tab-switcher-label")) {
		style({ layout: "row", height: 23, gap: 6, size: 12, weight: 550 })
		attrs.clip = "1"
	} else if (node.has("tab-switcher-title")) {
		attrs.grow = "1"
		attrs.shrink = "1"
	} else if (node.parent?.has("tab-switcher-fallback")) {
		style({ width: 36, height: 36, size: 24 })
	}
}
