/**
 * Chrome and its kind as the import reads them from disk (`chromium.ts` makes sense of what is read): the
 * profiles there are, a profile's bookmarks with their icons, and its history. Nothing in the browser is
 * changed. Its databases are locked while it runs, so each is read from a copy, which goes once it is.
 * `browser.ts` shows what is found and does the importing.
 */
import { ChromiumImport, type ChromiumBrowser, type ChromiumProfile } from "@bark/protocol"
import { Context, Data, Effect, FileSystem, Layer, Option, Schema } from "effect"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { chromiumVisits } from "./chromium-visits.ts"
import { Arc } from "./arc-import.ts"
import {
	type Bookmark,
	BOOKMARK_FILES,
	bookmarksOfFiles,
	FaviconRow,
	faviconsOf,
	HistoryRow,
	profilesOf,
} from "./chromium.ts"
import { type ChromiumHome, chromiumHomesOf, placesFrom } from "./places.ts"

/** Something the import could not bring over, said as the sheet shows it. */
class ChromiumImportProblem extends Data.TaggedError("ChromiumImportProblem")<{
	readonly message: string
}> {}

/** A profile the last scan found, by the id the sheet knows it by. */
interface FoundProfile {
	readonly browser: ChromiumBrowser
	readonly dir: string
}

const HISTORY_QUERY = `
	SELECT url, title, visit_count, last_visit_time / 1000 AS last_visit
	FROM urls
	WHERE hidden = 0 AND last_visit_time > 0
	ORDER BY last_visit_time DESC`

const FAVICONS_QUERY = `
	SELECT icon_mapping.page_url AS page_url, favicon_bitmaps.width AS width,
		favicon_bitmaps.image_data AS image_data
	FROM icon_mapping JOIN favicon_bitmaps ON favicon_bitmaps.icon_id = icon_mapping.icon_id
	WHERE icon_mapping.page_url IN (SELECT value FROM json_each(?))`

const decodeHistoryRow = Schema.decodeUnknownOption(HistoryRow)
const decodeFaviconRow = Schema.decodeUnknownOption(FaviconRow)

/** BOUNDARY: the rows of the browser's `History`, as SQLite gives them. */
export const historyRowsIn = (database: DatabaseSync): ReadonlyArray<HistoryRow> =>
	database
		.prepare(HISTORY_QUERY)
		.all()
		.flatMap((row) => Option.toArray(decodeHistoryRow(row)))

/** BOUNDARY: the rows of the browser's `Favicons` for the pages at `urls`, as SQLite gives them. */
export const faviconRowsIn = (
	database: DatabaseSync,
	urls: ReadonlyArray<string>,
): ReadonlyArray<FaviconRow> =>
	database
		.prepare(FAVICONS_QUERY)
		.all(JSON.stringify(urls))
		.flatMap((row) => Option.toArray(decodeFaviconRow(row)))

/**
 * The text of each of the profile's bookmark files there is (`BOOKMARK_FILES`), `null` for one that is
 * there but cannot be read. A file that is not there is no problem: a profile may keep none.
 */
const readBookmarkFilesWith = (fs: FileSystem.FileSystem) => (profileDir: string) =>
	Effect.forEach(BOOKMARK_FILES, (name) => {
		const file = join(profileDir, name)
		return fs.exists(file).pipe(
			Effect.orElseSucceed(() => false),
			Effect.flatMap((there) =>
				there
					? fs.readFileString(file).pipe(
							Effect.map((text): ReadonlyArray<string | null> => [text]),
							Effect.orElseSucceed((): ReadonlyArray<string | null> => [null]),
						)
					: Effect.succeed<ReadonlyArray<string | null>>([]),
			),
		)
	}).pipe(Effect.map((texts) => texts.flat()))

/** What the sheet says of a profile whose bookmarks are there but could not be read. */
const unreadableBookmarks = (browser: ChromiumBrowser) => `Couldn't read ${browser}'s bookmarks file.`

/**
 * The profiles in each of `homes` that have bookmarks or a history, and where each is, by the id the
 * sheet knows it by.
 */
