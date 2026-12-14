/**
 * What the keyboard shortcuts sheet (`Shortcuts.ts`, ⌘/) lists: every action that has a shortcut, by
 * what it acts on, and the numbered ones the app menu adds (⌘1 to ⌘9, ⌃1 to ⌃9), which are not actions.
 */
import { ACTIONS, type ActionId, actionOf, type BrowserState } from "@bark/protocol"
import { bindingsFor } from "./keys.ts"

export interface ShortcutRow {
	readonly title: string
	/** The keys, one chip each: `⇧⌘C` is three. */
	readonly keys: ReadonlyArray<string>
}

export interface ShortcutSection {
	readonly title: string
	readonly rows: ReadonlyArray<ShortcutRow>
}

const sectionsFor = (shortcuts: BrowserState["shortcuts"]): ReadonlyArray<ShortcutSection> => {
	const listed = new Set<ActionId>()
	const action = (id: ActionId): ReadonlyArray<ShortcutRow> => {
		listed.add(id)
		const title = actionOf(id).title.replace(/…$/, "")
		return bindingsFor(id, shortcuts).map((shortcut) => ({ title, keys: Array.from(shortcut) }))
	}
	const sections: Array<ShortcutSection> = [
		{
			title: "Tabs",
			rows: [
				...action("NewTab"),
				...action("OpenLocation"),
				...action("CloseTab"),
				...action("ReopenClosedTab"),
				...action("NextTab"),
				...action("PreviousTab"),
				{ title: "Go to Tab 1 to 8", keys: ["⌘", "1–8"] },
				{ title: "Go to Last Tab", keys: ["⌘", "9"] },
				...action("TogglePin"),
				...action("NewFolder"),
				...action("SplitView"),
			],
		},
		{
			title: "Page",
			rows: [
				...action("CopyUrl"),
				...action("CopyMarkdownUrl"),
				...action("TakeScreenshot"),
				...action("OpenInTab"),
				...action("Reload"),
				...action("ReloadWithoutCache"),
				...action("ClearCacheAndReload"),
				...action("GoBack"),
				...action("GoForward"),
				...action("FindInPage"),
				...action("FindNext"),
				...action("FindPrevious"),
				...action("ZoomIn"),
				...action("ZoomOut"),
				...action("ActualSize"),
				...action("ViewSource"),
				...action("Print"),
				...action("PictureInPicture"),
				...action("OpenDevTools"),
			],
		},
		{
			title: "Window",
			rows: [
				...action("ToggleSidebar"),
				...action("ShowHistory"),
				...action("ShowDownloads"),
				...action("ToggleFullScreen"),
				...action("NextProfile"),
				...action("PreviousProfile"),
				{ title: "Go to Profile 1 to 9", keys: ["⌃", "1–9"] },
				...action("NewPrivateProfile"),
				...action("OpenUiDevTools"),
				...action("ShowShortcuts"),
				...action("SendFeedback"),
				...action("ShowSettings"),
				...action("ClearBrowsingData"),
			],
		},
	]

	// A binding can enable an action with no built-in shortcut, e.g. Duplicate Tab.
	const extra = ACTIONS.filter(({ id }) => !listed.has(id)).flatMap(({ id }) => action(id))
	if (extra.length) sections.push({ title: "Other", rows: extra })
	return sections.filter((section) => section.rows.length > 0)
}

export const SHORTCUT_SECTIONS = sectionsFor(undefined)

/** The sections with only the rows whose name has every word typed, leaving out those left empty. */
export const shortcutMatches = (
	query: string,
	shortcuts?: BrowserState["shortcuts"],
): ReadonlyArray<ShortcutSection> => {
	const sections = shortcuts === undefined ? SHORTCUT_SECTIONS : sectionsFor(shortcuts)
	const words = query
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word !== "")
	if (words.length === 0) return sections
	return sections.flatMap((section) => {
		const rows = section.rows.filter((row) =>
			words.every((word) => row.title.toLowerCase().includes(word)),
		)
		return rows.length === 0 ? [] : [{ title: section.title, rows }]
	})
}
