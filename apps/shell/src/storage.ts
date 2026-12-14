/**
 * The files the shell keeps in the profile, read and written through Effect's `FileSystem`. What each
 * file holds is its owner's to decode (`saved.ts`, `profiles.ts`, `permissions.ts`): a missing file is the
 * ordinary case on a first launch, so reading gives `undefined` instead of failing, and a failed write
 * is logged and reported to its caller so session writers can retry.
 *
 * A write never leaves a file half written: it goes to a hidden file beside it, is flushed to disk, and
 * is renamed over the file in one step, so a crash or a full disk leaves the old file or the new one.
 * Two steps use `node:fs`'s synchronous calls instead, on purpose: the rename (with its `.bak`), so
 * nothing lands between checking for a newer write and renaming over it, and the whole of `saveNow`, the
 * last save as a window or the browser goes, which must be on disk before it returns.
 * A profile file's write (`save`) keeps the version it replaces as `<name>.bak`, and reading one back
 * (`load`) falls back to it when the file cannot be read (`recovery.ts`). The history cache must not
 * retain deleted visits in backups or copies of damaged files.
 *
 * A directory can be sealed: the Private profile's (`private.ts`), which keeps everything in memory. Nothing
 * is written, appended or made inside it, whoever asks, so a write the browser forgot to skip lands nowhere.
 */