export const scanHomes = Effect.fn("Chromium.scanHomes")(function* (homes: ReadonlyArray<ChromiumHome>) {
	const fs = yield* FileSystem.FileSystem
	const readText = (file: string) => fs.readFileString(file).pipe(Effect.option)
	const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false))
	const readBookmarkFiles = readBookmarkFilesWith(fs)
	const found = new Map<string, FoundProfile>()
	const profiles: Array<ChromiumProfile> = []
	for (const home of homes) {
		if (!(yield* exists(home.userData))) continue
		const state = yield* readText(join(home.userData, "Local State"))
		for (const { dir, name } of profilesOf(Option.getOrNull(state))) {
			const profileDir = join(home.userData, dir)
			const { bookmarks, unreadable } = bookmarksOfFiles(
				yield* readBookmarkFiles(profileDir),
				home.browser,
			)
			const history = yield* exists(join(profileDir, "History"))
			if (bookmarks.length === 0 && !history && !unreadable) continue
			const id = `${home.browser}:${profileDir}`
			found.set(id, { browser: home.browser, dir: profileDir })
			profiles.push({
				id,
				browser: home.browser,
				name,
				bookmarks: bookmarks.length,
				bookmarksProblem: unreadable ? unreadableBookmarks(home.browser) : null,
				history,
			})
		}
	}
	return { profiles, found: found satisfies ReadonlyMap<string, FoundProfile> }
})

export class Chromium extends Context.Service<Chromium>()("bark/Chromium", {
	make: Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const arc = yield* Arc
		const places = placesFrom(process.env, homedir())
		const found = new Map<string, FoundProfile>()

		/** Where each browser keeps its profiles here, Arc's Chromium profile among them when Arc is here. */
		const homes = Effect.gen(function* () {
			const arcDir = yield* arc.directory
			const arcHome: ReadonlyArray<ChromiumHome> = Option.isSome(arcDir)
				? [{ browser: "Arc", userData: join(arcDir.value, "User Data") }]
				: []
			return [...chromiumHomesOf(process.platform, places), ...arcHome]
		})

		/** Reads the database at `file` from a copy of it, which goes once it is read. */
		const readDatabase = <A>(file: string, read: (database: DatabaseSync) => A) =>
			Effect.gen(function* () {
				const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "bark-import-" })
				const copy = join(temporary, basename(file))
				yield* fs.copyFile(file, copy)
				for (const suffix of ["-wal", "-shm"])
					yield* fs.copyFile(`${file}${suffix}`, `${copy}${suffix}`).pipe(Effect.ignore)
				const database = yield* Effect.acquireRelease(
					Effect.try(() => new DatabaseSync(copy, { readOnly: true })),
					(opened) => Effect.sync(() => opened.close()),
				)
				return yield* Effect.try(() => read(database))
			}).pipe(Effect.scoped)

		/**
		 * Every profile of every such browser here that has bookmarks or a history. What the sheet sends
		 * back names one of these, and nothing else is read.
		 */
		const scan = Effect.gen(function* () {
			const { profiles, found: scanned } = yield* scanHomes(yield* homes)
			found.clear()
			for (const [id, profile] of scanned) found.set(id, profile)
			return ChromiumImport.cases.Ready.make({ profiles })
		}).pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.withSpan("Chromium.scan"))

		const profileOf = (id: string) =>
			Effect.fromNullishOr(found.get(id)).pipe(
				Effect.mapError(
					() => new ChromiumImportProblem({ message: "That profile isn't there any more." }),
				),
			)

		/**
		 * The profile's bookmarks, each with the icon the browser keeps for its page where it has one. Icons
		 * that cannot be read leave the bookmarks without them.
		 */
		const readBookmarks = Effect.fn("Chromium.readBookmarks")(function* (id: string) {
			const { browser, dir } = yield* profileOf(id)
			const { bookmarks, unreadable } = bookmarksOfFiles(yield* readBookmarkFilesWith(fs)(dir), browser)
			// One file read and another not still brings what was read; with none read it is a problem.
			if (unreadable && bookmarks.length === 0)
				return yield* new ChromiumImportProblem({ message: unreadableBookmarks(browser) })
			const icons = yield* readDatabase(join(dir, "Favicons"), (database) =>
				faviconsOf(
					faviconRowsIn(
						database,
						bookmarks.map((bookmark) => bookmark.url),
					),
				),
			).pipe(Effect.orElseSucceed((): ReadonlyMap<string, string> => new Map()))
			return bookmarks.map((bookmark): Bookmark => ({
				...bookmark,
				favicon: icons.get(bookmark.url) ?? null,
			}))
		})

		/** Individual visits, with a stable import key for each source record. */
		const readHistory = Effect.fn("Chromium.readHistory")(function* (id: string) {
			const { browser, dir } = yield* profileOf(id)
			return yield* readDatabase(join(dir, "History"), (db) => [
				...chromiumVisits(db, browser, basename(dir)),
			]).pipe(
				Effect.mapError(
					() =>
						new ChromiumImportProblem({
							message: `Couldn't read ${browser}'s history. Quitting ${browser} and importing again may help.`,
						}),
				),
			)
		})

		return { scan, readBookmarks, readHistory }
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(NodeServices.layer))
}
