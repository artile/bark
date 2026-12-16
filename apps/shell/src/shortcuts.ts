/**
 * macOS bindings in userData/shortcuts.json. Keep only overrides in BrowserState so new Bark
 * defaults still apply after updates. The file is user-owned and is never rewritten by the shell.
 */
import { ACTIONS, ActionId, type BrowserState } from "@bark/protocol"
import { Option, Schema } from "effect"

const decodeFile = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({
			bindings: Schema.Record(Schema.String, Schema.Unknown),
		}),
	),
)
const decodeKeys = Schema.decodeUnknownOption(Schema.Array(Schema.String))
const isAction = Schema.is(ActionId)

const special = new Set([
	"←",
	"→",
	"↑",
	"↓",
	"⇥",
	"⌫",
	"⌦",
	"↩",
	"␣",
	"⎋",
	"[",
	"]",
	"=",
	"-",
	"/",
	",",
	".",
	";",
	"'",
	"`",
	"\\",
])
const modifiers = ["⌃", "⌥", "⇧", "⌘"]
const reserved = new Set([
	"⌘C",
	"⌘X",
	"⌘V",
	"⌘A",
	"⌘Z",
	"⇧⌘Z",
	"⌘H",
	"⌥⌘H",
	"⌘M",
	"⌥⌘M",
	"⌘Q",
	"⌥⇧⌘V",
	"⇧⌘V",
	"⌘`",
	"⇧⌘`",
])

/** Use the glyphs AppHost.swift matches. Never intercept plain typing. */
export function parseBinding(raw: string) {
	const parts = [...raw]
	let key = parts.pop()
	if (
		!key ||
		!parts.every((part) => modifiers.includes(part)) ||
		!parts.some((part) => part === "⌘" || part === "⌃") ||
		new Set(parts).size !== parts.length
	)
		return
	if (key === "+") {
		key = "="
		if (!parts.includes("⇧")) parts.push("⇧")
	}
	if (/^[a-z]$/.test(key)) key = key.toUpperCase()
	if (!/^[A-Z0-9]$/.test(key) && !special.has(key)) return
	const label = modifiers.filter((symbol) => parts.includes(symbol)).join("") + key
	if (reserved.has(label) || /^[⌃⌘][1-9]$/.test(label)) return
	return { label }
}

// The native menu has a hidden Shift+Equal alias for Zoom In.
const defaults = (id: ActionId, shortcut: string | null) =>
	id === "ZoomIn" ? ["⌘=", "⇧⌘="] : shortcut === null ? [] : [shortcut]

/** First valid explicit binding wins in file order. A displaced default disappears from both
 * the menu and the UI. Invalid entries are ignored, never interpreted as an explicit unbind. */
export function readShortcuts(text: string | undefined): BrowserState["shortcuts"] {
	const file = decodeFile(text)
	if (Option.isNone(file)) return
	const result: Partial<Record<ActionId, string[]>> = {}
	const claimed = new Set<string>()
	for (const [id, value] of Object.entries(file.value.bindings)) {
		if (!isAction(id)) continue
		const list = decodeKeys(value)
		if (Option.isNone(list)) continue
		const parsed = list.value.flatMap((key) => parseBinding(key) ?? [])
		if (list.value.length > 0 && parsed.length === 0) continue
		result[id] = parsed.flatMap(({ label }) => {
			if (claimed.has(label)) return []
			claimed.add(label)
			return [label]
		})
	}
	for (const { id, shortcut } of ACTIONS) {
		if (result[id] !== undefined) continue
		const original = defaults(id, shortcut)
		const remaining = original.filter((key) => !claimed.has(key))
		if (remaining.length !== original.length) result[id] = remaining
	}
	return Object.keys(result).length ? result : undefined
}

/** The same menu labels that AppKit publishes. Zoom's built-in ⌘+ covers both forms of Equal. */
export function shortcutActions(overrides: BrowserState["shortcuts"]) {
	const byKey = new Map<string, ActionId>()
	for (const { id, shortcut } of ACTIONS) {
		const labels = overrides?.[id] ?? (shortcut === null ? [] : [shortcut])
		for (const key of labels) byKey.set(key, id)
	}
	return byKey
}

/** Only Control-Tab and its reverse invoke the switcher. Other aliases cycle in sidebar order. */
export const switchDirection = (key: string, id: ActionId) =>
	key !== "⌃⇥" && key !== "⌃⇧⇥" ? undefined : id === "NextTab" ? 1 : id === "PreviousTab" ? -1 : undefined