import { Context, Data, Effect, FileSystem, Layer, Match, Semaphore } from "effect"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { randomUUID } from "node:crypto"
import {
	closeSync,
	copyFileSync,
	fsyncSync,
	linkSync,
	openSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { basename, dirname, isAbsolute, join, relative } from "node:path"
import { savedHistory } from "./saved.ts"
import { backupOf, isSetAside, type Readable, setAsideOf } from "./recovery.ts"

/** Whether `path` is `directory` or inside it. */
export const isInside = (path: string, directory: string) => {
	const inner = relative(directory, path)
	return inner === "" || (!inner.startsWith("..") && !isAbsolute(inner))
}

/** A name beside `file` to write to before it is renamed over it: hidden, and never the same twice. */
const tempOf = (file: string) => join(dirname(file), `.${basename(file)}.${randomUUID().slice(0, 8)}.tmp`)

/** Whether `name`, in the same directory, is one of `tempOf(file)`'s names. */
const isTempOf = (file: string, name: string) =>
	name.startsWith(`.${basename(file)}.`) && name.endsWith(".tmp")

/** Writes `data` to `path` and has it on disk before returning. */
const writeDurablySync = (path: string, data: string | Uint8Array) => {
	const handle = openSync(path, "w")
	try {
		writeFileSync(handle, data)
		fsyncSync(handle)
	} finally {
		closeSync(handle)
	}
}

/**
 * Keeps what `file` holds now as its `.bak`: as a second name for the same file, which the rename that
 * replaces `file` leaves alone, or as a copy where a disk cannot give a file two names. A file that is
 * not there yet has nothing to keep.
 */
const keepBackupSync = (file: string) => {
	const backup = backupOf(file)
	rmSync(backup, { force: true })
	try {
		linkSync(file, backup)
	} catch (error) {
		// BOUNDARY: what Node threw; a missing file is the first write's ordinary case.
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return
		copyFileSync(file, backup)
	}
}

/** The rename that puts a written file in place failed. */
class NotRenamed extends Data.TaggedError("NotRenamed")<{ readonly cause: unknown }> {}

export class Storage extends Context.Service<Storage>()("bark/Storage", {
	make: Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const runSync = Effect.runSyncWith(yield* Effect.context<never>())
		/** Writes go one at a time, in the order they were asked for. */
		const writes = yield* Semaphore.make(1)
		// A host may release its temporary profile immediately after this layer closes.
		yield* Effect.addFinalizer(() => writes.withPermit(Effect.void))
		/**
		 * Number writes at request time. A synchronous save supersedes older writes to the same file.
		 * For history even a failed clear must block older writes while the session writer retries.
		 */
		let asked = 0
		const latest = new Map<string, number>()
		/** The directories nothing is written inside (`seal`). */
		const sealed = new Set<string>()
		const isSealed = (path: string) => [...sealed].some((directory) => isInside(path, directory))
		/** Refuses a write inside a sealed directory, logged by the file's name alone. */
		const refuse = (path: string) =>
			Effect.logWarning(`${basename(path)} is not written: it is the Private profile's`)

		/**
		 * Renames the written `temp` over `file`, keeping the old one as its `.bak` when `backup`; unless a
		 * newer write to it landed meanwhile, when `temp` is let go. Synchronous, so nothing lands between
		 * the check and the rename.
		 */
		const commit = (file: string, temp: string, turn: number, backup: boolean) => {
			if ((latest.get(file) ?? 0) > turn) return rmSync(temp, { force: true })
			if (basename(file) === savedHistory.name) rmSync(backupOf(file), { force: true })
			else if (backup) keepBackupSync(file)
			renameSync(temp, file)
			latest.set(file, turn)
		}

		/** Numbered when it is called rather than when it runs, which a forked write may do after the quit's. */
		const put = (file: string, data: string | Uint8Array, backup: boolean): Effect.Effect<boolean> => {
			const turn = ++asked
			return Effect.suspend(() => {
				if (isSealed(file)) return refuse(file).pipe(Effect.as(false))
				const temp = tempOf(file)
				const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data
				return Effect.scoped(
					Effect.gen(function* () {
						const handle = yield* fs.open(temp, { flag: "w" })
						yield* handle.writeAll(bytes)
						yield* handle.sync
					}),
				).pipe(
					Effect.andThen(
						Effect.try({
							try: () => commit(file, temp, turn, backup),
							catch: (cause) => new NotRenamed({ cause }),
						}),
					),
					Effect.tapError(() => Effect.ignore(fs.remove(temp, { force: true }))),
					// Skip a superseded write before it puts deleted data in a temporary file.
					Effect.when(Effect.sync(() => (latest.get(file) ?? 0) <= turn)),
					writes.withPermit,
					Effect.as(true),
					Effect.catch((error) =>
						Effect.logWarning(`Could not write ${file}`, error).pipe(Effect.as(false)),
					),
				)
			})
		}

		/** Writes the file, and says whether it was written. */
		const write = (file: string, data: string | Uint8Array): Effect.Effect<boolean> =>
			put(file, data, false)

		/** Saves a profile file with a backup, except for history. */
		const save = (file: string, text: string): Effect.Effect<boolean> => put(file, text, true)

		/**
		 * Writes a profile file as `save` does, but at once: the last write as the window or the browser
		 * goes, which cannot wait for its turn.
		 */
		const saveNow = (file: string, text: string): boolean => {
			if (isSealed(file)) {
				runSync(refuse(file))
				return false
			}
			const turn = ++asked
			if (basename(file) === savedHistory.name) latest.set(file, turn)
			const temp = tempOf(file)
			try {
				writeDurablySync(temp, text)
				commit(file, temp, turn, true)
				return true
			} catch (error) {
				rmSync(temp, { force: true })
				runSync(Effect.logWarning(`Could not write ${file}`, error))
				return false
			}
		}

		/** BOUNDARY: the file is whatever is on disk; a missing or unreadable one reads as `undefined`. */
		const read = (file: string): Effect.Effect<string | undefined> =>
			fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined))

		/**
		 * Keeps a copy of the file, which holds `text`, beside it (`recovery.ts`), unless one with the same
		 * text is there already: a file read in part on every launch is kept once. Gives the copy's name.
		 */
		const setAside = (file: string, text: string) =>
			Effect.gen(function* () {
				const name = basename(file)
				for (const each of yield* list(dirname(file))) {
					if (isSetAside(name, each) && (yield* read(join(dirname(file), each))) === text)
						return each
				}
				const copy = setAsideOf(file, Date.now())
				yield* write(copy, text)
				return basename(copy)
			})

		/**
		 * Deletes what writes to `file` left beside it when Bark stopped before renaming them into place. It
		 * takes the writes' turn, so no write is between its temporary file and its rename meanwhile.
		 */
		const sweep = (file: string) =>
			Effect.gen(function* () {
				for (const each of yield* list(dirname(file))) {
					if (isTempOf(file, each)) yield* remove(join(dirname(file), each))
				}
			}).pipe(writes.withPermit)

		/**
		 * BOUNDARY: a profile file's text, judged by `readable` before its owner decodes it. A file read whole
		 * is its text, and a missing one `undefined`. One read in part is its text too, for the entries that
		 * can be read, with a copy kept beside it. One that cannot be read is kept beside it, and its `.bak`
		 * is used (and written back) when that can be read; when not, it is its text as it is, which its owner
		 * reads as it reads a damaged file. Each is logged, by the file's name alone.
		 */
		const load = (
			file: string,
			readable: (text: string) => Readable,
		): Effect.Effect<string | undefined> =>
			Effect.gen(function* () {
				const name = basename(file)
				yield* sweep(file)
				if (name === savedHistory.name) {
					// Older versions backed up history. Only a damaged cache can use that copy once.
					const text = yield* read(file)
					if (text !== undefined && readable(text) === "Unreadable") {
						const backup = yield* read(backupOf(file))
						if (backup !== undefined && readable(backup) !== "Unreadable") {
							if (!(yield* write(file, backup))) yield* remove(backupOf(file))
							return backup
						}
					}
					yield* remove(backupOf(file))
					return text
				}
				const found = yield* fs.readFileString(file).pipe(
					Effect.map((text): string | undefined => text),
					Effect.catchIf(
						(error) => error.reason._tag === "NotFound",
						() => Effect.undefined,
					),
					Effect.catch((error) =>
						// One that is there but cannot be read is moved aside, so no write goes over it.
						Effect.logWarning(`${name} could not be read; it is moved aside`, error).pipe(
							Effect.andThen(fs.rename(file, setAsideOf(file, Date.now()))),
							Effect.ignore,
							Effect.as(""),
						),
					),
				)
				if (found === undefined) return undefined
				const fromBackup = Effect.gen(function* () {
					const backup = yield* read(backupOf(file))
					if (backup === undefined || readable(backup) === "Unreadable") {
						yield* Effect.logWarning(`${name} could not be read, nor its backup; it starts over`)
						return found
					}
					yield* put(file, backup, false)
					yield* Effect.logWarning(`${name} could not be read; its backup is used instead`)
					return backup
				})
				return yield* Match.value(readable(found)).pipe(
					Match.when("Whole", () => Effect.succeed(found)),
					Match.when("Partial", () =>
						setAside(file, found).pipe(
							Effect.tap((copy) =>
								Effect.logWarning(
									`Some of ${name} could not be read and is left out; it is kept as ${copy}`,
								),
							),
							Effect.as(found),
						),
					),
					Match.when("Unreadable", () =>
						found === ""
							? fromBackup
							: setAside(file, found).pipe(
									Effect.tap((copy) => Effect.logWarning(`${name} is kept as ${copy}`)),
									Effect.andThen(fromBackup),
								),
					),
					Match.exhaustive,
				)
			})

		/** Adds a line to the end of the file, which is made when it is not there. */
		const append = (file: string, line: string): Effect.Effect<void> =>
			Effect.suspend(() =>
				isSealed(file)
					? refuse(file)
					: fs.writeFileString(file, `${line}\n`, { flag: "a" }).pipe(
							writes.withPermit,
							Effect.catch((error) => Effect.logWarning(`Could not write ${file}`, error)),
						),
			)

		/** Makes the directory, and those above it, when they are not there yet. */
		const makeDirectory = (directory: string): Effect.Effect<void> =>
			Effect.suspend(() =>
				isSealed(directory)
					? refuse(directory)
					: fs
							.makeDirectory(directory, { recursive: true })
							.pipe(
								Effect.catch((error) =>
									Effect.logWarning(`Could not make ${directory}`, error),
								),
							),
			)

		/**
		 * Seals the directory: from now on nothing is written, appended or made inside it, for as long as the
		 * browser runs. The Private profile's directory is sealed before it starts, and never exists.
		 */
		const seal = (directory: string): void => void sealed.add(directory)

		/** Deletes the directory and everything in it; one that is not there is already deleted. */
		const removeDirectory = (directory: string): Effect.Effect<void> =>
			fs
				.remove(directory, { recursive: true, force: true })
				.pipe(Effect.catch((error) => Effect.logWarning(`Could not delete ${directory}`, error)))

		/** BOUNDARY: the file's bytes, or `undefined` for a missing or unreadable one. */
		const readBytes = (file: string): Effect.Effect<Uint8Array | undefined> =>
			fs.readFile(file).pipe(Effect.orElseSucceed(() => undefined))

		/** The names of the files in the directory; one that is not there has none. */
		const list = (directory: string): Effect.Effect<ReadonlyArray<string>> =>
			fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

		/** Deletes the file; one that is not there is already deleted. */
		const remove = (file: string): Effect.Effect<void> =>
			fs
				.remove(file, { force: true })
				.pipe(Effect.catch((error) => Effect.logWarning(`Could not delete ${file}`, error)))

		return {
			read,
			load,
			readBytes,
			list,
			write,
			save,
			saveNow,
			append,
			makeDirectory,
			seal,
			remove,
			removeDirectory,
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(NodeServices.layer))
}
