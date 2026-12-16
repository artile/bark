import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, FileSystem } from "effect"
import { TestClock } from "effect/testing"
import { closeSync, openSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import type { Profile } from "./browser-model.ts"
import { savedHistory } from "./saved.ts"
import { makeSnapshots } from "./snapshots.ts"
import { Storage } from "./storage.ts"
import { makeTabPersistence } from "./tab-persistence.ts"

it("flushes only the named profile's history immediately and atomically, before pending timers", () =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bark-history-" })
		const file = join(dir, savedHistory.name)
		const visit = { url: "https://example.org/", title: "Test", favicon: null, lastVisit: 1 }
		const cache: Pick<Profile, "dir" | "private" | "history"> = { dir, private: false, history: [visit] }
		// SAFETY: registration and history writes only read the profile directory, privacy flag and history.
		const owner = cache as Profile
		const other = { ...owner, private: true }
		const profiles = [owner, other]
		const persistence = yield* makeTabPersistence({
			profiles,
			tabs: new Map(),
			tearingDown: () => false,
			groupOf: () => undefined,
			groups: () => [],
			setGroups: () => {},
			addTab: () => {
				throw Error("Unexpected tab restore")
			},
			snapshots: makeSnapshots(),
		})
		yield* persistence.register(owner)
		yield* persistence.register(other)
		expect(persistence.flushHistory(other)).toBe(false)
		expect(persistence.flushHistory(owner)).toBe(true)
		const previous = openSync(file, "r")
		try {
			persistence.historyChanged(owner)
			owner.history = []
			expect(persistence.flushHistory(owner)).toBe(true)
			expect(readFileSync(file, "utf8")).toBe("[]")
			// A reader holding the previous file still sees the entire pre-rename document.
			expect(savedHistory.read(readFileSync(previous, "utf8"))).toEqual([visit])
		} finally {
			closeSync(previous)
		}
		yield* TestClock.adjust(3000)
		profiles.shift()
		owner.history = [visit]
		expect(persistence.flushHistory(owner)).toBe(false)
		expect(readFileSync(file, "utf8")).toBe("[]")
		expect(readdirSync(dir)).toEqual([savedHistory.name])
	}).pipe(
		Effect.scoped,
		Effect.provide([Storage.layer, NodeServices.layer, TestClock.layer()]),
		Effect.runPromise,
	))
