import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { MAX_HISTORY, VISITS_PER_PAGE, type VisitFilter } from "@bark/protocol"
import { describe, expect, it, onTestFinished } from "vitest"
import { chromiumVisits } from "./chromium-visits.ts"
import { openVisitStore } from "./visit-store.ts"

const filter: VisitFilter = { text: "", from: null, until: null, includeHidden: false, offset: 0 }

const snapshot = () => {
	const dir = mkdtempSync(join(tmpdir(), "bark-chromium-visits-"))
	const db = new DatabaseSync(join(dir, "History"))
	const store = openVisitStore(dir, [])
	onTestFinished(() => {
		db.close()
		store.close()
		rmSync(dir, { recursive: true, force: true })
	})
	db.exec(`
		CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, last_visit_time INTEGER, hidden INTEGER);
		CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER);
		CREATE INDEX visits_url ON visits(url);
	`)
	const read = () => chromiumVisits(db, "Chrome", "Default")
	return { db, store, read }
}

describe("chromiumVisits", () => {
	it("reconciles last-seen summaries with precise visits in both import orders", () => {
		const { db, store, read } = snapshot()
		db.exec("INSERT INTO urls VALUES (1,'https://summary.test/','Test',13348540800000000,0)")
		expect(store.importVisits(read())).toBe(1)
		db.exec("INSERT INTO visits VALUES (1,1,13348540800000000), (2,1,13348540800000000)")
		store.importVisits(read())
		expect(store.page(filter).total).toBe(2)
		db.exec("DELETE FROM visits")
		expect(store.importVisits(read())).toBe(0)
		expect(store.page(filter).total).toBe(2)
	})

	it("retains all 2,005 visits across pages while bounding the palette to the most recent URLs", () => {
		const { db, store, read } = snapshot()
		db.exec(`
			WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<2005)
			INSERT INTO urls SELECT i, 'https://example.test/' || i, 'Page ' || i, 13348540800000000+i*1000, 0 FROM ids;
			INSERT INTO visits SELECT id, id, last_visit_time FROM urls;
		`)
		expect(store.importVisits(read())).toBe(2005)
		expect(store.importVisits(read())).toBe(0)
		const urls: string[] = []
		for (let offset = 0; offset < 2005; offset += VISITS_PER_PAGE) {
			const page = store.page({ ...filter, offset })
			expect(page.total).toBe(2005)
			expect(page.offset).toBe(offset)
			urls.push(...page.rows.map((row) => row.url))
		}
		expect(urls).toEqual(Array.from({ length: 2005 }, (_, i) => "https://example.test/" + (2005 - i)))
		expect(store.recent([]).map((row) => row.url)).toEqual(urls.slice(0, MAX_HISTORY))
	})

	it("preserves exact microseconds and distinct visit IDs at one URL, even at the same instant", () => {
		const { db, store, read } = snapshot()
		// 2024-01-01 UTC plus one microsecond, beyond the exact integer range of a JS number.
		db.exec(`
			INSERT INTO urls VALUES (1, 'https://example.test/', 'Page', 13348540800000002, 0);
			INSERT INTO visits VALUES (5, 1, 13348540800000002), (6, 1, 13348540800000001), (7, 1, 13348540800000001);
		`)
		const visits = [...read()]
		expect(visits.map((v) => v.us).sort((a, b) => a - b)).toEqual([
			1_704_067_200_000_001, 1_704_067_200_000_001, 1_704_067_200_000_002,
		])
		expect(new Set(visits.map((v) => v.key)).size).toBe(3)
		expect(store.importVisits(visits)).toBe(3)
		db.exec("UPDATE urls SET title='Renamed'")
		expect(store.importVisits(read())).toBe(0)
		const rows = store.page(filter).rows
		expect(new Set(rows.map((row) => row.id)).size).toBe(3)
		store.remove(rows[1]!.id)
		expect(store.page(filter).rows).toEqual([rows[0], rows[2]])
		expect(store.recent([])).toMatchObject([{ visits: 2, lastVisit: 1_704_067_200_000 }])
	})

	it("distinguishes browser, profile, and recycled visit IDs when the timestamp or address changes", () => {
		const { db, store, read } = snapshot()
		db.exec(`
			INSERT INTO urls VALUES (1, 'https://one.test/', 'First', 13348540800000000, 0);
			INSERT INTO visits VALUES (1, 1, 13348540800000000);
		`)
		expect(store.importVisits(read())).toBe(1)
		expect(store.importVisits(chromiumVisits(db, "Chrome", "Profile 1"))).toBe(1)
		expect(store.importVisits(chromiumVisits(db, "Brave", "Default"))).toBe(1)
		db.exec("UPDATE visits SET visit_time=visit_time+1")
		expect(store.importVisits(read())).toBe(1)
		db.exec("UPDATE urls SET url='https://two.test/'")
		expect(store.importVisits(read())).toBe(1)
		expect(store.page(filter).total).toBe(5)
	})

	it("uses one last-known time only for URLs without a valid visit and skips undated and orphan rows", () => {
		const { db, read } = snapshot()
		db.exec(`
			INSERT INTO urls VALUES
				(1, 'https://one.test/', 'First', 13348540800000050, 0),
				(2, 'https://two.test/', NULL, 13348540800000051, 0),
				(3, 'https://three.test/', 'No date', 0, 0);
			INSERT INTO visits VALUES (1, 1, 13348540800000001), (2, 2, 0), (3, 99, 13348540800000002);
		`)
		const rows = [...read()].sort((a, b) => a.us - b.us)
		expect(rows).toMatchObject([
			{ url: "https://one.test/", us: 1_704_067_200_000_001, title: "First" },
			{ url: "https://two.test/", us: 1_704_067_200_000_051, title: "" },
		])
		db.exec("DROP TABLE visits")
		expect([...read()].map((v) => v.us).sort((a, b) => a - b)).toEqual([
			1_704_067_200_000_050, 1_704_067_200_000_051,
		])
	})

	it("excludes hidden and internal rows from ordinary searches, and file URLs from the palette", () => {
		const { db, store, read } = snapshot()
		db.exec(`
			INSERT INTO urls VALUES
				(1, 'https://public.test/', 'Public', 13348540800001000, 0),
				(2, 'https://private.test/', 'Confidential', 13348540800002000, 1),
				(3, 'chrome://settings/', 'Settings', 13348540800003000, 0),
				(4, 'file:///tmp/report', 'Report', 13348540800004000, 0),
				(5, 'data:text/plain,secret', 'Data', 13348540800005000, 0);
			INSERT INTO visits SELECT id, id, last_visit_time FROM urls;
		`)
		store.importVisits(read())
		expect(store.page(filter).rows.map((row) => row.title)).toEqual(["Report", "Public"])
		expect(store.page({ ...filter, text: "Confidential" }).total).toBe(0)
		expect(store.page({ ...filter, includeHidden: true }).rows).toMatchObject([
			{ title: "Data", hidden: true },
			{ title: "Report", hidden: false },
			{ title: "Settings", hidden: true },
			{ title: "Confidential", hidden: true },
			{ title: "Public", hidden: false },
		])
		expect(store.recent([])).toMatchObject([{ url: "https://public.test/", visits: 1 }])
	})
})
