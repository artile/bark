import { createHash } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { Schema } from "effect"
import type { IncomingVisit } from "./visit-store.ts"

const decode = Schema.decodeUnknownSync(
	Schema.Struct({
		key: Schema.String,
		url: Schema.String,
		title: Schema.String,
		us: Schema.Int,
		hidden: Schema.Int,
	}),
)

/**
 * BOUNDARY: read the actual visits in a snapshot of Chromium's History file.
 * Subtract the 1601 epoch in SQLite so microseconds fit in a JS safe integer.
 * Some old URL records have no individual visits left. Keep their last known time.
 */
export function* chromiumVisits(
	db: DatabaseSync,
	browser: string,
	directory: string,
): Generator<IncomingVisit> {
	const source = createHash("sha256")
		.update(browser + "\0" + directory)
		.digest("hex")
	const hasVisits = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='visits'").get()
	const fields = "u.url,coalesce(u.title,'') AS title,u.hidden"
	const rows = db.prepare(
		(hasVisits
			? `
		SELECT 'v'||v.id AS key,${fields},v.visit_time-11644473600000000 AS us
		FROM visits v JOIN urls u ON v.url=u.id WHERE v.visit_time>0
		UNION ALL`
			: "") +
			`
		SELECT 'u'||u.id AS key,${fields},u.last_visit_time-11644473600000000 AS us
		FROM urls u WHERE u.last_visit_time>0
		${hasVisits ? "AND NOT EXISTS(SELECT 1 FROM visits v WHERE v.url=u.id AND v.visit_time>0)" : ""}`,
	)
	for (const raw of rows.iterate()) {
		const row = decode(raw)
		const hash = createHash("sha256").update(row.url).digest("hex")
		const instant = source + ":" + row.us + ":" + hash
		yield {
			...row,
			instant,
			key: row.key.startsWith("u") ? instant : instant + ":" + row.key,
			source: browser,
			hidden: row.hidden !== 0 || !/^(https?|file):\/\//i.test(row.url),
		}
	}
}
