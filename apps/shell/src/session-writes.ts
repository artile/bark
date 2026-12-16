import { Effect, Semaphore } from "effect"
import { makeTimer } from "./timers.ts"
import type { Storage } from "./storage.ts"

/** One document per profile. Only a successful commit advances the durable copy. */
export const makeSessionWriter = Effect.fnUntraced(function* (
	storage: Pick<Storage["Service"], "save" | "saveNow">,
	file: string,
	read: () => string,
	enabled: () => boolean,
	delayMs = 1000,
) {
	const writes = yield* Semaphore.make(1)
	const timer = yield* makeTimer
	const cosmetic = yield* makeTimer
	let revision = 0
	let durable = 0
	let committed: string | undefined
	let inFlight = false
	let failures = 0
	const cancel = () => {
		timer.cancel()
		cosmetic.cancel()
	}
	// The journal can request a checkpoint while the ordinary delayed save is still running.
	// Serialize them so the checkpoint reports the result of its own write.
	const commit = (checkpoint: boolean): Effect.Effect<boolean> =>
		writes.withPermit(
			Effect.suspend(() => {
				if (!enabled()) return Effect.succeed(false)
				if (checkpoint) revision++
				if (revision === durable) return Effect.succeed(true)
				cancel()
				const text = read()
				const turn = revision
				if (!checkpoint && text === committed) {
					durable = turn
					return Effect.succeed(true)
				}
				inFlight = true
				return storage.save(file, text).pipe(
					Effect.map((ok) => {
						// A synchronous flush can retire this write while it holds the permit.
						if (!inFlight) return true
						if (ok) {
							committed = text
							durable = turn
							failures = 0
						} else failures++
						if (revision !== durable && enabled()) {
							const delay = ok ? delayMs : Math.min(30000, 1000 * 2 ** Math.min(failures, 5))
							timer.startIfIdle(delay, save)
						}
						return ok
					}),
					Effect.ensuring(
						Effect.sync(() => {
							inFlight = false
						}),
					),
				)
			}),
		)
	const save: Effect.Effect<void> = Effect.asVoid(commit(false))
	return {
		pending: () => revision !== durable,
		restored: (text: string) => {
			committed = text
		},
		changed: (cosmeticOnly = false) => {
			revision++
			if (cosmeticOnly) cosmetic.startIfIdle(10000, save)
			else timer.startIfIdle(delayMs, save)
		},
		save,
		checkpoint: commit(true),
		flush: (force = false) => {
			cancel()
			if (!enabled()) return false
			const text = read()
			// An in-flight write could still replace a change that was just undone.
			if (!force && !inFlight && text === committed) {
				durable = revision
				return true
			}
			if (storage.saveNow(file, text)) {
				inFlight = false
				committed = text
				durable = ++revision
				failures = 0
				return true
			}
			if (force) {
				// History deletion supersedes the older save even on failure. Retry the current cache.
				inFlight = false
				committed = undefined
				revision++
				timer.startIfIdle(delayMs, save)
			}
			return false
		},
	}
})
