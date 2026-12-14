import { Effect, FileSystem, Fiber, Option } from "effect"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { wholly } from "./recovery.ts"
import { savedArchive } from "./archive.ts"
import { savedBoosts } from "./boosts.ts"
import { savedClosedTabs, savedHistory, savedLiveFolders, savedPinnedExtensions, savedTabs } from "./saved.ts"
import { SNAPSHOT_DIR } from "./snapshots.ts"
import { isInside, Storage } from "./storage.ts"

/** Runs `test` with the storage and a directory of its own, which goes when the test is over. */
const withStorage = <A>(test: (storage: Storage["Service"], directory: string) => Effect.Effect<A>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const directory = yield* fs.makeTempDirectoryScoped({ prefix: "bark-storage-" })
		return yield* test(yield* Storage, directory)
	}).pipe(Effect.scoped, Effect.provide([Storage.layer, NodeServices.layer]), Effect.runPromise)

describe("Storage", () => {
	it("reads a file that is not there as undefined, and one it wrote as its text", async () => {
		const [missing, written, text] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, "layout.json")
				const before = yield* storage.read(file)
				const wrote = yield* storage.write(file, '{"sidebarWidth":260}')
				return [before, wrote, yield* storage.read(file)] as const
			}),
		)
		expect(missing).toBeUndefined()
		expect(written).toBe(true)
		expect(text).toBe('{"sidebarWidth":260}')
	})

	it("says a file was not written instead of failing", async () => {
		const written = await withStorage((storage, directory) =>
			storage.write(join(directory, "no-such-directory", "layout.json"), "{}"),
		)
		expect(written).toBe(false)
	})

	it("keeps the last of several writes started together", async () => {
		const text = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, "sidebar.json")
				yield* Effect.forEach(["one", "two", "three"], (each) => storage.write(file, each), {
					concurrency: "unbounded",
					discard: true,
				})
				return yield* storage.read(file)
			}),
		)
		expect(text).toBe("three")
	})

	it("appends lines, and makes and removes directories with what is in them", async () => {
		const [log, afterRemove] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const profile = join(directory, "profiles", "work")
				yield* storage.makeDirectory(profile)
				const file = join(profile, "agent-log.ndjson")
				yield* storage.append(file, "first")
				yield* storage.append(file, "second")
				const lines = yield* storage.read(file)
				yield* storage.removeDirectory(profile)
				return [lines, yield* storage.read(file)] as const
			}),
		)
		expect(log).toBe("first\nsecond\n")
		expect(afterRemove).toBeUndefined()
	})

	it("leaves no file of its own beside the one it wrote", async () => {
		const names = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				yield* storage.write(join(directory, "layout.json"), "{}")
				yield* storage.write(join(directory, "layout.json"), "[]")
				return yield* storage.list(directory)
			}),
		)
		expect(names).toEqual(["layout.json"])
	})

	it("keeps the version a profile file's write replaces as its backup", async () => {
		const [text, backup] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, "sidebar.json")
				yield* storage.save(file, "first")
				yield* storage.save(file, "second")
				return [yield* storage.read(file), yield* storage.read(`${file}.bak`)] as const
			}),
		)
		expect(text).toBe("second")
		expect(backup).toBe("first")
	})

	it("replaces history atomically without keeping deleted visits in a backup", () =>
		withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, savedHistory.name)
				yield* storage.write(file, "old")
				yield* storage.write(file + ".bak", "legacy")
				expect(yield* storage.save(file, "new")).toBe(true)
				expect(yield* storage.list(directory)).toEqual([savedHistory.name])
				const pending = storage.save(file, "superseded")
				expect(storage.saveNow(file, "[]")).toBe(true)
				yield* pending
				expect(yield* storage.read(file)).toBe("[]")
				expect(yield* storage.list(directory)).toEqual([savedHistory.name])
			}),
		))

	it("preserves the previous cache on failure and fences off writes requested before the clear", () =>
		withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, savedHistory.name)
				yield* storage.write(file, "previous")
				const pending = storage.save(file, "superseded")
				// A directory cannot be unlinked as a legacy backup.
				yield* storage.makeDirectory(file + ".bak")
				expect(storage.saveNow(file, "[]")).toBe(false)
				yield* storage.removeDirectory(file + ".bak")
				yield* pending
				expect(yield* storage.read(file)).toBe("previous")
				expect(yield* storage.list(directory)).toEqual([savedHistory.name])
			}),
		))

	it("does not let a write still waiting land over the one the quit made at once", async () => {
		const [text, backup] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, "sidebar.json")
				const waiting = yield* Effect.forkChild(storage.save(file, "older"))
				storage.saveNow(file, "newer")
				yield* Fiber.join(waiting)
				return [yield* storage.read(file), yield* storage.read(`${file}.bak`)] as const
			}),
		)
		expect(text).toBe("newer")
		expect(backup).toBeUndefined()
	})
})

