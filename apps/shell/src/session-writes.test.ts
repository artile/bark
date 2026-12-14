import { Effect, Deferred, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { describe, it, expect } from "vitest"
import { makeSessionWriter } from "./session-writes.ts"
import { Storage } from "./storage.ts"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { mkdirSync, mkdtempSync, rmSync, rmdirSync, readFileSync, writeFileSync } from "node:fs"

describe("Session writes", () => {
	it("retries a failed sidebar commit at shutdown even when the pinned tab has not changed", async () => {
		const root = mkdtempSync(join(tmpdir(), "bark-retry-"))
		const file = join(root, "sidebar.json")
		const next = '[{"url":"https://example.org/","zone":"Pinned"}]'
		try {
			writeFileSync(file, "[]")
			mkdirSync(file + ".bak")
			await Effect.runPromise(
				Effect.gen(function* () {
					const writer = yield* makeSessionWriter(
						yield* Storage,
						file,
						() => next,
						() => true,
					)
					writer.restored("[]")
					writer.changed()
					yield* writer.save
					expect(readFileSync(file, "utf8")).toBe("[]")
					rmdirSync(file + ".bak")
					writer.flush()
					expect(readFileSync(file, "utf8")).toBe(next)
				}).pipe(Effect.scoped, Effect.provide(Storage.layer)),
			)
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	})
	it("prioritizes structural changes, backs off after a failure and writes the newest revision", () =>
		Effect.gen(function* () {
			let text = "title"
			const attempted: string[] = []
			const writer = yield* makeSessionWriter(
				{ save: (_, value) => Effect.sync(() => attempted.push(value) > 1), saveNow: () => false },
				"sidebar.json",
				() => text,
				() => true,
			)
			writer.changed(true)
			yield* TestClock.adjust(2000)
			expect(attempted).toEqual([])
			text = "pin"
			writer.changed()
			yield* TestClock.adjust(1000)
			expect(attempted).toEqual(["pin"])
			text = "renamed"
			writer.changed(true)
			yield* TestClock.adjust(1999)
			expect(attempted).toEqual(["pin"])
			yield* TestClock.adjust(1)
			yield* TestClock.adjust(30000)
			expect(attempted).toEqual(["pin", "renamed"])
		}).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise))
	it("waits for the pending save and reports a failed sync checkpoint before retrying", () =>
		Effect.gen(function* () {
			const gate = yield* Deferred.make<boolean>()
			const started = yield* Deferred.make<void>()
			let text = "pin"
			const attempted: string[] = []
			const writer = yield* makeSessionWriter(
				{
					save: (_, value) => {
						attempted.push(value)
						if (attempted.length === 1)
							return Deferred.succeed(started, undefined).pipe(
								Effect.andThen(Deferred.await(gate)),
							)
						return Effect.succeed(attempted.length > 2)
					},
					saveNow: () => false,
				},
				"sidebar.json",
				() => text,
				() => true,
			)
			writer.changed()
			const saving = yield* Effect.forkChild(writer.save)
			yield* Deferred.await(started)
			text = "pin with sync id"
			const checkpoint = yield* Effect.forkChild(writer.checkpoint)
			yield* Effect.yieldNow
			expect(attempted).toEqual(["pin"])
			yield* Deferred.succeed(gate, true)
			yield* Fiber.join(saving)
			expect(yield* Fiber.join(checkpoint)).toBe(false)
			expect(writer.pending()).toBe(true)
			yield* TestClock.adjust(2000)
			expect(attempted).toEqual(["pin", text, text])
			expect(writer.pending()).toBe(false)
		}).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise))
	it("retries a failed forced clear even if the old save completes and the cache looks unchanged", () =>
		Effect.gen(function* () {
			const gate = yield* Deferred.make<boolean>()
			const started = yield* Deferred.make<void>()
			let text = "visit"
			const attempted: string[] = []
			const writer = yield* makeSessionWriter(
				{
					save: (_, value) => {
						attempted.push(value)
						return Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(gate)))
					},
					saveNow: () => false,
				},
				"history.json",
				() => text,
				() => true,
			)
			writer.restored("[]")
			writer.changed()
			const saving = yield* Effect.forkChild(writer.save)
			yield* Deferred.await(started)
			text = "[]"
			expect(writer.flush(true)).toBe(false)
			yield* Deferred.succeed(gate, true)
			yield* Fiber.join(saving)
			expect(writer.pending()).toBe(true)
			yield* TestClock.adjust(1000)
			expect(attempted).toEqual(["visit", "[]"])
			expect(writer.pending()).toBe(false)
		}).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise))
	it("flushes an undo even while a superseded write is still pending", () =>
		Effect.gen(function* () {
			const gate = yield* Deferred.make<boolean>()
			const started = yield* Deferred.make<void>()
			let text = "added"
			const sync: string[] = []
			const writer = yield* makeSessionWriter(
				{
					save: () =>
						Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(gate))),
					saveNow: (_, value) => {
						sync.push(value)
						return true
					},
				},
				"sidebar.json",
				() => text,
				() => true,
			)
			writer.restored("initial")
			writer.changed()
			const saving = yield* Effect.forkChild(writer.save)
			yield* Deferred.await(started)
			text = "initial"
			writer.changed()
			writer.flush()
			yield* Deferred.succeed(gate, true)
			yield* Fiber.join(saving)
			writer.flush()
			expect(sync).toEqual(["initial"])
		}).pipe(Effect.scoped, Effect.runPromise))
})
