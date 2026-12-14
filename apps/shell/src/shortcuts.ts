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

const keys = new Map<string, readonly [string, string]>([
	["←", ["ArrowLeft", "Left"]],
	["→", ["ArrowRight", "Right"]],
	["↑", ["ArrowUp", "Up"]],
	["↓", ["ArrowDown", "Down"]],
	["⇥", ["Tab", "Tab"]],
	["⌫", ["Backspace", "Backspace"]],
	["⌦", ["Delete", "Delete"]],
	["↩", ["Enter", "Enter"]],
	["␣", ["Space", "Space"]],
	["⎋", ["Escape", "Escape"]],
	["[", ["BracketLeft", "["]],
	["]", ["BracketRight", "]"]],
	["=", ["Equal", "="]],
	["-", ["Minus", "-"]],
	["/", ["Slash", "/"]],
	[",", ["Comma", ","]],
	[".", ["Period", "."]],
	[";", ["Semicolon", ";"]],
	["'", ["Quote", "'"]],
	["`", ["Backquote", "`"]],
	["\\", ["Backslash", "\\"]],
])
const modifiers = [
	["⌃", "Ctrl"],
	["⌥", "Alt"],
	["⇧", "Shift"],
	["⌘", "Cmd"],
] as const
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

interface Binding {
	readonly label: string
	readonly accelerator: string
	readonly physical: string
}

/** Use the physical code for non-Latin layouts and Option dead keys. Never bind plain text. */
export function parseBinding(raw: string): Binding | undefined {
	const parts = [...raw]
	let key = parts.pop()
	if (
		!key ||
		!parts.every((part) => modifiers.some(([symbol]) => symbol === part)) ||
		!parts.some((part) => part === "⌘" || part === "⌃") ||
		new Set(parts).size !== parts.length
	)
		return
	if (key === "+") {
		key = "="
		if (!parts.includes("⇧")) parts.push("⇧")
	}
	if (/^[a-z]$/.test(key)) key = key.toUpperCase()
	const code = /^[A-Z]$/.test(key) ? "Key" + key : /^[0-9]$/.test(key) ? "Digit" + key : keys.get(key)?.[0]
	if (!code) return
	const mods = modifiers.filter(([symbol]) => parts.includes(symbol))
	const prefix = mods.map(([symbol]) => symbol).join("")
	const label = prefix + key
	if (reserved.has(label) || /^[⌃⌘][1-9]$/.test(label)) return
	// Electron calls Shift+Equal "Plus" in native menus.
	const plus = key === "=" && parts.includes("⇧")
	const accelerator = [
		...mods.filter(([symbol]) => !plus || symbol !== "⇧").map(([, name]) => name),
		plus ? "Plus" : (keys.get(key)?.[1] ?? key),
	].join("+")
	return { label, accelerator, physical: prefix + code }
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

interface KeyInput {
	readonly type: string
	readonly code: string
	readonly key: string
	readonly meta: boolean
	readonly control: boolean
	readonly alt: boolean
	readonly shift: boolean
	readonly isComposing: boolean
	readonly isAutoRepeat: boolean
}

/** Ordinary defaults stay with the native menu. Explicit shortcuts and non-Latin key equivalents
 * go through the focused view before the website. Consuming the event also cancels the menu. */
export function macShortcuts(overrides: BrowserState["shortcuts"]) {
	const physical = new Map<string, ActionId>()
	const accelerators = new Map<ActionId, string[]>()
	for (const { id, shortcut } of ACTIONS) {
		const labels = overrides?.[id] ?? defaults(id, shortcut)
		const bindings = labels.flatMap((key) => parseBinding(key) ?? [])
		for (const binding of bindings) physical.set(binding.physical, id)
		if (overrides?.[id] !== undefined)
			accelerators.set(
				id,
				bindings.map((b) => b.accelerator),
			)
	}
	const match = (input: KeyInput) => {
		if (
			input.type !== "keyDown" ||
			input.isComposing ||
			input.isAutoRepeat ||
			!(input.control || input.meta)
		)
			return
		const prefix =
			(input.control ? "⌃" : "") +
			(input.alt ? "⌥" : "") +
			(input.shift ? "⇧" : "") +
			(input.meta ? "⌘" : "")
		const id = physical.get(prefix + input.code)
		if (id !== undefined && (overrides?.[id] !== undefined || input.key.charCodeAt(0) > 127)) return id
	}
	const switchStep = (input: KeyInput, open: boolean) => {
		if (input.type !== "keyDown" || input.isComposing || !input.control || input.meta || input.alt) return
		if (
			open &&
			input.code === "Backquote" &&
			!input.shift &&
			!physical.has("⌃Backquote") &&
			physical.get("⌃⇧Tab") === "PreviousTab"
		)
			return -1
		if (input.code !== "Tab") return
		const action = physical.get(input.shift ? "⌃⇧Tab" : "⌃Tab")
		if (action === "NextTab") return 1
		if (action === "PreviousTab") return -1
	}
	return { accelerators, match, switchStep }
}
