import type { Node } from "./Host.ts"
import { nativeStyle, type ShellStyle } from "./Styles.ts"

const ROW_HEIGHT = 46
const GAP = 4
const ROWS = 5
const LIST = ROW_HEIGHT * ROWS + GAP * (ROWS - 1)

// Keep the field stationary as filtering removes rows. Only the list shrinks.
const geometry = (address: boolean, w: number, h: number) => {
	const width = Math.max(1, Math.min(address ? 454 : 765, w - (address ? 16 : 32)))
	const field = address ? 47.5 : 62.5
	const before = address ? 2.5 : 6.5
	const after = address ? 11.5 : 10.5
	const limit = field + before + LIST + after + 2
	const top = address ? 46 : Math.max(12, (h - limit) / 2 - 5)
	return {
		width,
		field,
		before,
		after,
		top,
		maxHeight: Math.max(1, Math.min(limit, h - top - (address ? 8 : 12))),
	}
}

// The palette's other borrowers (Archive, Settings, shortcuts and mod views) keep
// their own layouts. Match the panel in the tree so its exit keeps the same frame.
export function commandBarStyle(n: Node, a: Record<string, string>, w: number, h: number) {
	let panel: Node | undefined = n
	while (panel && !panel.has("command-palette")) panel = panel.parent
	if (!panel) return
	const address = panel.has("address-palette") === true
	const { width, field, before, after, top, maxHeight } = geometry(address, w, h)
	const style = (s: ShellStyle) => Object.assign(a, nativeStyle(s, false))
	const parent = n.parent
	const narrow = width < 540
	if (n === panel) {
		style({ width, radius: 14, padding: 1 })
		Object.assign(a, {
			left: String(address ? 8 : (w - width) / 2),
			top: String(top),
			maxHeight: String(maxHeight),
			fill: "#fdfdfe|#151515",
			color: "#202024|#ffffff",
			ring: "#00000024|#ffffff3b",
			ringWidth: "1",
			pivot: address ? "0 0" : "0.5 0.5",
		})
	}
	if (n.has("palette-field")) {
		style({
			height: field,
			gap: narrow ? 10 : 12.25,
			inset: [0, 56, address ? 1 : 2, narrow ? 14 : 22.5],
		})
	}
	if (n.has("palette-info")) {
		style({ layout: "row", justify: "center", width: 24, height: 24, radius: 12, corners: "round" })
		delete a["padding-left"]
		delete a["padding-right"]
		Object.assign(a, {
			absolute: "1",
			left: String(width - 44.5),
			top: address ? "11" : "18.5",
			fill: "#e1e2fc|#07082c",
			color: "#4148d7|#8e8ea2",
			hover: "#4148d7",
			hoverGroup: "1",
		})
	}
	// SVG tinting needs a single resolved ink, including in the dark scheme.
	if (parent?.has("palette-info")) Object.assign(a, { color: "ink-muted", hoverColor: "#ffffff" })
	if (n.has("icon") && parent?.has("palette-field")) {
		Object.assign(a, { width: "16", height: "16", color: "ink-text" })
	}
	if (parent?.has("palette-input")) {
		const size = address ? 13 : 18
		style({ size, weight: address ? 600 : 650, tracking: address ? -0.13 : -0.36 })
		if (n.tag === "input") {
			a.color = "#202024|#ffffff"
			const height = field - (address ? 1 : 2)
			const pad = (height - size * 1.3) / 2
			style({ height, inset: [pad, 0, pad, 0] })
			a.placeholderInk = "#737377|#969696"
			if (a.caret === "ink-accent") {
				a.caret = "#1687ff"
				a.selection = "#b8d8ff|#394bd1"
				a.selectionInk = "#202024|#ffffff"
			}
		}
	}
	if (n.has("palette-heading") && parent?.tag === "section") a.hidden = "1"
	if (n.has("palette-results")) {
		style({ inset: [before, 8.5, after, 8.5], gap: GAP })
		if (address) delete a.ruleTop
	}
	if (n.tag === "ul" && parent?.parent?.has("palette-results")) a.gap = String(GAP)
	if (n.has("palette-row")) {
		style({ height: ROW_HEIGHT, radius: 8, gap: 8, inset: [0, narrow ? 6 : 13, 0, narrow ? 6 : 10] })
		if (n.has("highlighted")) {
			// A row can already carry its own pair of foreground and background colors.
			if (!a.color) {
				a.fill = "#4148d7"
				a.color = "#ffffff"
				delete a.ring
				delete a.ringWidth
			}
		} else a.color = "#29292e|#d0d0d0"
	}
	if (parent?.has("palette-row")) {
		const selected = parent.has("highlighted")
		const ink = parent.item?.attrs.color ?? "#ffffff"
		if (n.has("palette-title")) {
			style({ size: 13, weight: 610, tracking: -0.143 })
			a.maxWidth = String(Math.max(1, Math.min(480, width - 80)))
			a.shrink = "1"
		}
		if (n.has("palette-detail")) a.color = selected ? ink : "#737378|#989898"
		if (n.has("palette-hint")) {
			style({ size: 13, weight: 610, tracking: -0.143 })
			a.color = selected ? ink : "#737378|#989898"
			if (narrow) a.hidden = "1"
		}
		if (n.has("icon") || n.has("favicon")) {
			a.width = a.height = "16"
			if (selected && n.has("icon")) a.color = ink
		}
	}
	if (n.tag === "kbd" && parent?.parent?.has("highlighted")) {
		Object.assign(a, { color: "#ffffff", fill: "#ffffff1a" })
		delete a.ring
		delete a.lip
	}
}
