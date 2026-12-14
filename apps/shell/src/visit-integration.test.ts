import { existsSync } from "node:fs"
import { join } from "node:path"
import { History, type ProfileId, type ShellCommand, type VisitFilter, VisitPage } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import type { memoryEngine } from "./engine/portable/memory.ts"
import { withBrowser } from "./engine/portable/test-browser.ts"
import { profileDir } from "./profiles.ts"
import { JOURNAL } from "./visit-store.ts"

type VisitCommand = Extract<ShellCommand, { _tag: "QueryVisits" | "ForgetVisit" }>
const filter: VisitFilter = { text: "", from: null, until: null, includeHidden: true, offset: 0 }
const query = (profile: ProfileId, request: number, text = ""): VisitCommand => ({
	_tag: "QueryVisits",
	profile,
	request,
	filter: { ...filter, text },
})
const forget = (profile: ProfileId, request: number, id: number): VisitCommand => ({
	_tag: "ForgetVisit",
	profile,
	request,
	id,
	filter,
})
const decodePage = Schema.decodeUnknownSync(VisitPage)
const decodeHistory = Schema.decodeUnknownSync(History)

const panel = (memory: ReturnType<typeof memoryEngine>) => {
	const overlay = memory.commands.find(
		(cmd) => cmd.op === "ui" && new URL(cmd.url).searchParams.get("view") === "overlay",
	)!.id
	const sidebar = memory.commands.find((cmd) => cmd.op === "ui" && cmd.id !== overlay)!.id
	const send = (payload: ShellCommand, id = overlay) =>
		memory.emit({ _tag: "Message", id, channel: Channel.command, payload })
	const pages = () =>
		memory.commands.flatMap((cmd) =>
			cmd.op === "message" && cmd.channel === Channel.visitPage
				? [{ recipient: cmd.id, page: decodePage(cmd.payload) }]
				: [],
		)
	const read = (command: VisitCommand) =>
		Effect.gen(function* () {
			send(command)
			while (!pages().some(({ page }) => page.request === command.request)) yield* Effect.sleep(1)
			const reply = pages().find(({ page }) => page.request === command.request)!
			expect(reply.recipient).toBe(overlay)
			expect(reply.page).toMatchObject({ profile: command.profile, failed: false })
			return reply.page
		})
	const palettes = () =>
		memory.commands.flatMap((cmd) =>
			cmd.op === "message" && cmd.channel === Channel.history ? [decodeHistory(cmd.payload)] : [],
		)
	return { read, send, pages, sidebar, palettes }
}

const url = "https://one.example/records"

