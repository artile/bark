/**
 * Each profile's tabs, as `sidebar.json` and `closed-tabs.json` keep them (`tabs.ts`): written when they
 * changed, and opened again, asleep, at launch, with their groups, splits and Pinned folders.
 */
import {
	FolderId,
	GroupId,
	MAX_SPLIT_TABS,
	normalSizes,
	SplitId,
	type TabGroup,
	TabId,
	type TabZone,
} from "@bark/protocol"
import { Effect } from "effect"
import { join } from "node:path"
import {
	historyOf,
	nameOf,
	type OpenTab,
	type Profile,
	type SleepingTab,
	titleOf,
	urlOf,
} from "./browser-model.ts"
import { savedOfTree, treeOfSaved } from "@bark/browser-state/pinned"
import { savedClosedTabs, savedHistory, savedTabs } from "./saved.ts"
import { type makeSnapshots, SNAPSHOT_DIR, unusedSnapshots } from "./snapshots.ts"
import { Storage } from "./storage.ts"
import { isSavedTab, type SavedClosedTab, type SavedTab, trimHistory } from "@bark/browser-state/tabs"
import { makeSessionWriter } from "./session-writes.ts"
import type { ChangeSet, SidebarState } from "@bark/browser-state"

export interface TabPersistenceOptions {
	/** Every profile; the Private one's tabs are kept in memory alone. */
	readonly profiles: ReadonlyArray<Profile>
	/** Every profile's tabs. */
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	/** Whether the window is closing or gone: what its pages were was saved as it started to close. */
	readonly tearingDown: () => boolean
	readonly groupOf: (tab: TabId) => TabGroup | undefined
	readonly groups: () => ReadonlyArray<TabGroup>
	readonly setGroups: (groups: Array<TabGroup>) => void
	readonly addTab: (owner: Profile, zone: TabZone, page: SleepingTab, index: number) => OpenTab
	readonly snapshots: ReturnType<typeof makeSnapshots>
}

