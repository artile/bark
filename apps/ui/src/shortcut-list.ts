/**
 * What the keyboard shortcuts sheet (`Shortcuts.ts`, ⌘/) lists: every action that has a shortcut, by
 * what it acts on, and the numbered ones the app menu adds (⌘1 to ⌘9, ⌃1 to ⌃9), which are not actions.
 */
import { type ActionId, actionOf, actionSupported, type BrowserState } from "@bark/protocol"

export interface ShortcutRow {
	readonly title: string
	/** The keys, one chip each: `⇧⌘C` is three. */
	readonly keys: ReadonlyArray<string>
	/** The action the keys run, which a host that cannot run it leaves out. The numbered rows have none. */
	readonly action?: ActionId
}

export interface ShortcutSection {
	readonly title: string
	readonly rows: ReadonlyArray<ShortcutRow>
}

const action = (id: ActionId): ShortcutRow => {
	const { title, shortcut } = actionOf(id)
	return { title: title.replace(/…$/, ""), keys: Array.from(shortcut ?? ""), action: id }
}

export const SHORTCUT_SECTIONS: ReadonlyArray<ShortcutSection> = [
	{
		title: "Tabs",
		rows: [
			action("NewTab"),
			action("OpenLocation"),
			action("CloseTab"),
			action("ReopenClosedTab"),
			action("NextTab"),
			action("PreviousTab"),
			{ title: "Go to Tab 1 to 8", keys: ["⌘", "1–8"] },
			{ title: "Go to Last Tab", keys: ["⌘", "9"] },
			action("TogglePin"),
			action("NewFolder"),
			action("SplitView"),
		],
	},
	{
		title: "Page",
		rows: [
			action("CopyUrl"),
			action("CopyMarkdownUrl"),
			action("TakeScreenshot"),
			action("OpenInTab"),
			action("Reload"),
			action("ReloadWithoutCache"),
			action("ClearCacheAndReload"),
			action("GoBack"),
			action("GoForward"),
			action("FindInPage"),
			action("FindNext"),
			action("FindPrevious"),
			action("ZoomIn"),
			action("ZoomOut"),
			action("ActualSize"),
			action("ViewSource"),
			action("Print"),
			action("PictureInPicture"),
			action("OpenDevTools"),
		],
	},
	{
		title: "Window",
		rows: [
			action("ToggleSidebar"),
			action("ShowHistory"),
			action("ShowDownloads"),
			action("ToggleFullScreen"),
			action("NextProfile"),
			action("PreviousProfile"),
			{ title: "Go to Profile 1 to 9", keys: ["⌃", "1–9"] },
			action("NewPrivateProfile"),
			action("OpenUiDevTools"),
			action("ShowShortcuts"),
			action("SendFeedback"),
			action("ShowSettings"),
			action("ClearBrowsingData"),
		],
	},
]

/**
 * The sections with only the rows whose name has every word typed, leaving out those left empty, and the
 * rows of actions `host` cannot run: their keys do nothing there.
 */
export const shortcutMatches = (
	query: string,
	host: Pick<BrowserState, "unsupported"> | null = null,
): ReadonlyArray<ShortcutSection> => {
	const words = query
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word !== "")
	const limits = host?.unsupported ?? []
	if (words.length === 0 && limits.length === 0) return SHORTCUT_SECTIONS
	return SHORTCUT_SECTIONS.flatMap((section) => {
		const rows = section.rows.filter(
			(row) =>
				(row.action === undefined || actionSupported(row.action, { unsupported: limits })) &&
				words.every((word) => row.title.toLowerCase().includes(word)),
		)
		return rows.length === 0 ? [] : [{ title: section.title, rows }]
	})
}
