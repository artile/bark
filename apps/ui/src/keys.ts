/**
 * Keyboard shortcut display for the platform the browser is running on: macOS keeps its symbols (`⇧⌘T`),
 * while Windows and Linux read `Ctrl`, `Alt`, `Shift`, `Backspace` and `Tab` (and `F11` for full screen).
 */
import { type ActionId, actionOf, type BrowserState, drawsOwnButtons } from "@bark/protocol"

/**
 * Whether the browser is running on macOS, where shortcuts use ⌘/⌥/⌃/⇧ and Finder: where the window's
 * buttons are the system's traffic lights, not ones Bark draws (shown or hidden).
 */
export const isMac = (browser: Pick<BrowserState, "windowButtons"> | null | undefined): boolean =>
	browser == null || !drawsOwnButtons(browser.windowButtons)

const MODIFIER_ORDER = new Map<string, number>([
	["Ctrl", 0],
	["Alt", 1],
	["Shift", 2],
])

const NON_MAC_KEY = new Map<string, string>([
	["⌘", "Ctrl"],
	["⌃", "Ctrl"],
	["⌥", "Alt"],
	["⇧", "Shift"],
	["⌫", "Backspace"],
	["⇥", "Tab"],
])

/** Turns a shortcut's key chips (in macOS symbols) into the chips shown on this platform. */
export const displayKeys = (keys: ReadonlyArray<string>, mac: boolean): ReadonlyArray<string> => {
	if (mac) return keys
	if (keys.join("") === "⌃⌘F") return ["F11"]
	const modifiers: Array<string> = []
	const rest: Array<string> = []
	for (const key of keys) {
		const mapped = NON_MAC_KEY.get(key) ?? key
		if (MODIFIER_ORDER.has(mapped)) {
			if (!modifiers.includes(mapped)) modifiers.push(mapped)
		} else {
			rest.push(mapped)
		}
	}
	modifiers.sort((a, b) => (MODIFIER_ORDER.get(a) ?? 9) - (MODIFIER_ORDER.get(b) ?? 9))
	return [...modifiers, ...rest]
}

/** Splits a macOS shortcut string (`"⇧⌘T"`) into key chips for this platform. */
export const shortcutKeys = (shortcut: string, mac: boolean): ReadonlyArray<string> =>
	displayKeys(Array.from(shortcut), mac)

/** Writes a macOS shortcut (`"⌘S"`) as inline prose for this platform (`"⌘S"` or `"Ctrl+S"`). */
export const shortcutText = (shortcut: string, mac: boolean): string =>
	mac ? shortcut : shortcutKeys(shortcut, false).join("+")

/** Missing means the action default. An explicit empty list removes it. */
export const bindingsFor = (id: ActionId, shortcuts: BrowserState["shortcuts"]): ReadonlyArray<string> => {
	const bindings = shortcuts?.[id]
	if (bindings !== undefined) return bindings
	const { shortcut } = actionOf(id)
	return shortcut === null ? [] : [shortcut]
}

/** Small controls show the primary binding. The shortcuts sheet lists every alternative. */
export const primaryKeys = (browser: BrowserState, id: ActionId) => {
	const shortcut = bindingsFor(id, browser.shortcuts)[0]
	return shortcut === undefined ? [] : shortcutKeys(shortcut, isMac(browser))
}

const ARIA_KEY = new Map([
	["⌘", "Meta"],
	["⌥", "Alt"],
	["⌃", "Control"],
	["⇧", "Shift"],
	["Ctrl", "Control"],
	["⇥", "Tab"],
	["⌫", "Backspace"],
	["↩", "Enter"],
	["↑", "ArrowUp"],
	["↓", "ArrowDown"],
	["←", "ArrowLeft"],
	["→", "ArrowRight"],
	["+", "plus"],
	["␣", "Space"],
	["⌦", "Delete"],
	["⎋", "Escape"],
])
export const ariaShortcuts = (browser: BrowserState, id: ActionId) =>
	bindingsFor(id, browser.shortcuts)
		.map((shortcut) =>
			shortcutKeys(shortcut, isMac(browser))
				.map((key) => ARIA_KEY.get(key) ?? key)
				.join("+"),
		)
		.join(" ") || undefined
