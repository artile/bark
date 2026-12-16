/**
 * Arc for macOS keeps only changes in StorableKeyBindings.json. The "default" nested in
 * a change can already include an App Shortcut from System Settings, so it isn't a reliable
 * factory setting. Keep Arc's menu equivalents here and apply both layers explicitly.
 */
import type { ActionId } from "@bark/protocol"
import { Option, Schema } from "effect"
import { parseBinding } from "./shortcuts.ts"

const ArcFile = Schema.fromJsonString(
	Schema.Struct({
		version: Schema.optionalKey(Schema.Literal(1)),
		userOverrides: Schema.Array(
			Schema.Struct({
				action: Schema.Struct({ identifier: Schema.String, name: Schema.optionalKey(Schema.String) }),
				state: Schema.Json,
			}),
		),
	}),
)
const decodeFile = Schema.decodeUnknownOption(ArcFile)
const decodeState = Schema.decodeUnknownOption(
	Schema.Union([
		Schema.Struct({ unset: Schema.Struct({}) }),
		Schema.Struct({
			valid: Schema.Struct({
				_0: Schema.Struct({
					keyEquivalent: Schema.String,
					deviceIndependentModifierFlags: Schema.Int,
				}),
			}),
		}),
	]),
)

// One row per independent Arc binding. In particular, unsetting selectNextTab shouldn't
// remove a customized nextTab. Names double as aliases for Arc versions with different IDs.
type Mapping = readonly [ActionId, string[], ...string[]]
const inspect: Mapping = ["OpenDevTools", ["⌥⌘C"], "Inspect Elements", "Inspect Element"]
const mappings: readonly Mapping[] = [
	["NewTab", ["⌘T"], "New Tab"],
	["OpenLocation", ["⌘L"], "Open Command Bar", "Focus Address Bar"],
	["CloseTab", ["⌘W"], "Archive Tab", "Close Current Tab"],
	["ReopenClosedTab", ["⇧⌘T"], "Restore Last Closed Tab", "Reopen Last Closed Tab"],
	["DuplicateTab", [], "Duplicate Tab"],
	["CopyUrl", ["⇧⌘C"], "copyCurrentURL", "Copy URL", "Copy Link"],
	["CopyMarkdownUrl", ["⌥⇧⌘C"], "copyCurrentURLAsMarkdown", "Copy URL as Markdown"],
	["OpenInTab", [], "Open in Tab"],
	["Reload", ["⌘R"], "Refresh the Page", "Refresh Page", "Reload Page"],
	["ReloadWithoutCache", ["⇧⌘R"], "Force Refresh the Page", "Force Refresh", "Hard Reload"],
	["ClearCache", [], "Clear Cache"],
	["ClearCacheAndReload", [], "Clear Cache and Hard Reload"],
	["GoBack", ["⌘["], "Go Back", "Back"],
	["GoForward", ["⌘]"], "Go Forward", "Forward"],
	["ZoomIn", ["⌘=", "⇧⌘="], "Zoom In"],
	["ZoomOut", ["⌘-"], "Zoom Out"],
	["ActualSize", ["⌘0"], "Zoom to Actual Size", "Reset Zoom"],
	["ViewSource", ["⌥⌘U"], "View Source", "View Page Source"],
	["Print", ["⌘P"], "Print"],
	["TakeScreenshot", ["⇧⌘2"], "Capture", "Capture Screenshot"],
	["NextTab", ["⇧⌘]"], "Next Tab"],
	["NextTab", ["⌥⌘↓"], "selectNextTab"],
	["PreviousTab", ["⇧⌘["], "Previous Tab"],
	["PreviousTab", ["⌥⌘↑"], "selectPreviousTab"],
	["TogglePin", ["⌘D"], "Pin Tab", "Unpin Tab", "Toggle Pinned Tab"],
	["ToggleFavorite", [], "Add to Favorites", "Remove from Favorites", "Favorite Tab"],
	["ClearToday", ["⇧⌘K"], "Clear Today", "Clear Today Tabs"],
	["ShowHistory", ["⌘Y"], "View History", "Show History"],
	["ShowArchive", [], "Show Archive", "Open Archive", "Archived Tabs"],
	["NewProfile", [], "New Space"],
	["NewPrivateProfile", ["⇧⌘N"], "New Incognito Window", "New Incognito"],
	["NextProfile", ["⌥⌘→"], "Next Space"],
	["PreviousProfile", ["⌥⌘←"], "Previous Space"],
	["ToggleSidebar", ["⌘S"], "Show Sidebar", "Hide Sidebar"],
	["ResetSidebarWidth", [], "Reset Sidebar Width"],
	["SwitchAddressBar", ["⇧⌘D"], "Show Toolbar", "Hide Toolbar", "Toggle Toolbar"],
	["EditTheme", [], "Edit Theme", "Edit Space Theme"],
	["ShowDownloads", ["⇧⌘J"], "View Downloads", "Downloads"],
	["ShowShortcuts", [], "Keyboard Shortcuts"],
	// ⌥⌘F and ⌥⌘N belong to Find and Replace and Little Arc in Arc.
	["SendFeedback", [], "Send Feedback"],
	["NewFolder", [], "New Folder", "New List"],
	["ShowSettings", ["⌘,"], "Settings", "Preferences", "Open Settings"],
	["ClearBrowsingData", [], "Clear Browsing Data"],
	["ToggleFullScreen", ["⌃⌘F"], "Enter Full Screen", "Exit Full Screen"],
	["PictureInPicture", [], "Picture in Picture"],
	["OpenDevTools", ["⌥⌘I"], "Developer Tools", "Toggle Developer Tools"],
	inspect,
	["ImportBookmarks", [], "Import Bookmarks and History"],
	["FindInPage", ["⌘F"], "Find", "Find in Page"],
	["FindNext", ["⌘G"], "Find Next"],
	["FindPrevious", ["⇧⌘G"], "Find Previous"],
	["MakeDefaultBrowser", [], "Set as Default Browser"],
	["SplitView", ["⌃⇧="], "Add Split View", "New Split View"],
	["SeparateSplit", [], "Separate Split View"],
	["CheckForUpdates", [], "Check for Updates"],
	["ManageExtensions", [], "Manage Extensions"],
	["AddExtension", [], "Add Extension"],
]

