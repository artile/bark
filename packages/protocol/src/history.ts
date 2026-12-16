/**
 * A profile's browsing history: every page it visited, once each, newest first, as the command palette
 * searches it. The shell sends it to the palette's view on a channel of its own (`Channel.history`),
 * only while the palette is open. It stays out of UI state updates and agent snapshots.
 */
import { Schema } from "effect"

export const HistoryEntry = Schema.Struct({
	url: Schema.String,
	title: Schema.String,
	/** Its icon's URL as the shell last saw it. Inline (`data:`) icons are not kept: the file would swell. */
	favicon: Schema.NullOr(Schema.String),
	/** When it was last visited, in ms since the epoch. */
	lastVisit: Schema.Finite,
	/**
	 * How many times it was visited, which ranks the palette's inline completion. Absent from a history
	 * written before it was counted, where each page counts once.
	 */
	visits: Schema.optionalKey(Schema.Int),
})
export type HistoryEntry = typeof HistoryEntry.Type

/** What is sent to the palette, newest first. */
export const History = Schema.Array(HistoryEntry)
export type History = typeof History.Type

/** How many recent URLs the palette caches. The visit journal has no such limit. */
export const MAX_HISTORY = 1000

/** Only web pages are remembered: not `about:`, `data:`, extension pages or the browser's own. */
export const isRemembered = (url: string) => /^https?:\/\//i.test(url)

/**
 * The history with `url` visited at `at`: moved to the front, keeping the title and icon it had until the
 * page says otherwise, and the oldest dropped past `MAX_HISTORY`. `replacing` is the URL the visit takes
 * the place of, which is forgotten: the page rewrote its address in place. A URL that is not remembered changes
 * nothing.
 */
export const recordVisit = (
	history: ReadonlyArray<HistoryEntry>,
	page: { readonly url: string; readonly title: string; readonly favicon: string | null },
	at: number,
	replacing?: string,
): ReadonlyArray<HistoryEntry> => {
	if (!isRemembered(page.url)) return history
	const before =
		history.find((entry) => entry.url === page.url) ?? history.find((entry) => entry.url === replacing)
	const entry: HistoryEntry = {
		url: page.url,
		title: page.title === "" ? (before?.title ?? "") : page.title,
		favicon: page.favicon ?? before?.favicon ?? null,
		lastVisit: at,
		// A page rewriting its address in place is the same visit, not another one.
		visits: (before?.visits ?? 1) + (before === undefined || replacing === before.url ? 0 : 1),
	}
	return [entry, ...history.filter((each) => each.url !== page.url && each.url !== replacing)].slice(
		0,
		MAX_HISTORY,
	)
}

/**
 * The history with the title or icon of the page at `url` as it now is, where it was; a URL not in it
 * changes nothing. An empty title or no icon leaves the one it had.
 */
export const describeVisit = (
	history: ReadonlyArray<HistoryEntry>,
	page: { readonly url: string; readonly title: string; readonly favicon: string | null },
): ReadonlyArray<HistoryEntry> => {
	const at = history.findIndex((entry) => entry.url === page.url)
	const before = history[at]
	if (before === undefined) return history
	const title = page.title === "" ? before.title : page.title
	const favicon = page.favicon ?? before.favicon
	if (title === before.title && favicon === before.favicon) return history
	return history.with(at, { ...before, title, favicon })
}

/**
 * The history with `imported` (another browser's, newest first) joined to it: a page already here keeps
 * its title and icon and takes the later visit and the higher count of the two, so importing the same
 * history twice changes nothing the second time. The oldest go past `MAX_HISTORY`.
 */
export const mergeHistory = (
	history: ReadonlyArray<HistoryEntry>,
	imported: ReadonlyArray<HistoryEntry>,
): ReadonlyArray<HistoryEntry> => {
	const byUrl = new Map(history.map((entry) => [entry.url, entry]))
	for (const entry of imported) {
		if (!isRemembered(entry.url)) continue
		const before = byUrl.get(entry.url)
		byUrl.set(
			entry.url,
			before === undefined
				? entry
				: {
						...before,
						title: before.title === "" ? entry.title : before.title,
						lastVisit: Math.max(before.lastVisit, entry.lastVisit),
						visits: Math.max(before.visits ?? 1, entry.visits ?? 1),
					},
		)
	}
	return [...byUrl.values()].sort((a, b) => b.lastVisit - a.lastVisit).slice(0, MAX_HISTORY)
}

/** Journal pages only cross the trusted overlay channel, never an agent snapshot. */
export const VISITS_PER_PAGE = 80
export const VisitFilter = Schema.Struct({
	text: Schema.String,
	from: Schema.NullOr(Schema.Int),
	until: Schema.NullOr(Schema.Int),
	includeHidden: Schema.Boolean,
	offset: Schema.Int,
})
export type VisitFilter = typeof VisitFilter.Type
export const VisitPage = Schema.Struct({
	profile: Schema.String,
	request: Schema.Int,
	total: Schema.Int,
	offset: Schema.Int,
	failed: Schema.Boolean,
	rows: Schema.Array(
		Schema.Struct({
			id: Schema.Int,
			url: Schema.String,
			title: Schema.String,
			at: Schema.Finite,
			source: Schema.String,
			hidden: Schema.Boolean,
		}),
	),
})
export type VisitPage = typeof VisitPage.Type
