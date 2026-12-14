import { VISITS_PER_PAGE, type ShellCommand, type VisitPage } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect, Layer, PubSub, Stream } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { TestShell, testBrowser } from "./test-shell.ts"
import { BrowsingHistory } from "./BrowsingHistory.ts"
import { openVisitStore, type IncomingVisit } from "../../shell/src/visit-store.ts"
import { overlayHost } from "./test-overlay.ts"
import { App } from "./App.ts"
import { TAB_DRAG } from "./SplitDrop.ts"
import { Overlay } from "./Overlay.ts"
import { bridgeFrom, ShellBridge } from "./ShellBridge.ts"
import { PALETTE_EXIT_MS, THEME_EDITOR_EXIT_MS } from "./overlay-exit.ts"
import { withBrowser, memoryBrowser } from "../../shell/src/engine/portable/test-browser.ts"
import type { memoryEngine } from "../../shell/src/engine/portable/memory.ts"
import type { Browser } from "../../shell/src/browser.ts"

type Memory = ReturnType<typeof memoryEngine>

/** Two documents, each with its own IPC state baseline and the same browser clock. */
const mount = (memory: Memory) =>
	Effect.gen(function* () {
		const commands: Array<ShellCommand["_tag"]> = []
		const documentBridge = (name: "overlay" | null) =>
			Effect.gen(function* () {
				const view = memory.commands.find(
					(cmd) => cmd.op === "ui" && new URL(cmd.url).searchParams.get("view") === name,
				)
				if (!view) return yield* Effect.die(new Error("Missing UI view"))
				const id = view.id
				return bridgeFrom({
					send: (payload) => {
						commands.push(payload._tag)
						memory.emit({ _tag: "Message", id, channel: Channel.command, payload })
					},
					ready: () => memory.emit({ _tag: "Message", id, channel: Channel.ready, payload: null }),
					onState: (receive) => memory.onMessage(id, Channel.state, receive),
					onVisitPage: (receive) => memory.onMessage(id, Channel.visitPage, receive),
					onHistory: (receive) => memory.onMessage(id, Channel.history, receive),
				})
			})
		const app = yield* HtmlPlay.make(App, {}).pipe(
			Effect.provideService(ShellBridge, yield* documentBridge(null)),
		)
		const play = yield* HtmlPlay.make(Overlay, {}).pipe(
			Effect.provideService(ShellBridge, yield* documentBridge("overlay")),
		)
		yield* publish
		return { app, play, commands }
	})

// Let the shell publish its batched updates before settling the renderer.
const publish = TestClock.adjust("32 millis").pipe(Effect.andThen(TestHost.settle))

const withBrowserPlay = <E>(
	steps: (
		views: Effect.Success<ReturnType<typeof mount>>,
		browser: Browser["Service"],
		root: string,
	) => Effect.Effect<void, E, TestHost.TestHost>,
	mode: "Memory" | "Hybrid" = "Memory",
) =>
	withBrowser(
		(browser, memory, _engine, _webKit, root) =>
			mount(memory).pipe(
				Effect.flatMap((views) => steps(views, browser, root)),
				Effect.scoped,
				Effect.provide(overlayHost),
			),
		{
			trial: mode === "Hybrid" ? "Hybrid" : undefined,
			runtime: memoryBrowser().pipe(Layer.provideMerge(TestClock.layer())),
		},
	)

it.each(["Memory", "Hybrid"] as const)("opens a tab through the %s engine and updates the overlay", (mode) =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				yield* app.click(HtmlLocator.role("button", { name: "New Tab" }))
				yield* publish
				const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })
				const url = mode === "Hybrid" ? "https://www.netflix.com/browse" : "https://example.org/test"
				yield* play.type(field, url)
				yield* play.keydown(field, "Enter")
				yield* publish

				yield* TestClock.adjust(PALETTE_EXIT_MS)
				expect(browser.state().tabs.map((t) => t.url)).toContain(url)
				expect(browser.state().overlay).toBeNull()
				if (mode === "Hybrid") expect(browser.state().engineTrial?.current).toBe("WebKit")
				yield* play
					.expect(HtmlLocator.role("dialog", { name: "Command Bar" }))
					.toHaveAttribute("inert")
				yield* play.expect(field).toHaveValue("")
			}),
		mode,
	),
)