// Do not substitute similarly named commands: the archive is not browsing history,
// and separating an entire split cannot close a single pane. Native Edit and Window
// menu roles and numbered space/tab shortcuts are handled by the shell separately.
const unavailable = [
	"New Window",
	"Blank Window",
	"New Little Arc Window",
	"New Easel",
	"Close Window",
	"Save Page As",
	"Copy URL as Quote",
	"Find and Replace",
	"Stop Loading",
	"Close this Split Pane",
	"JavaScript Console",
	"Developer Mode for this site",
	"Open Library",
]

const canonical = (name: string) => name.toLowerCase().replace(/[\s.…]/g, "")
const byName = new Map<string, Mapping>()
for (const mapping of mappings) {
	const [id, , ...aliases] = mapping
	if (!byName.has(canonical(id))) byName.set(canonical(id), mapping)
	for (const name of aliases) byName.set(canonical(name), mapping)
}

const special = new Map([
	["\t", "⇥"],
	["\r", "↩"],
	["\u001b", "⎋"],
	[" ", "␣"],
	["\b", "⌫"],
	["\u007f", "⌫"],
	["\uf700", "↑"],
	["\uf701", "↓"],
	["\uf702", "←"],
	["\uf703", "→"],
	["\uf728", "⌦"],
])
const shifted = '~!@#$%^&*()_+{}|:"<>?'
const unshifted = "`1234567890-=[]\\;',./"
const ukrainian = "йцукенгшщзхїфівапролджєячсмитьбюґ"
const latin = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`"

function equivalent(modifiers: string, key: string) {
	if ([...key].length !== 1) return
	const position = shifted.indexOf(key)
	const letter = ukrainian.indexOf(key.toLowerCase())
	const base = unshifted[position] ?? latin[letter] ?? special.get(key) ?? key
	const shift = position >= 0 && !modifiers.includes("⇧") ? "⇧" : ""
	const binding = parseBinding(modifiers + shift + base)
	if (
		!binding ||
		["⌘⇥", "⇧⌘⇥", "⌘␣", "⌥⌘␣", "⌃␣", "⌃⌥␣", "⌃⌘Q", "⇧⌘Q", "⌥⇧⌘Q", "⌥⌘⎋", "⇧⌘V"].includes(binding.label) ||
		/^⇧⌘[3456]$/.test(binding.label)
	)
		return
	return binding.label
}

// NSEvent.ModifierFlags. Function and numeric-pad bits accompany arrow events.
function arcKey(flags: number, key: string) {
	if (flags < 0 || flags > 0xffffff || (flags & ~0xbe0000) !== 0) return
	const mods =
		(flags & 0x40000 ? "⌃" : "") +
		(flags & 0x80000 ? "⌥" : "") +
		(flags & 0x20000 ? "⇧" : "") +
		(flags & 0x100000 ? "⌘" : "")
	return equivalent(mods, key)
}

// NSUserKeyEquivalents uses Cocoa key strings. The last character is always the key.
function systemKey(raw: string) {
	const chars = [...raw]
	const key = chars.pop()
	if (!key || chars.some((char) => !"^~$@".includes(char))) return
	const mods = chars.map((char) => "⌃⌥⇧⌘"["^~$@".indexOf(char)]).join("")
	return equivalent(/[A-Z]/.test(key) && !mods.includes("⇧") ? mods + "⇧" : mods, key)
}

export interface ArcShortcuts {
	bindings: Record<string, string[]>
	unsupported: string[]
}

/** A missing file means Arc defaults. Do not write a replacement for a corrupt or future file. */
export function importArcShortcuts(
	text: string | undefined,
	system: Readonly<Record<string, string>> = {},
): ArcShortcuts | undefined {
	const changes = text === undefined ? [] : Option.getOrUndefined(decodeFile(text))?.userOverrides
	if (changes === undefined) return
	const unsupported = new Set<string>(unavailable)
	const overrides = new Map<Mapping, string[]>()
	const native = new Map<Mapping, string[]>()
	for (const { action, state } of changes) {
		const row = byName.get(canonical(action.identifier)) ?? byName.get(canonical(action.name ?? ""))
		const decoded = decodeState(state)
		if (!row || Option.isNone(decoded)) {
			const name = action.name ?? action.identifier
			if (Option.isSome(decoded) && "unset" in decoded.value) unsupported.delete(name)
			else unsupported.add(name)
			continue
		}
		if ("unset" in decoded.value) {
			overrides.set(row, [])
			continue
		}
		const { keyEquivalent, deviceIndependentModifierFlags } = decoded.value.valid._0
		const key = arcKey(deviceIndependentModifierFlags, keyEquivalent)
		if (key) overrides.set(row, [key])
		else unsupported.add(action.name ?? action.identifier)
	}
	for (const [name, value] of Object.entries(system)) {
		const row = byName.get(canonical(name))
		if (!row) {
			unsupported.add(name)
			continue
		}
		const key = systemKey(value)
		if (value === "" || value === "\0") native.set(row, [])
		else if (key) native.set(row, [key])
		else unsupported.add(name)
	}

	// Explicit App Shortcuts win across actions, followed by Arc changes, then defaults.
	// Keep the Arc shortcut as an alias when the same command has a macOS override.
	const bindings: Record<string, string[]> = {}
	const owners = new Map<string, ActionId>()
	const add = (id: ActionId, keys: readonly string[], source?: Mapping) => {
		const list = (bindings[id] ??= [])
		for (const key of keys) {
			const owner = owners.get(key)
			if (owner === id) continue
			if (owner) {
				unsupported.add(`${id} (${key} → ${owner})`)
				continue
			}
			owners.set(key, id)
			list.push(key)
			// Bark can open page tools, but cannot activate Arc's element picker.
			if (source === inspect) unsupported.add("Inspect Elements (Developer Tools only)")
		}
	}
	for (const [row, keys] of native) add(row[0], keys, row)
	for (const [row, keys] of overrides) if (native.get(row)?.length !== 0) add(row[0], keys, row)
	for (const row of mappings) {
		const [id, keys] = row
		if (native.has(row) || overrides.has(row)) continue
		if (keys.length || id === "NewFolder" || id === "SendFeedback") add(id, keys, row)
	}
	if (bindings.NextTab?.length) add("NextTab", ["⌃⇥"])
	if (bindings.PreviousTab?.length) add("PreviousTab", ["⌃⇧⇥"])
	return { bindings, unsupported: [...unsupported] }
}
