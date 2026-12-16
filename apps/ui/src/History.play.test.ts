import { VISITS_PER_PAGE, type VisitPage } from "@bark/protocol"
import { Effect, Layer, PubSub, Stream } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { TestShell, testBrowser } from "./test-shell.ts"
import { BrowsingHistory } from "./BrowsingHistory.ts"
import { openVisitStore, type IncomingVisit } from "../../shell/src/visit-store.ts"
import { overlayHost } from "./test-play.ts"
import { publish, withBrowserPlay } from "./test-browser-play.ts"
import { ShellBridge } from "./ShellBridge.ts"
import type { Browser } from "../../shell/src/browser.ts"

// Opening takes two round trips. The first state mounts the sheet, then the shell answers its query.
const showHistory = (browser: Browser["Service"]) =>
	Effect.gen(function* () {
		browser.runUserAction("ShowHistory", "Ui")
		yield* publish
		yield* publish
	})
const settleSearch = TestClock.adjust("150 millis").pipe(Effect.andThen(publish))
const searchHistory = Locator.attr("aria-label", "Search history")
const historyDialog = HtmlLocator.role("dialog", { name: "Browsing History" })
const historyButton = (name: string | RegExp) => HtmlLocator.role("button", { name })

it("reopens a committed visit by keyboard and clears the search when the sheet closes", () =>
	withBrowserPlay(({ play, commands }, browser) =>
		Effect.gen(function* () {
			const url = "https://library.example/reading-list"
			browser.openTab(url, true, "Today")
			yield* publish
			yield* showHistory(browser)
			yield* play.expect(historyDialog).toExist()
			yield* play.type(searchHistory, "READING")
			yield* play.type(searchHistory, "READING-LIST")
			yield* settleSearch
			expect(commands.filter((name) => name === "QueryVisits")).toHaveLength(2)
			yield* play.expect(Locator.attr("title", url)).toExist()
			yield* play.keydown(searchHistory, "Enter")
			yield* publish
			expect(commands).toContain("OpenTab")
			expect(browser.state().tabs.filter((t) => t.url === url)).toHaveLength(2)
			yield* play.expect(historyDialog).toBeAbsent()
			yield* showHistory(browser)
			yield* play.expect(searchHistory).toHaveValue("")
			yield* play.keydown("document", "Escape")
			yield* publish
			yield* play.expect(historyDialog).toBeAbsent()
			expect(browser.state().overlay).toBeNull()
		}),
	))

// The portable shell's default profile lives in the test's own temporary directory.
const seedVisits = (root: string, visits: ReadonlyArray<IncomingVisit>) => {
	const store = openVisitStore(root, [])
	try {
		store.importVisits(visits)
	} finally {
		store.close()
	}
}

it("filters imported visits by title, domain, inclusive local dates and visibility", () =>
	withBrowserPlay(({ play, commands }, browser, root) =>
		Effect.gen(function* () {
			const record = {
				key: "evening",
				source: "Arc",
				title: "Notes on typography",
				url: "https://studio.example/work",
				us: new Date(2026, 2, 29, 23, 59, 59, 999).getTime() * 1000,
				hidden: false,
			}
			seedVisits(root, [
				record,
				{ ...record, key: "next", title: "Next day", us: record.us + 1000 },
				{ ...record, key: "hidden", title: "Redirect", hidden: true },
			])
			yield* showHistory(browser)
			yield* play.expect(Locator.text(record.title)).toExist()
			yield* play.expect(Locator.text("Redirect")).toBeAbsent()
			yield* play.type(searchHistory, "TYPOGRAPHY")
			yield* settleSearch
			yield* play.expect(Locator.text(record.title)).toExist()
			yield* play.expect(Locator.text("Next day")).toBeAbsent()
			yield* play.type(searchHistory, "studio.example")
			yield* settleSearch
			yield* play.expect(Locator.text("Next day")).toExist()
			const from = Locator.attr("aria-label", "From")
			const to = Locator.attr("aria-label", "To")
			yield* play.type(from, "2026-02-30")
			yield* play.expect(HtmlLocator.role("alert")).toHaveText("Enter a valid date as YYYY-MM-DD.")
			yield* play.type(from, "2026-03-29")
			yield* play.type(to, "2026-03-29")
			yield* publish
			yield* play.expect(Locator.text(record.title)).toExist()
			yield* play.expect(Locator.text("Next day")).toBeAbsent()
			yield* play.click(historyButton("Include hidden"))
			yield* publish
			yield* play.expect(Locator.text("Redirect")).toExist()
			yield* play.click(historyButton("Remove visit to Redirect"))
			yield* publish
			yield* play.expect(Locator.text("Redirect")).toBeAbsent()
			yield* play.expect(Locator.text(record.title)).toExist()
			expect(commands.filter((name) => name === "ForgetVisit")).toHaveLength(1)
			yield* play.type(from, "2026-03-30")
			yield* play
				.expect(HtmlLocator.role("alert"))
				.toHaveText("Choose an end date on or after the start date.")
			yield* play.expect(Locator.text(record.title)).toBeAbsent()
			yield* play.click(historyButton("Reset"))
			yield* publish
			yield* play.expect(from).toHaveValue("")
			yield* play.expect(to).toHaveValue("")
			yield* play.expect(historyButton("Include hidden")).toHaveAttribute("aria-pressed", "false")
			yield* play.expect(Locator.text("Next day")).toExist()
		}),
	))