export const makeTabPersistence = Effect.fnUntraced(function* ({
	profiles,
	tabs,
	tearingDown,
	groupOf,
	groups: currentGroups,
	setGroups,
	addTab,
	snapshots,
}: TabPersistenceOptions) {
	const storage = yield* Storage
	const runFork = Effect.runForkWith(yield* Effect.context<never>())

	/**
	 * Set while the saved tabs are opened at launch. Until every profile's are open, a write would
	 * save a profile not restored yet as empty, before it is read.
	 */
	let restoring = true

	const sidebarText = (each: SidebarState, pinsOnly = false) => {
		const keep = (id: TabId, zone: TabZone, folder: FolderId | undefined): SavedTab | undefined => {
			const open = tabs.get(id)
			if (open === undefined) return undefined
			let tab: SavedTab = {
				url: urlOf(open),
				zone,
				title: titleOf(open),
				favicon: open.favicon,
			}
			if (open.syncId !== undefined) tab = { ...tab, syncId: open.syncId }
			// The Archive counts how long a Today tab went unseen, across launches too.
			if (zone === "Today") tab = { ...tab, lastShown: open.lastShown }
			if (each.activeTabId === id) tab = { ...tab, active: true }
			if (folder !== undefined) tab = { ...tab, folder }
			const name = nameOf(open, zone)
			if (name !== null) tab = { ...tab, name }
			// Back and Forward come back too; a tab on its first page has nothing more to keep.
			const history = pinsOnly ? null : historyOf(open)
			const trimmed = history === null || history.entries.length < 2 ? undefined : trimHistory(history)
			if (trimmed !== undefined) tab = { ...tab, history: trimmed }
			// A split comes back as one; Favorites are never in one.
			const split = each.splits.find((candidate) => candidate.tabs.includes(id))
			const size = split?.sizes[split.tabs.indexOf(id)]
			if (zone !== "Favorite" && split !== undefined && size !== undefined)
				tab = { ...tab, split: { id: split.id, size } }
			// So does a group, which holds Today tabs alone.
			const group = zone === "Today" ? groupOf(id) : undefined
			if (group !== undefined) {
				const { name, color, collapsed } = group
				tab = { ...tab, group: { id: group.id, name, color, collapsed } }
			}
			return tab
		}
		/** The zone's tabs in the sidebar's order, outside any folder. */
		const keepZone = (zone: TabZone) =>
			each.order.flatMap((placed) => {
				const saved = placed.zone === zone ? keep(placed.id, zone, undefined) : undefined
				return saved === undefined ? [] : [saved]
			})
		const kept = [
			...keepZone("Favorite"),
			...savedOfTree(each.pinnedTree, (id, folder) => keep(id, "Pinned", folder)),
			// Today's tabs, newest first, as the sidebar shows them.
			...(pinsOnly ? [] : keepZone("Today")),
		]
		return savedTabs.write(kept)
	}
	const closedText = (each: Profile) =>
		savedClosedTabs.write(
			each.closed.map(({ url, title, favicon, zone, index, history }) => {
				let tab: SavedClosedTab = { url, zone, index }
				if (title !== undefined) tab = { ...tab, title }
				if (favicon !== undefined) tab = { ...tab, favicon }
				const trimmed = history === null ? undefined : trimHistory(history)
				if (trimmed !== undefined) tab = { ...tab, history: trimmed }
				return tab
			}),
		)

	const makeWriters = Effect.fnUntraced(function* (owner: Profile) {
		const present = () => !tearingDown() && profiles.includes(owner)
		const enabled = () => !restoring && present()
		// History is loaded before registration and can change while other profiles are restoring.
		const history = yield* makeSessionWriter(
			storage,
			join(owner.dir, savedHistory.name),
			() => savedHistory.write(owner.history),
			present,
			2000,
		)
		const sidebar = yield* makeSessionWriter(
			storage,
			join(owner.dir, savedTabs.name),
			() => sidebarText(owner),
			enabled,
		)
		const closed = yield* makeSessionWriter(
			storage,
			join(owner.dir, savedClosedTabs.name),
			() => closedText(owner),
			enabled,
		)
		// Keep the first snapshot of a burst so deleting a folder preserves all its children.
		let recoveryText: string | undefined
		const recovery = yield* makeSessionWriter(
			storage,
			join(owner.dir, "pinned-recovery.json"),
			() => recoveryText ?? "[]",
			() => enabled() && recoveryText !== undefined,
		)
		const preserve = (before: SidebarState) => {
			if (recovery.pending()) return
			recoveryText = sidebarText(before, true)
			recovery.changed()
		}
		return { sidebar, closed, history, recovery, preserve }
	})
	const writers = new WeakMap<Profile, Effect.Success<ReturnType<typeof makeWriters>>>()
	const register = Effect.fnUntraced(function* (owner: Profile) {
		if (!owner.private) writers.set(owner, yield* makeWriters(owner))
	})
	const changed = (owner: Profile, changes?: ChangeSet) => {
		if (restoring || tearingDown()) return
		const files = writers.get(owner)
		if (changes?.pinsBefore) files?.preserve(changes.pinsBefore)
		if (!changes || changes.tabs) files?.sidebar.changed()
		if (changes?.closed) files?.closed.changed()
	}
	const flush = () => {
		for (const profile of profiles) {
			const files = writers.get(profile)
			files?.recovery.flush()
			files?.sidebar.flush()
			files?.closed.flush()
			if (files?.history.pending()) files.history.flush()
		}
	}

	/** Opens the profile's saved tabs, asleep, and its closed tabs, as they were written. */
	const restore = Effect.fnUntraced(function* (each: Profile) {
		let whole = false
		const text = yield* storage.load(join(each.dir, savedTabs.name), (contents) => {
			const status = savedTabs.readable(contents)
			whole = status === "Whole"
			return status
		})
		const saved = savedTabs.read(text)
		// The snapshots its tabs left last time, which they show as they wake; those of tabs gone since go.
		const snapshotDir = join(each.dir, SNAPSHOT_DIR)
		const snapshotNames = yield* storage.list(snapshotDir)
		const unused = unusedSnapshots(
			snapshotNames,
			saved.flatMap((entry) => (isSavedTab(entry) ? [entry.url] : [])),
		)
		snapshots.found(
			each.dir,
			snapshotNames.filter((name) => !unused.includes(name)),
		)
		for (const name of unused) void runFork(storage.remove(join(snapshotDir, name)))
		const splits = new Map<string, { tabs: Array<TabId>; sizes: Array<number> }>()
		/** The tab the profile showed when it was saved, or else its first: the one it shows again. */
		let first: TabId | undefined
		let marked: TabId | undefined
		const entries = saved.map((entry) => {
			if (!isSavedTab(entry)) return entry
			const open = addTab(each, entry.zone, entry, Infinity)
			if (entry.syncId !== undefined) open.syncId = entry.syncId
			if (entry.lastShown !== undefined) open.lastShown = entry.lastShown
			// It wakes where it was, with its Back and Forward.
			if (entry.history !== undefined)
				open.history = { entries: [...entry.history.entries], index: entry.history.index }
			const tab = open.id
			first ??= tab
			if (entry.active === true) marked ??= tab
			// A Today tab's group comes back with it, its tabs in the order they were saved.
			if (entry.group !== undefined && entry.zone === "Today") {
				const { id, name, color, collapsed } = entry.group
				const groups = currentGroups()
				const known = groups.find((group) => group.id === id)
				setGroups(
					known === undefined
						? [...groups, { id: GroupId.make(id), name, color, collapsed, tabs: [tab] }]
						: groups.map((group) =>
								group === known ? { ...group, tabs: [...group.tabs, tab] } : group,
							),
				)
			}
			// A split comes back as one, its tabs in the order they were saved. Favorites are never in one.
			if (entry.split !== undefined && entry.zone !== "Favorite" && entry.group === undefined) {
				const split = splits.get(entry.split.id) ?? { tabs: [], sizes: [] }
				split.tabs.push(tab)
				split.sizes.push(entry.split.size)
				splits.set(entry.split.id, split)
			}
			return { kind: "Tab" as const, tab, zone: entry.zone, folder: entry.folder }
		})
		const restoredSplits = [...splits].flatMap(([id, split]) => {
			const kept = split.tabs.slice(0, MAX_SPLIT_TABS)
			const sizes = normalSizes(split.sizes.slice(0, kept.length), kept.length)
			return kept.length < 2 ? [] : [{ id: SplitId.make(id), tabs: kept, sizes }]
		})
		writers.get(each)?.sidebar.restored(savedTabs.write(saved))
		const closed = savedClosedTabs.read(
			yield* storage.load(join(each.dir, savedClosedTabs.name), savedClosedTabs.readable),
		)
		const restoredClosed = closed.map(({ history, ...tab }) => ({
			...tab,
			history: history === undefined ? null : { entries: [...history.entries], index: history.index },
		}))
		writers.get(each)?.closed.restored(savedClosedTabs.write(closed))
		each.dispatch({
			_tag: "Restore",
			state: {
				pinnedTree: treeOfSaved(entries),
				splits: restoredSplits,
				closed: restoredClosed,
				activeTabId: each.activeTabId ?? marked ?? first ?? null,
			},
		})
		return whole
	})

	return {
		register,
		// Sync assigns durable ids even to unchanged tabs. Wait for older saves before writing them.
		checkpoint: Effect.suspend(() =>
			Effect.forEach(
				profiles.filter((owner) => !owner.private),
				(owner) => writers.get(owner)?.sidebar.checkpoint ?? Effect.succeed(false),
			).pipe(Effect.map((results) => results.every(Boolean))),
		),
		changed,
		historyChanged: (owner: Profile) => writers.get(owner)?.history.changed(),
		/** After deletion, persist owner.history now even if no historyChanged notification was sent. */
		flushHistory: (owner: Profile): boolean => writers.get(owner)?.history.flush(true) ?? false,
		cosmetic: (owner: Profile) => {
			if (!restoring && !tearingDown()) writers.get(owner)?.sidebar.changed(true)
		},
		flush,
		save: (owner: Profile) => {
			const files = writers.get(owner)
			if (files)
				void runFork(
					Effect.all([files.sidebar.save, files.closed.save, files.history.save], {
						discard: true,
					}),
				)
		},
		restore,
		/** Every profile's tabs are open: from now on they are written as they change. */
		finishRestoring: () => {
			restoring = false
			for (const owner of profiles) changed(owner)
		},
	}
})