describe("Browsing history through the portable shell", () => {
	it("records repeated commits, updates one in-page visit and keeps past URLs out of agent state", () =>
		withBrowser((browser, memory) =>
			Effect.gen(function* () {
				const { read } = panel(memory)
				const profile = browser.state().activeProfileId
				const tab = browser.openTab(url, true, "Today")
				const page = browser.contentsOf(tab)!
				yield* Effect.yieldNow
				yield* page.loadAndWait(url)
				yield* Effect.yieldNow
				const revised = url + "?view=details"
				memory.emit({ _tag: "InPage", id: page.id, url: revised })
				memory.emit({ _tag: "Title", id: page.id, title: "Record details" })
				yield* Effect.yieldNow
				yield* page.loadAndWait("about:blank")
				yield* Effect.yieldNow
				browser.runUserAction("ShowHistory", "Ui")
				expect(browser.state().overlay).toEqual({ _tag: "History" })
				const result = yield* read(query(profile, 1))
				expect(result.rows).toMatchObject([
					{ url: revised, title: "Record details", source: "Bark" },
					{ url, title: "one.example", source: "Bark" },
				])
				expect((yield* read(query(profile, 2, "DETAILS"))).rows).toEqual([result.rows[0]])
				expect(JSON.stringify(browser.agentState())).not.toContain(url)
				browser.runUserAction("ShowHistory", "Ui")
				expect(browser.state().overlay).toBeNull()
			}),
		))

	it("accepts queries and deletions only from the open overlay for the active profile", () =>
		withBrowser((browser, memory) =>
			Effect.gen(function* () {
				const { read, send, pages, sidebar } = panel(memory)
				const home = browser.state().activeProfileId
				browser.openTab(url, true, "Today")
				yield* Effect.yieldNow
				browser.runUserAction("ShowHistory", "Ui")
				const first = yield* read(query(home, 1))
				expect(first.rows).toMatchObject([{ url }])
				browser.runUserAction("NewProfile", "Ui")
				while (browser.state().activeProfileId === home) yield* Effect.sleep(1)
				expect(browser.state().overlay?._tag).toBe("Palette")
				const work = browser.state().activeProfileId
				const other = "https://work.example/"
				const tab = browser.openTab(other, true, "Today")
				yield* Effect.yieldNow
				browser.runUserAction("ShowHistory", "Ui")
				const second = yield* read(query(work, 2))
				expect(second.rows).toMatchObject([{ url: other }])
				const id = second.rows[0]!.id
				send(query(home, 3))
				send(forget(home, 4, id))
				send(query(work, 5), sidebar)
				send(forget(work, 6, id), sidebar)
				const content = browser.contentsOf(tab)!.id
				send(query(work, 7), content)
				send(forget(work, 8, id), content)
				expect((yield* read(query(work, 9))).rows).toEqual(second.rows)
				browser.selectProfileAt(0)
				expect(browser.state().overlay?._tag).not.toBe("History")
				send(query(home, 10))
				send(forget(home, 11, first.rows[0]!.id))
				yield* Effect.yieldNow
				browser.runUserAction("ShowHistory", "Ui")
				expect((yield* read(query(home, 12))).rows).toEqual(first.rows)
				expect(pages().map(({ page }) => page.request)).toEqual([1, 2, 9, 12])
			}),
		))

	it("keeps private visits out of disk, palette, agents and the public journal", () =>
		withBrowser((browser, memory, _engine, _webKit, root) =>
			Effect.gen(function* () {
				const { read, send, pages, palettes } = panel(memory)
				const home = browser.state().activeProfileId
				browser.openTab(url, true, "Today")
				yield* Effect.yieldNow
				browser.runUserAction("ShowHistory", "Ui")
				const before = yield* read(query(home, 1))
				expect(before.rows).toMatchObject([{ url }])
				expect(existsSync(join(profileDir(root, home), JOURNAL))).toBe(true)
				browser.runUserAction("NewPrivateProfile", "Ui")
				while (!browser.privateOnScreen()) yield* Effect.sleep(1)
				const profile = browser.state().activeProfileId
				browser.run({ _tag: "CloseOverlay" })
				const secret = "https://private.example/secret"
				const tab = browser.openTab(secret, true, "Today")
				while (!browser.state().tabs.some((t) => t.id === tab && t.title === "private.example"))
					yield* Effect.sleep(1)
				browser.runUserAction("ShowHistory", "Ui")
				expect(browser.state().overlay?._tag).not.toBe("History")
				send(query(profile, 2))
				send(query(home, 3))
				send(forget(home, 4, before.rows[0]!.id))
				yield* Effect.yieldNow
				expect(JSON.stringify(browser.agentState())).not.toContain(secret)
				browser.runUserAction("NewTab", "Ui")
				while (!palettes().length) yield* Effect.sleep(1)
				expect(palettes().at(-1)).toEqual([])
				expect(existsSync(profileDir(root, profile))).toBe(false)
				browser.runUserAction("ClosePrivateProfile", "Ui")
				while (browser.privateOnScreen()) yield* Effect.sleep(1)
				browser.runUserAction("ShowHistory", "Ui")
				expect((yield* read(query(home, 5))).rows).toEqual(before.rows)
				expect(pages().map(({ page }) => page.request)).toEqual([1, 5])
			}),
		))

	it("removes one occurrence, refreshes the palette and clears all visits and back navigation", () =>
		withBrowser((browser, memory) =>
			Effect.gen(function* () {
				const { read, palettes } = panel(memory)
				const profile = browser.state().activeProfileId
				const tab = browser.openTab(url, true, "Today")
				const page = browser.contentsOf(tab)!
				yield* Effect.yieldNow
				yield* page.loadAndWait(url)
				yield* Effect.yieldNow
				browser.runUserAction("ShowHistory", "Ui")
				const pair = yield* read(query(profile, 1))
				expect(pair.rows.map((row) => row.url)).toEqual([url, url])
				const after = yield* read(forget(profile, 2, pair.rows[0]!.id))
				expect(after.rows).toEqual([pair.rows[1]])
				browser.runUserAction("NewTab", "Ui")
				while (!palettes().length) yield* Effect.sleep(1)
				expect(palettes().at(-1)).toMatchObject([{ url, visits: 1 }])
				const data = { range: "AllTime", cache: false, cookies: false, downloads: false } as const
				browser.run({ _tag: "ClearBrowsingData", data: { ...data, history: false } })
				expect(page.canGoBack()).toBe(true)
				browser.runUserAction("ShowHistory", "Ui")
				expect((yield* read(query(profile, 3))).rows).toEqual(after.rows)
				browser.run({ _tag: "ClearBrowsingData", data: { ...data, history: true } })
				expect(page.canGoBack()).toBe(false)
				expect(yield* read(query(profile, 4))).toMatchObject({ rows: [], total: 0 })
				browser.runUserAction("NewTab", "Ui")
				while (palettes().length < 2) yield* Effect.sleep(1)
				expect(palettes().at(-1)).toEqual([])
			}),
		))
})