it("opens feedback from the sidebar and cancels without sending", () =>
	withBrowserPlay(({ app, play, commands }, browser) =>
		Effect.gen(function* () {
			yield* app.click(HtmlLocator.role("button", { name: "Send Feedback" }))
			yield* publish
			yield* play.expect(HtmlLocator.role("dialog", { name: "Send Feedback" })).toExist()
			yield* play.type(Locator.attr("aria-label", "Title"), "Discard this draft")
			yield* play.click(HtmlLocator.role("button", { name: "Cancel" }))
			yield* publish
			expect(browser.state().overlay).toBeNull()
			yield* TestClock.adjust(PALETTE_EXIT_MS)
			yield* play.expect(HtmlLocator.role("dialog", { name: "Send Feedback" })).toBeAbsent()
			expect(commands).toContain("CloseOverlay")
			expect(commands).not.toContain("SubmitFeedback")
		}),
	))

it("opens and dismisses downloads through the sidebar", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			yield* app.click(HtmlLocator.role("button", { name: "Downloads" }))
			yield* publish
			yield* play.expect(HtmlLocator.role("dialog", { name: "Downloads" })).toExist()
			yield* play.keydown("document", "Escape")
			yield* publish
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("creates a folder, pins a dropped tab into it and toggles the folder", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab("https://work.example/", true, "Today")
			yield* publish
			yield* app.click(HtmlLocator.role("button", { name: "New" }))
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: /New Folder/ }))
			yield* publish
			const field = Locator.attr("aria-label", "Folder Name")
			yield* app.type(field, "Work")
			yield* app.keydown(field, "Enter")
			yield* publish
			const folder = HtmlLocator.role("button", { name: "Work" })
			yield* app.drop(folder, { data: { [TAB_DRAG]: id }, height: 30, y: 20 })
			yield* publish
			const work = browser.state().folders.find((item) => item.name === "Work")
			expect(work).toBeDefined()
			expect(browser.state().tabs.find((tab) => tab.id === id)).toMatchObject({
				zone: "Pinned",
				folder: work?.id,
			})
			yield* app.click(folder)
			yield* publish
			yield* app.expect(folder).toHaveAttribute("aria-expanded", "false")
			yield* app.click(folder)
			yield* publish
			yield* app.expect(folder).toHaveAttribute("aria-expanded", "true")
		}),
	))

it("opens a second pane from the split palette and restores a single tab on close", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const original = browser.openTab("https://first.example/", true, "Today")
			browser.runUserAction("SplitView", "Ui")
			yield* publish
			const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })
			yield* play.type(field, "https://second.example/")
			yield* play.keydown(field, "Enter")
			yield* publish
			const split = Locator.attr("aria-label", "Split View")
			yield* app.expect(split).toExist()
			const second = browser.state().tabs.find((tab) => tab.url === "https://second.example/")
			expect(second).toBeDefined()
			expect(browser.state().splits[0]?.tabs).toEqual([original, second?.id])
			yield* app.click(HtmlLocator.role("button", { name: "Close second.example" }))
			yield* publish
			yield* app.expect(split).toBeAbsent()
			expect(browser.state().tabs.some((tab) => tab.id === second?.id)).toBe(false)
			expect(browser.activeTabId()).toBe(original)
		}),
	))

it("applies a theme mode to the active profile and reflects it after reopening", () =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			browser.runUserAction("EditTheme", "Ui")
			yield* publish
			const dark = HtmlLocator.role("button", { name: "Dark" })
			yield* play.expect(dark).toHaveAttribute("aria-pressed", "false")
			yield* play.click(dark)
			yield* publish
			yield* play.expect(dark).toHaveAttribute("aria-pressed", "true")
			yield* play.keydown("document", "Escape")
			yield* publish
			expect(browser.state().overlay).toBeNull()
			yield* TestClock.adjust(THEME_EDITOR_EXIT_MS)
			yield* play.expect(dark).toBeAbsent()
			browser.runUserAction("EditTheme", "Ui")
			yield* publish
			yield* play.expect(dark).toHaveAttribute("aria-pressed", "true")
			const state = browser.state()
			expect(state.profiles.find((profile) => profile.id === state.activeProfileId)?.themeId).toBe(
				state.themeId,
			)
			expect(state.themes.find((theme) => theme.id === state.themeId)?.look).toMatchObject({
				_tag: "Fixed",
				backdrop: { scheme: "Dark" },
			})
		}),
	))

it.each([
	["ImportFromArc", "Arc isn’t on this computer"],
	["ImportBookmarks", "No other browser here"],
] as const)("shows an empty %s scan without reading local profiles", (action, heading) =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			browser.runUserAction(action, "Ui")
			yield* publish
			yield* play.expect(Locator.text(heading)).toExist()
			yield* play.click(HtmlLocator.role("button", { name: "Close" }))
			yield* publish
			expect(browser.state().overlay).toBeNull()
		}),
	),
)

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