it("pages through repeated visits and returns to the preceding page after removing the last one", () =>
	withBrowserPlay(({ play }, browser, root) =>
		Effect.gen(function* () {
			seedVisits(
				root,
				Array.from({ length: VISITS_PER_PAGE + 1 }, (_, index) => ({
					key: String(index),
					title: "Visit " + index,
					url: "https://daily.example/",
					source: "Arc",
					us: 1700000000000000 + index,
					hidden: false,
				})),
			)
			yield* showHistory(browser)
			yield* play
				.expect(Locator.attr("aria-live", "polite"))
				.toHaveText(`1–${VISITS_PER_PAGE} of ${VISITS_PER_PAGE + 1} visits`)
			const older = historyButton("Older")
			const newer = historyButton("Newer")
			yield* play.expect(newer).toBeDisabled()
			yield* play.expect(Locator.text("Visit 0")).toBeAbsent()
			yield* play.keydown(searchHistory, "ArrowDown")
			yield* play.keydown(historyButton(new RegExp("Visit " + VISITS_PER_PAGE + "\\b")), "ArrowDown")
			yield* play
				.expect(historyButton("Remove visit to Visit " + (VISITS_PER_PAGE - 1)))
				.toHaveAttribute("tabindex", "0")
			yield* play.click(older)
			yield* publish
			yield* play.expect(older).toBeDisabled()
			yield* play.expect(Locator.text("Visit 0")).toExist()
			yield* play.click(newer)
			yield* publish
			yield* play.expect(Locator.text("Visit 1")).toExist()
			yield* play.click(older)
			yield* publish
			yield* play.click(historyButton("Remove visit to Visit 0"))
			yield* publish
			yield* play.expect(Locator.text("Visit 1")).toExist()
			yield* play.expect(older).toBeDisabled()
			yield* play.expect(newer).toBeDisabled()
		}),
	))

it("ignores stale and foreign pages, retries failed reads and keeps embedded content private", () =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const pages = yield* PubSub.unbounded<VisitPage>()
		const play = yield* HtmlPlay.make(BrowsingHistory, {}).pipe(
			Effect.provideService(ShellBridge, { ...shell.bridge, visitPages: Stream.fromPubSub(pages) }),
		)
		const state = { ...testBrowser, overlay: { _tag: "History" } as const }
		yield* shell.state(state)
		yield* play.expect(searchHistory).toExist()
		yield* play.type(searchHistory, "secret")
		yield* settleSearch
		const page = {
			profile: state.activeProfileId,
			request: 2,
			total: 0,
			offset: 0,
			rows: [],
			failed: true,
		}
		yield* PubSub.publish(pages, { ...page, request: 1 })
		yield* PubSub.publish(pages, { ...page, profile: "other" })
		yield* play.expect(Locator.text("Loading history…")).toExist()
		yield* PubSub.publish(pages, page)
		yield* play.click(historyButton("Reload history"))
		expect(shell.sent.at(-1)).toMatchObject({
			_tag: "QueryVisits",
			request: 3,
			filter: { text: "secret" },
		})
		const row = {
			id: 1,
			title: "Hidden content",
			url: "data:text/plain,secret",
			at: 1234,
			hidden: false,
			source: "Arc",
		}
		yield* PubSub.publish(pages, { ...page, request: 3, total: 1, failed: false, rows: [row] })
		yield* play.expect(Locator.attr("aria-disabled", "true")).toExist()
		yield* play.expect(Locator.text(row.title)).toBeAbsent()
		yield* play.keydown(searchHistory, "Enter")
		expect(shell.sent.some((cmd) => cmd._tag === "OpenTab")).toBe(false)
		yield* play.click(historyButton("Remove visit to Embedded page"))
		yield* PubSub.publish(pages, { ...page, request: 4 })
		yield* play.expect(Locator.text("Could not confirm removal of this visit.")).toExist()
		yield* play.click(historyButton("Reload history"))
		expect(shell.sent.at(-1)?._tag).toBe("QueryVisits")
		yield* shell.state({
			...state,
			profiles: state.profiles.map((profile) => ({ ...profile, private: true })),
		})
		yield* play.expect(historyDialog).toBeAbsent()
	}).pipe(
		Effect.scoped,
		Effect.provide(Layer.mergeAll(overlayHost, TestShell.layer(), TestClock.layer())),
		Effect.runPromise,
	))
