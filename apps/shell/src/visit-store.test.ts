import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type History, VISITS_PER_PAGE, type VisitFilter } from "@bark/protocol"
import { describe, expect, it, onTestFinished } from "vitest"
import { privateProfileId } from "./private.ts"
import { profileDir } from "./profiles.ts"
import { type IncomingVisit, JOURNAL, openVisitStore } from "./visit-store.ts"

const filter: VisitFilter = { text: "", from: null, until: null, includeHidden: false, offset: 0 }
const url = "https://example.test/"
const legacy = { url, title: "Old", favicon: url + "icon.png", lastVisit: 100, visits: 9 }
const imported = (key: string, us: number): IncomingVisit => ({
	key,
	us,
	url,
	title: "Imported",
	source: "Chrome",
	hidden: false,
})

const profile = (cache: History = []) => {
	const dir = mkdtempSync(join(tmpdir(), "bark-visits-"))
	let store = openVisitStore(dir, cache)
	onTestFinished(() => {
		store.close()
		rmSync(dir, { recursive: true, force: true })
	})
	return {
		dir,
		store,
		reopen: () => {
			store.close()
			store = openVisitStore(dir, cache)
			return store
		},
	}
}

describe("openVisitStore", () => {
	it("updates the exact tab even when two pages load the same URL", () => {
		const { store } = profile()
		const first = store.record(url, "First", 1)!
		store.record(url, "Second", 2)
		store.describe(url, "Late title", first)
		expect(store.page(filter).rows.map((r) => r.title)).toEqual(["Second", "Late title"])
		store.remove(first)
		store.describe(url, "Forgotten", first)
		expect(store.page(filter).rows.map((r) => r.title)).toEqual(["Second"])
	})

	it("migrates one last visit per legacy URL and reconciles only the matching URL and millisecond", () => {
		const other = { url: url + "other", title: "Other", lastVisit: 100, favicon: null }
		const cache = [legacy, other, { ...legacy, url: "about:blank" }]
		const { store, reopen } = profile(cache)
		expect(store.page(filter).total).toBe(2)
		expect(store.recent(cache)).toContainEqual(legacy)
		store.importVisits([imported("before", 99_999)])
		expect(store.page(filter).total).toBe(3)
		store.importVisits([imported("match", 100_999)])
		expect(store.page(filter).rows).toMatchObject([
			{ url, source: "Chrome", at: 100 },
			{ url: other.url, source: "Legacy", at: 100 },
			{ url, source: "Chrome", at: 99 },
		])
		expect(store.recent(cache)).toContainEqual({ ...legacy, title: "Imported", visits: 2 })
		expect(store.recent(cache)).toContainEqual({ ...other, visits: 1 })
		const before = store.page(filter)
		expect(reopen().page(filter)).toEqual(before)
	})

	it("rewrites one Bark visit in place and updates the search text when the page gets a title", () => {
		const { store } = profile()
		const first = store.record(url, "Keep", 10)
		const second = store.record(url, "Pending", 20)
		const next = url + "next"
		expect(store.record(next, "Loading", 30, second)).toBe(second)
		store.describe(next, "Ready", second!)
		store.describe(next, "", second!)
		expect(store.page(filter).rows).toMatchObject([
			{ id: second, at: 20, url: next, title: "Ready" },
			{ id: first, at: 10, url, title: "Keep" },
		])
		expect(store.page({ ...filter, text: "ready" }).total).toBe(1)
		expect(store.page({ ...filter, text: "pending" }).total).toBe(0)
		expect(store.page({ ...filter, text: "loading" }).total).toBe(0)
	})

	it("never overwrites an imported row or reuses a forgotten visit's ID", () => {
		const { store } = profile()
		store.importVisits([imported("a", 30_000)])
		const foreign = store.page(filter).rows[0]!
		const local = store.record(url, "Bark", 10, foreign.id)!
		store.describe(url, "Local", local)
		expect(store.page(filter).rows).toEqual([
			foreign,
			{ ...foreign, id: local, at: 10, title: "Local", source: "Bark" },
		])
		store.remove(local)
		const fresh = store.record(url, "New", 40, local)
		store.remove(local)
		expect(store.page(filter).rows).toMatchObject([{ id: fresh, title: "New" }, foreign])
	})

	it("pages ties by descending ID and moves back a page after the last row is removed", () => {
		const { store } = profile()
		const batch = Array.from({ length: VISITS_PER_PAGE + 1 }, (_, i) => imported(String(i), 123_456))
		store.importVisits(batch)
		const first = store.page(filter)
		const last = store.page({ ...filter, offset: VISITS_PER_PAGE })
		expect(first.rows).toHaveLength(VISITS_PER_PAGE)
		expect(last.rows).toHaveLength(1)
		const ids = [...first.rows, ...last.rows].map((row) => row.id)
		expect(new Set(ids).size).toBe(batch.length)
		expect(ids).toEqual(ids.toSorted((a, b) => b - a))
		store.remove(last.rows[0]!.id)
		expect(store.page({ ...filter, offset: VISITS_PER_PAGE })).toEqual({
			...first,
			total: VISITS_PER_PAGE,
		})
		expect(store.recent([])[0]?.visits).toBe(VISITS_PER_PAGE)
	})

	it("normalizes Unicode and matches literal text in titles, decoded URLs and malformed escapes", () => {
		const { store } = profile()
		store.record(url + encodeURIComponent("Київ"), "Cafe\u0301", 1)
		store.record(url + "%ZZ", "100%_complete", 2)
		const find = (text: string) => store.page({ ...filter, text }).rows.map((row) => row.at)
		expect(find(" CAFÉ ")).toEqual([1])
		expect(find("КИЇВ")).toEqual([1])
		expect(find("%zz")).toEqual([2])
		expect(find("%_")).toEqual([2])
	})

	it("uses an inclusive start and exclusive end, then clears from the cutoff including hidden rows", () => {
		const { store, reopen } = profile([legacy])
		const start = Date.UTC(2025, 0, 1)
		const until = start + 86_400_000
		store.importVisits([
			imported("before", start * 1000 - 1),
			imported("start", start * 1000),
			imported("last", until * 1000 - 1),
			imported("end", until * 1000),
			{ ...imported("hidden", until * 1000), hidden: true },
		])
		const range = store.page({ ...filter, from: start, until, text: "imported" })
		expect(range.rows.map((row) => row.at)).toEqual([until - 1, start])
		store.clear(start)
		expect(store.page({ ...filter, includeHidden: true }).rows.map((row) => row.at)).toEqual([
			start - 1,
			100,
		])
		store.clear(-Infinity)
		expect(reopen().page({ ...filter, includeHidden: true })).toEqual({ rows: [], total: 0, offset: 0 })
	})

	it("rolls back both inserts and legacy reconciliation if the input stream fails, then allows a retry", () => {
		const { store, reopen } = profile([legacy])
		const visit = imported("retry", 100_001)
		function* interrupted() {
			yield visit
			throw new Error("snapshot interrupted")
		}
		expect(() => store.importVisits(interrupted())).toThrow("snapshot interrupted")
		expect(store.recent([legacy])).toEqual([legacy])
		expect(store.importVisits([visit])).toBe(1)
		const restarted = reopen()
		expect(restarted.importVisits([visit])).toBe(0)
		expect(restarted.page(filter).rows).toMatchObject([{ source: "Chrome", title: "Imported" }])
	})

	it("isolates profiles even for the same source key and never creates a missing Private directory", () => {
		const { dir, store } = profile()
		const work = profile().store
		const visit = imported("shared", 10_000)
		store.importVisits([visit])
		work.importVisits([{ ...visit, title: "Confidential" }])
		expect(store.page({ ...filter, text: "Confidential", includeHidden: true }).total).toBe(0)
		store.clear(-Infinity)
		expect(work.recent([])).toMatchObject([{ title: "Confidential" }])
		const privateDir = profileDir(dir, privateProfileId("test"))
		expect(() => openVisitStore(privateDir, [legacy])).toThrow()
		expect(existsSync(privateDir)).toBe(false)
		expect(store.page(filter).total).toBe(0)
	})

	it("keeps a hidden visit out of the public title, count and search even at a shared URL", () => {
		const { store } = profile()
		store.record(url, "Public", 1)
		store.importVisits([{ ...imported("hidden", 2_000), title: "Confidential", hidden: true }])
		expect(store.recent([])).toEqual([{ url, title: "Public", visits: 1, lastVisit: 1, favicon: null }])
		const query = { ...filter, text: "Confidential" }
		expect(store.page(query).total).toBe(0)
		expect(store.page({ ...query, includeHidden: true }).rows).toMatchObject([{ url, hidden: true }])
	})

	it("removes the forgotten visit's text from the SQLite file and keeps other visits after restart", () => {
		const { dir, store, reopen } = profile()
		const marker = "sensitive-search-term"
		const file = join(dir, JOURNAL)
		const kept = store.record(url, "Keep", 1)
		const removed = store.record(url + marker, marker, 2)!
		expect(readFileSync(file).includes(marker)).toBe(true)
		store.remove(removed)
		expect(reopen().page(filter).rows).toMatchObject([{ id: kept, title: "Keep" }])
		expect(readFileSync(file).includes(marker)).toBe(false)
	})

	it.skipIf(process.platform === "win32")("restricts the journal file to its owner", () => {
		const { dir } = profile()
		expect(statSync(join(dir, JOURNAL)).mode & 0o777).toBe(0o600)
	})

	it("ignores non-web navigations even when they request a replacement", () => {
		const { store } = profile()
		const id = store.record(url, "Public", 1)
		for (const address of [
			"about:blank",
			"data:text/plain,test",
			"file:///tmp/test",
			"chrome://history",
		]) {
			expect(store.record(address, "Excluded", 2, id)).toBeUndefined()
		}
		expect(store.page({ ...filter, includeHidden: true }).rows).toMatchObject([
			{ id, title: "Public", url },
		])
	})
})