const tab = (url: string) => ({ url, zone: "Pinned" })
const decodeNumber = (text: string) => (/^\d+$/.test(text) ? Option.some(Number(text)) : Option.none())

describe("Storage.load", () => {
	it("retires the legacy history backup after recovery and never revives a cleared or missing cache", () =>
		withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, savedHistory.name)
				const legacy = savedHistory.write([
					{ url: "https://old.example/", title: "Old", favicon: null, lastVisit: 1 },
				])
				yield* storage.write(file, "{damaged")
				yield* storage.write(file + ".bak", legacy)
				expect(yield* storage.load(file, savedHistory.readable)).toBe(legacy)
				expect(yield* storage.read(file)).toBe(legacy)
				expect(yield* storage.list(directory)).toEqual([savedHistory.name])
				yield* storage.write(file, "[]")
				yield* storage.write(file + ".bak", legacy)
				expect(yield* storage.load(file, savedHistory.readable)).toBe("[]")
				expect(yield* storage.list(directory)).toEqual([savedHistory.name])
				yield* storage.remove(file)
				yield* storage.write(file + ".bak", legacy)
				expect(yield* storage.load(file, savedHistory.readable)).toBeUndefined()
				expect(yield* storage.list(directory)).toEqual([])
			}),
		))

	it("reads a file read whole as it is, and a missing one as undefined", async () => {
		const [whole, missing, names] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				yield* storage.write(join(directory, "count.json"), "12")
				return [
					yield* storage.load(join(directory, "count.json"), wholly(decodeNumber)),
					yield* storage.load(join(directory, "none.json"), wholly(decodeNumber)),
					yield* storage.list(directory),
				] as const
			}),
		)
		expect(whole).toBe("12")
		expect(missing).toBeUndefined()
		expect(names).toEqual(["count.json"])
	})

	it("deletes the temporary files a write left when Bark stopped before it renamed them", async () => {
		const [text, names] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				yield* storage.write(join(directory, "count.json"), "12")
				yield* storage.write(join(directory, ".count.json.1a2b3c4d.tmp"), "1")
				yield* storage.write(join(directory, ".other.json.1a2b3c4d.tmp"), "2")
				return [
					yield* storage.load(join(directory, "count.json"), wholly(decodeNumber)),
					[...(yield* storage.list(directory))].sort(),
				] as const
			}),
		)
		expect(text).toBe("12")
		expect(names).toEqual([".other.json.1a2b3c4d.tmp", "count.json"])
	})

	it("uses the backup of a file that cannot be read, writes it back, and keeps the damaged one aside", async () => {
		const [text, restored, aside] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, "count.json")
				yield* storage.save(file, "12")
				yield* storage.save(file, "{damaged")
				const text = yield* storage.load(file, wholly(decodeNumber))
				const names = yield* storage.list(directory)
				const aside = names.filter((name) => name.startsWith("count.json.corrupt-"))
				return [
					text,
					yield* storage.read(file),
					yield* Effect.forEach(aside, (name) => storage.read(join(directory, name))),
				] as const
			}),
		)
		expect(text).toBe("12")
		expect(restored).toBe("12")
		expect(aside).toEqual(["{damaged"])
	})

	it("gives a file that cannot be read, and has no backup, as it is, for its owner to read as damaged", async () => {
		const [text, names] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, "count.json")
				yield* storage.write(file, "{damaged")
				return [
					yield* storage.load(file, wholly(decodeNumber)),
					yield* storage.list(directory),
				] as const
			}),
		)
		expect(text).toBe("{damaged")
		expect(names.toSorted()[0]).toBe("count.json")
		expect(names.filter((name) => name.startsWith("count.json.corrupt-"))).toHaveLength(1)
	})

	it("reads the entries it can of a file read in part, and keeps the file as it was beside it once", async () => {
		const original = JSON.stringify([
			tab("https://a.example"),
			{ kind: "Split" },
			tab("https://b.example"),
		])
		const [first, again, aside] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, savedTabs.name)
				yield* storage.write(file, original)
				const first = yield* storage.load(file, savedTabs.readable)
				const again = yield* storage.load(file, savedTabs.readable)
				const names = yield* storage.list(directory)
				return [
					first,
					again,
					yield* Effect.forEach(
						names.filter((name) => name.startsWith("sidebar.json.corrupt-")),
						(name) => storage.read(join(directory, name)),
					),
				] as const
			}),
		)
		expect(savedTabs.read(first).map((entry) => ("url" in entry ? entry.url : null))).toEqual([
			"https://a.example",
			"https://b.example",
		])
		expect(again).toBe(original)
		expect(aside).toEqual([original])
	})

	it("writes nothing inside a sealed directory, whichever way it is asked", async () => {
		const [profilesMade, written, other] = await withStorage((storage, userData) =>
			Effect.gen(function* () {
				const dir = join(userData, "profiles", "private-test")
				storage.seal(dir)
				// Every file a profile keeps, as the browser would write it were it not skipped.
				const files = [
					savedTabs.name,
					savedClosedTabs.name,
					savedHistory.name,
					savedArchive.name,
					savedBoosts.name,
					savedLiveFolders.name,
					savedPinnedExtensions.name,
					"site-permissions.json",
				].map((name) => join(dir, name))
				yield* storage.makeDirectory(dir)
				yield* storage.makeDirectory(join(dir, SNAPSHOT_DIR))
				const results = yield* Effect.forEach(files, (file) =>
					Effect.all([storage.write(file, "{}"), storage.save(file, "{}")]),
				)
				for (const file of files) storage.saveNow(file, "{}")
				yield* storage.append(join(dir, "agent-log.ndjson"), "{}")
				yield* storage.write(join(dir, SNAPSHOT_DIR, "page.jpg"), new Uint8Array([1, 2, 3]))
				// A profile beside it is written as ever.
				const work = join(userData, "profiles", "work")
				yield* storage.makeDirectory(work)
				const otherWritten = yield* storage.save(join(work, savedTabs.name), "[]")
				return [
					yield* storage.list(join(userData, "profiles")),
					results.flat(),
					[otherWritten, yield* storage.list(work)] as const,
				] as const
			}),
		)
		// Its directory was never made: the only profile directory is the one beside it.
		expect(profilesMade).toEqual(["work"])
		expect(written.every((each) => !each)).toBe(true)
		expect(other).toEqual([true, [savedTabs.name]])
	})

	it("knows a path inside a directory from one beside it", () => {
		const dir = join("/data", "profiles", "private-1")
		expect(isInside(join(dir, "sidebar.json"), dir)).toBe(true)
		expect(isInside(join(dir, "snapshots", "a.jpg"), dir)).toBe(true)
		expect(isInside(dir, dir)).toBe(true)
		expect(isInside(join("/data", "profiles", "work", "sidebar.json"), dir)).toBe(false)
		expect(isInside(`${dir}-other/sidebar.json`, dir)).toBe(false)
		expect(isInside(join("/data", "history.json"), dir)).toBe(false)
	})
})
