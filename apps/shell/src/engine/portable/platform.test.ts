import { describe, expect, it } from "vitest"
import { Effect, Fiber, Layer, Stream, Schema } from "effect"
import { TestClock } from "effect/testing"
import { Desktop } from "@bark/engine/desktop"
import { type CookieDetails, Engine, PageEvent } from "@bark/engine"
import { savedHistory, savedTabs } from "../../saved.ts"
import {
	applyBrowserUpdate,
	BrowserUpdate,
	type BrowserSnapshot,
	TabId,
	ShellCommand,
	VisitPage,
} from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { join } from "node:path"
import { readFileSync, writeFileSync } from "node:fs"
import { makeUiUpdates } from "../../ui-updates.ts"
import { trialUrl } from "../trial.ts"
import type { memoryEngine } from "./memory.ts"
import { storeIdOf } from "./platform.ts"
import { memoryBrowser, withBrowser } from "./test-browser.ts"

const decode = Schema.decodeUnknownSync(BrowserUpdate)

describe("Browser with no Electron runtime", () => {
	it.runIf(process.platform === "darwin")(
		"refreshes imported bindings and clears stale aliases on reset",
		() =>
			withBrowser((browser, _memory, _engine, _webKit, root) =>
				Effect.gen(function* () {
					const file = join(root, "shortcuts.json")
					expect(browser.state().shortcuts).toBeUndefined()
					writeFileSync(file, '{"bindings":{"CopyUrl":["⌃⌘C","⌥⌘C"],"NewFolder":[]}}')
					yield* browser.reloadShortcuts
					expect(browser.state().shortcuts).toEqual({ CopyUrl: ["⌃⌘C", "⌥⌘C"], NewFolder: [] })
					writeFileSync(file, '{"bindings":{}}')
					yield* browser.reloadShortcuts
					expect(browser.state().shortcuts).toBeUndefined()
				}),
			),
	)

	it("copies the displayed URL even before a new page commits", () =>
		withBrowser((browser, memory) =>
			Effect.gen(function* () {
				const url = "https://example.test/a?x=1#chapter"
				const id = browser.openTab(url, true, "Today")
				expect(browser.contentsOf(id)?.url()).toBe("")
				browser.runUserAction("CopyUrl", "Menu")
				expect(browser.state().toast?.kind).toBe("CopiedUrl")
				browser.runUserAction("CopyMarkdownUrl", "Menu")
				expect(browser.state().toast?.kind).toBe("CopiedMarkdownUrl")
				yield* Effect.yieldNow
				expect(browser.contentsOf(id)?.url()).toBe(url)
				browser.runUserAction("CopyUrl", "Menu")
				browser.runUserAction("CopyMarkdownUrl", "Menu")
				const copied = memory.commands.flatMap((cmd) => (cmd.op === "clipboard" ? [cmd.value] : []))
				expect(copied).toEqual([url, `[${url}](${url})`, url, `[example.test](${url})`])
			}),
		))

	it("toggles the same sheet and replaces the palette when its mode changes", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				expect(browser.state().engineTrial).toBeUndefined()
				for (const action of [
					"ShowSettings",
					"ShowShortcuts",
					"ShowArchive",
					"SendFeedback",
				] as const) {
					browser.runUserAction(action, "Ui")
					expect(browser.state().overlay).not.toBeNull()
					browser.runUserAction(action, "Ui")
					expect(browser.state().overlay).toBeNull()
				}
				browser.runUserAction("NewTab", "Ui")
				expect(browser.state().overlay).toMatchObject({ _tag: "Palette", mode: "NewTab" })
				browser.runUserAction("OpenLocation", "Ui")
				expect(browser.state().overlay).toMatchObject({ _tag: "Palette", mode: "CurrentTab" })
				browser.runUserAction("OpenLocation", "Ui")
				expect(browser.state().overlay).toBeNull()
			}),
		))

	it("names one WebKit store per profile and browser folder", () => {
		const store = storeIdOf("/profiles/bark", "default")
		expect(store).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
		expect(storeIdOf("/profiles/bark", "default")).toBe(store)
		expect(storeIdOf("/profiles/dev", "default")).not.toBe(store)
		expect(storeIdOf("/profiles/bark", "work")).not.toBe(store)
	})

	it("only hands off web addresses without embedded credentials", () => {
		for (const url of [
			"file:///tmp/a",
			"bark://settings",
			"javascript:void(0)",
			"https://a:b@example.com",
			"data:text/html,test",
			"invalid",
		]) {
			expect(trialUrl(url)).toBeUndefined()
		}
		expect(trialUrl("http://localhost:3000/path?q=1#test")?.href).toBe(
			"http://localhost:3000/path?q=1#test",
		)
	})

	it("replaces only the active page and preserves navigable history in both directions", () =>
		withBrowser(
			(browser, memory) =>
				Effect.gen(function* () {
					const first = browser.openTab("https://first.example/", true, "Today")
					const id = browser.openTab("https://video.example/start", true, "Today")
					const original = browser.contentsOf(id)!
					const other = browser.contentsOf(first)
					yield* Effect.yieldNow
					const target = "https://video.example/watch?id=123#chapter"
					yield* original.loadAndWait(target)
					const order = browser.state().tabs.map((t) => t.id)
					expect(browser.state().engineTrial).toMatchObject({
						current: "Chromium",
						sameWindow: true,
					})
					expect(memory.live.has(original.id)).toBe(true)
					browser.runUserAction("ShowSettings", "Ui")
					expect(browser.state().overlay).toMatchObject({ _tag: "Settings" })
					browser.runUserAction("OpenInOtherEngine", "Ui")
					yield* Effect.yieldNow
					expect(browser.state().overlay).toBeNull()
					const webKit = browser.contentsOf(id)!
					expect(original.isDestroyed()).toBe(true)
					expect(memory.live.has(webKit.id)).toBe(false)
					expect(browser.state().engineTrial?.current).toBe("WebKit")
					expect(webKit.url()).toBe(target)
					expect(webKit.canGoBack()).toBe(true)
					browser.runUserAction("OpenInOtherEngine", "Ui")
					yield* Effect.yieldNow
					const back = browser.contentsOf(id)!
					expect(webKit.isDestroyed()).toBe(true)
					expect(memory.live.has(back.id)).toBe(true)
					expect(browser.activeTabId()).toBe(id)
					expect(browser.contentsOf(first)).toBe(other)
					expect(browser.state().tabs.map((t) => t.id)).toEqual(order)
					expect(back.url()).toBe(target)
					back.goBack()
					yield* Effect.yieldNow
					expect(back.url()).toBe("https://video.example/start")
				}),
			{ trial: "Hybrid" },
		))

	it("opens sites in Chromium, DRM sites in WebKit, and applies site rules by host", () =>
		withBrowser(
			(browser, memory) =>
				Effect.gen(function* () {
					const streaming = browser.openTab("https://www.netflix.com/browse", true, "Today")
					yield* Effect.yieldNow
					expect(memory.live.has(browser.contentsOf(streaming)!.id)).toBe(false)
					expect(browser.state().engineTrial).toMatchObject({
						current: "WebKit",
						siteEngine: "WebKit",
					})
					const url = "https://video.example/watch"
					const first = browser.openTab(url, true, "Today")
					yield* Effect.yieldNow
					expect(memory.live.has(browser.contentsOf(first)!.id)).toBe(true)
					expect(browser.state().engineTrial).toMatchObject({
						current: "Chromium",
						siteEngine: "Chromium",
					})
					browser.runUserAction("ToggleSiteEngine", "Ui")
					yield* Effect.yieldNow
					expect(browser.activeTabId()).toBe(first)
					expect(browser.state().engineTrial).toMatchObject({
						current: "WebKit",
						siteEngine: "WebKit",
					})
					const other = browser.openTab("https://player.example/watch", true, "Today")
					yield* Effect.yieldNow
					expect(browser.state().engineTrial?.current).toBe("Chromium")
					browser.run({ _tag: "NavigateTab", id: other, input: url })
					yield* Effect.yieldNow
					expect(browser.state().engineTrial?.current).toBe("WebKit")
					expect(browser.activeTabId()).toBe(other)
					const routed = browser.contentsOf(other)!
					expect(routed.url()).toBe(url)
					expect(routed.canGoBack()).toBe(true)
					routed.goBack()
					yield* Effect.yieldNow
					expect(routed.url()).toBe("https://player.example/watch")
					const next = browser.openTab(url, true, "Today")
					yield* Effect.yieldNow
					expect(memory.live.has(browser.contentsOf(next)!.id)).toBe(false)
					browser.runUserAction("NewPrivateProfile", "Ui")
					while (!browser.privateOnScreen()) yield* Effect.sleep(1)
					browser.openTab("https://private.example/", true, "Today")
					yield* Effect.yieldNow
					const count = memory.commands.filter((c) => c.op === "create").length
					browser.runUserAction("OpenInOtherEngine", "Ui")
					browser.runUserAction("ToggleSiteEngine", "Ui")
					expect(browser.state().engineTrial).toMatchObject({ origin: null, siteEngine: null })
					expect(memory.commands.filter((c) => c.op === "create")).toHaveLength(count)
					browser.runUserAction("ClosePrivateProfile", "Ui")
					while (browser.privateOnScreen()) yield* Effect.sleep(1)
					expect(browser.state().engineTrial?.siteEngine).toBe("WebKit")
				}),
			{ trial: "Hybrid" },
		))

	it("carries a site's cookies into WebKit without undoing its sign-in, and back on a switch", () =>
		withBrowser(
			(browser, memory, _engine, webKit) =>
				Effect.gen(function* () {
					const login = (value: string, name = "login"): CookieDetails => ({
						url: "https://www.netflix.com/",
						name,
						value,
						domain: ".netflix.com",
						path: "/",
						secure: true,
						httpOnly: true,
						sameSite: "lax",
					})
					const valueIn = (engine: ReturnType<typeof memoryEngine>, name = "login") =>
						engine.jars.get("default")?.find((cookie) => cookie.name === name)?.value
					memory.jars.set("default", [login("chromium"), login("chromium", "locale")])
					webKit.jars.set("default", [login("webkit")])
					const id = browser.openTab("https://www.netflix.com/browse", true, "Today")
					while (browser.contentsOf(id)?.url() !== "https://www.netflix.com/browse")
						yield* Effect.sleep(1)
					expect(browser.state().engineTrial?.current).toBe("WebKit")
					expect(valueIn(webKit)).toBe("webkit")
					expect(valueIn(webKit, "locale")).toBe("chromium")
					browser.runUserAction("OpenInOtherEngine", "Ui")
					while (browser.state().engineTrial?.current !== "Chromium") yield* Effect.sleep(1)
					while (valueIn(memory) !== "webkit") yield* Effect.sleep(1)
				}),
			{ trial: "Hybrid" },
		))

	it("routes only opted-in origins and never hands off a private tab", async () => {
		const opened: string[] = []
		await withBrowser(
			(browser, memory) =>
				Effect.gen(function* () {
					const first = browser.openTab("https://video.example/watch", true, "Today")
					yield* Effect.yieldNow
					const page = browser.contentsOf(first)!
					memory.emit({ _tag: "InPage", id: page.id, url: "https://video.example/watch#2" })
					browser.runUserAction("OpenInOtherEngine", "Ui")
					expect(opened).toEqual(["https://video.example/watch#2"])
					browser.runUserAction("ToggleSiteEngine", "Ui")
					browser.run({ _tag: "NavigateTab", id: first, input: "https://video.example/next" })
					expect(opened.at(-1)).toBe("https://video.example/next")
					expect(page.url()).toBe("https://video.example/watch#2")
					browser.run({ _tag: "OpenTab", input: "https://video.example:444/next" })
					expect(browser.activeTabId()).not.toBe(first)
					browser.runUserAction("NewPrivateProfile", "Ui")
					while (!browser.privateOnScreen()) yield* Effect.sleep(1)
					browser.run({ _tag: "OpenTab", input: "https://video.example/private" })
					yield* Effect.yieldNow
					browser.runUserAction("OpenInOtherEngine", "Ui")
					expect(browser.state().engineTrial?.origin).toBeNull()
					browser.runUserAction("ClosePrivateProfile", "Ui")
					while (browser.privateOnScreen()) yield* Effect.sleep(1)
					browser.select(first)
					browser.runUserAction("ToggleSiteEngine", "Ui")
					browser.run({ _tag: "OpenTab", input: "https://video.example/reset" })
					expect(opened).toHaveLength(2)
				}),
			{ trial: (url) => opened.push(url) },
		)
	})

	it("opts in to beta updates and can return to stable", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				expect(browser.state().betaUpdates).toBe(false)
				browser.run(ShellCommand.cases.SetBetaUpdates.make({ enabled: true }))
				expect(browser.state().betaUpdates).toBe(true)
				browser.run(ShellCommand.cases.SetBetaUpdates.make({ enabled: false }))
				expect(browser.state().betaUpdates).toBe(false)
			}),
		))

	it("resamples memory, protects splits, agents and busy pages, then wakes with history", () => {
		let available = 4 * 1024 ** 3
		const frozen = new Set<number>()
		const runtime = memoryBrowser().pipe(
			Layer.updateService(Desktop, (desktop) => ({
				...desktop,
				memory: () => ({ total: 8 * 1024 ** 3, available }),
			})),
			Layer.updateService(Engine, (engine) => ({
				...engine,
				createPageView: (session) => {
					const view = engine.createPageView(session)
					const { page } = view
					return {
						...view,
						page: {
							...page,
							isInUse: () => page.url().includes("draft.example"),
							isDevToolsOpen: () => page.url().includes("inspect.example"),
							freezing: {
								isFrozen: () => frozen.has(page.id),
								freeze: () => frozen.add(page.id),
								resume: () => frozen.delete(page.id),
							},
						},
					}
				},
			})),
			Layer.provideMerge(TestClock.layer()),
		)
		return withBrowser(
			(browser) =>
				Effect.gen(function* () {
					const open = (site: string) =>
						browser.openTab("https://" + site + ".example/", true, "Today")
					const cold = open("first")
					const page = browser.contentsOf(cold)!
					yield* Effect.yieldNow
					yield* page.loadAndWait("https://second.example/")
					const draft = open("draft")
					const inspect = open("inspect")
					const driven = open("agent")
					browser.setAgent({ clients: 1, driving: [driven] })
					const left = open("left")
					const right = open("right")
					browser.run(ShellCommand.cases.SplitWithTab.make({ id: left, side: "Left" }))
					yield* Effect.yieldNow
					yield* TestClock.adjust("5 minutes")
					expect(frozen.has(page.id)).toBe(true)
					expect(page.isDestroyed()).toBe(false)
					browser.setAgent({ clients: 1, driving: [driven, cold] })
					expect(frozen.has(page.id)).toBe(false)
					browser.setAgent({ clients: 1, driving: [driven] })
					available = 0
					yield* TestClock.adjust("1 minute")
					expect(page.isDestroyed()).toBe(true)
					const tabs = browser.state().tabs
					for (const id of [draft, inspect, driven, left, right])
						expect(tabs.find((tab) => tab.id === id)?.asleep).toBe(false)
					expect(tabs.find((tab) => tab.id === cold)).toMatchObject({
						asleep: true,
						url: "https://second.example/",
						canGoBack: true,
					})
					browser.select(cold)
					expect(browser.state().tabs.find((tab) => tab.id === cold)).toMatchObject({
						asleep: false,
						waking: true,
					})
					const restored = browser.contentsOf(cold)!
					yield* Effect.yieldNow
					expect(restored.url()).toBe("https://second.example/")
					restored.goBack()
					yield* Effect.yieldNow
					expect(restored.url()).toBe("https://first.example/")
				}),
			{ runtime },
		)
	})
	it("keeps all pins before a batch of removals, without Today or navigation history", () =>
		withBrowser(
			(browser, _memory, _engine, _webKit, root) =>
				Effect.gen(function* () {
					const [first, second] = browser.state().tabs
					const page = browser.contentsOf(first!.id)!
					while (page.isLoading()) yield* Effect.sleep(1)
					yield* page.loadAndWait("https://changed.example/")
					// The transport has finished. Let the browser consume its navigation events before closing.
					yield* Effect.yieldNow
					expect(page.history().entries).toHaveLength(2)
					browser.openTab("https://unrelated.example/", true, "Today")
					browser.close(first!.id)
					browser.close(second!.id)
					browser.window.close()
					const visits = savedHistory.read(readFileSync(join(root, savedHistory.name), "utf8"))
					expect(visits.some((visit) => visit.url === "https://changed.example/")).toBe(true)
					const previous = savedTabs.read(readFileSync(join(root, "pinned-recovery.json"), "utf8"))
					expect(previous).toMatchObject([
						{ zone: "Pinned", url: "https://changed.example/" },
						{ zone: "Pinned", url: "https://example.org/1" },
					])
					expect(previous.some((entry) => "history" in entry)).toBe(false)
					expect(savedTabs.read(readFileSync(join(root, savedTabs.name), "utf8"))).toMatchObject([
						{ zone: "Today" },
					])
				}),
			{ pins: 2 },
		))
	it("sends a bounded settings change with 1,000 pinned tabs and resyncs only the requesting view", () =>
		withBrowser(
			(browser, memory) =>
				Effect.gen(function* () {
					const messages = () =>
						memory.commands.flatMap((cmd) =>
							cmd.op === "message" && cmd.channel === Channel.state
								? [{ id: cmd.id, update: decode(cmd.payload) }]
								: [],
						)
					const view = memory.commands.find((cmd) => cmd.op === "ui")!
					// Wait for the restored document's title and loading status to reach both views.
					const settled = () => {
						const latest = new Map<number, BrowserSnapshot | undefined>()
						for (const { id, update } of messages())
							latest.set(id, applyBrowserUpdate(latest.get(id), update))
						return (
							latest.size === 2 &&
							[...latest.values()].every((item) => {
								const first = item?.state.tabs[0]
								return (
									item?.state.tabs.length === 1000 &&
									first?.title === "example.org" &&
									!first.loading &&
									!first.waking
								)
							})
						)
					}
					while (!settled()) yield* Effect.sleep(10)
					memory.commands.length = 0
					browser.runUserAction("ToggleSidebar", "Ui")
					while (messages().length < 2) yield* Effect.sleep(10)
					const sent = messages()
					expect(sent).toHaveLength(2)
					for (const { update } of sent) {
						expect(update).toMatchObject({
							_tag: "Changes",
							fields: { sidebarVisible: false },
							tabs: [],
						})
						expect(JSON.stringify(update).length).toBeLessThan(150)
					}
					memory.commands.length = 0
					memory.emit({ _tag: "Message", id: view.id, channel: Channel.ready, payload: null })
					while (!messages().length) yield* Effect.sleep(10)
					expect(messages().map((message) => message.id)).toEqual([view.id])
					const refreshed = messages()[0]!.update
					expect(refreshed._tag).toBe("Snapshot")
					expect(applyBrowserUpdate(undefined, refreshed)?.state).toEqual(browser.state())
				}),
			{ pins: 1000 },
		))
	it("clears the previous profile's sync status over a JSON transport", () =>
		withBrowser((browser, memory) =>
			Effect.sync(() => {
				const target = memory.commands.find((cmd) => cmd.op === "ui")!
				const page = browser.window.views().find((view) => view.page.id === target.id)!.page
				const publisher = makeUiUpdates()
				const state = browser.state()
				const sync = { connected: true, busy: false, lastSync: 123, problem: null }
				memory.commands.length = 0
				publisher.send([page], { ...state, sync })
				publisher.send([page], { ...state, sync: undefined })
				const sent = memory.commands.flatMap((cmd) =>
					cmd.op === "message" && cmd.channel === Channel.state
						? [decode(JSON.parse(JSON.stringify(cmd.payload)))]
						: [],
				)
				expect(sent).toHaveLength(2)
				const initial = applyBrowserUpdate(undefined, sent[0]!)
				expect(initial?.state.sync).toEqual(sync)
				const updated = applyBrowserUpdate(initial, sent[1]!)
				expect(updated?.revision).toBe(2)
				expect(updated?.state.sync).toBeUndefined()
			}),
		))
	it("replays batches of tab edits and rejects gaps or unknown ordered ids", () =>
		withBrowser((browser, memory) =>
			Effect.gen(function* () {
				const ui = memory.commands.find((cmd) => cmd.op === "ui")!

				const updates = () =>
					memory.commands.flatMap((cmd) =>
						cmd.op === "message" && cmd.id === ui.id && cmd.channel === Channel.state
							? [decode(cmd.payload)]
							: [],
					)
				while (!updates().length) yield* Effect.sleep(5)
				let current = updates().reduce<BrowserSnapshot | undefined>(applyBrowserUpdate, undefined)
				memory.commands.length = 0
				const added = browser.openTab("https://new.example/", true, "Today")
				const ready = () => {
					const row = updates()
						.reduce(applyBrowserUpdate, current)
						?.state.tabs.find((tab) => tab.id === added)
					return row?.title === "new.example" && !row.loading && !row.waking
				}
				while (!ready()) yield* Effect.sleep(5)
				const batch = updates()
				expect(batch.length).toBeGreaterThan(0)
				expect(applyBrowserUpdate(undefined, batch[0]!)).toBeUndefined()
				current = batch.reduce(applyBrowserUpdate, current)
				expect(current?.state).toEqual(browser.state())
				const before = current!
				memory.commands.length = 0
				const page = browser.contentsOf(added)!
				memory.emit({ _tag: "Title", id: page.id, title: "updated" })
				while (!updates().length) yield* Effect.sleep(5)
				const edit = updates()[0]!
				expect(edit).toMatchObject({ _tag: "Changes", tabs: [{ id: added, title: "updated" }] })
				expect(applyBrowserUpdate(before, { ...edit, revision: before.revision + 2 })).toBeUndefined()
				current = updates().reduce(applyBrowserUpdate, current)
				expect(current?.state).toEqual(browser.state())
				expect(
					applyBrowserUpdate(current, {
						_tag: "Changes",
						revision: current!.revision + 1,
						fields: {},
						tabs: [],
						order: [TabId.make("missing")],
					}),
				).toBeUndefined()
				memory.commands.length = 0
				browser.close(added)
				while (!updates().length) yield* Effect.sleep(5)
				expect(updates().reduce(applyBrowserUpdate, current)?.state).toEqual(browser.state())
			}),
		))
	it("keeps driven pages behind split panes and ignores late snapshot completion after reselection", () =>
		withBrowser((browser) =>
			Effect.gen(function* () {
				const a = browser.openTab("https://a.example/", true, "Today")
				const b = browser.openTab("https://b.example/", false, "Today")
				const c = browser.openTab("https://c.example/", false, "Today")
				const ids = [a, b, c].map((id) => browser.contentsOf(id)!.id)
				const visible = () =>
					browser.window
						.views()
						.map((view) => view.page.id)
						.filter((id) => ids.includes(id))
				browser.setAgent({ clients: 1, driving: [c] })
				browser.run(ShellCommand.cases.SplitWithTab.make({ id: b, side: "Right" }))
				yield* Effect.sleep(20)
				expect(visible()).toEqual([ids[2], ids[0], ids[1]])
				browser.select(c)
				browser.select(a)
				browser.setAgent({ clients: 0, driving: [] })
				yield* Effect.sleep(20)
				expect(visible()).toEqual([ids[0], ids[1]])
				browser.close(a)
				expect(browser.activeTabId()).toBe(b)
				expect(visible()).toEqual([ids[1]])
			}),
		))
	it("keeps the rest of a group visible when its first tab closes", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				const first = browser.openTab("https://a.example/", true, "Today")
				const second = browser.openTab("https://b.example/", false, "Today")
				const id = browser.createGroup("Reading", "Blue", [first, second])
				browser.close(first)
				expect(browser.state().groups).toMatchObject([{ id, tabs: [second] }])
				browser.close(second)
				expect(browser.state().groups).toEqual([])
			}),
		))
	it("keeps failed extension installs with the initiating profile", () =>
		withBrowser((browser) =>
			Effect.gen(function* () {
				const first = browser.state().activeProfileId
				browser.runUserAction("NewProfile", "Ui")
				while (browser.state().activeProfileId === first) yield* Effect.sleep(1)
				const second = browser.state().activeProfileId
				const id = "test-extension"
				// The portable engine always fails installation, without contacting the store.
				browser.run(ShellCommand.cases.InstallExtension.make({ id }))
				expect(browser.state().extensionInstall).toMatchObject({ _tag: "Failed", id })
				browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
				expect(browser.state().extensionInstall).toBeNull()
				browser.run(ShellCommand.cases.InstallExtension.make({ id: "another-extension" }))
				expect(browser.state().extensionInstall).toMatchObject({
					_tag: "Failed",
					id: "another-extension",
				})
				browser.run(ShellCommand.cases.SelectProfile.make({ id: second }))
				expect(browser.state().extensionInstall).toMatchObject({ _tag: "Failed", id })
			}),
		))
	it("queues work until ready, handles crashes, and never resurrects a closed page", () =>
		withBrowser((browser, memory, engine) =>
			Effect.gen(function* () {
				expect(browser.state().supportsExtensions).toBe(false)
				expect(engine.automation).toBeUndefined()
				memory.delayViews()
				const url = "https://first.example/"
				const id = browser.openTab(url, true, "Today")
				const page = browser.contentsOf(id)!
				expect(memory.commands.some((cmd) => cmd.id === page.id && cmd.op === "navigate")).toBe(false)
				memory.emit({ _tag: "Ready", id: page.id })
				yield* Effect.yieldNow
				expect(page.url()).toBe(url)
				memory.emit({ _tag: "Crash", id: page.id })
				yield* Effect.yieldNow
				expect(browser.state().tabs.find((t) => t.id === id)?.problem?._tag).toBe("Crashed")
				const late = browser.openTab("https://late.example/", true, "Today")
				const pending = browser.contentsOf(late)!
				browser.close(late)
				memory.emit({ _tag: "Ready", id: pending.id })
				expect(memory.commands.some((cmd) => cmd.id === pending.id && cmd.op === "navigate")).toBe(
					false,
				)
				expect(yield* Stream.runCollect(pending.events)).toEqual([PageEvent.Destroyed()])
			}),
		))
	it("fails queued queries when creation fails and drops a late acknowledgement", () =>
		withBrowser((browser, memory, engine) =>
			Effect.gen(function* () {
				memory.delayViews()
				const view = engine.createPageView(browser.session())
				const id = view.page.id
				view.page.load("https://pending.example/")
				const script = yield* Effect.forkChild(Effect.flip(view.page.run("1")).pipe(Effect.orDie))
				yield* Effect.yieldNow
				memory.emit({ _tag: "Failed", id, message: "Native view unavailable" })
				expect((yield* Effect.flip(view.ready).pipe(Effect.orDie))._tag).toBe("ViewFailed")
				expect((yield* Fiber.join(script))._tag).toBe("ScriptFailed")
				expect((yield* Effect.flip(view.page.capture).pipe(Effect.orDie))._tag).toBe("CaptureFailed")
				memory.emit({ _tag: "Ready", id })
				expect(
					memory.commands.some((command) => command.id === id && command.op === "navigate"),
				).toBe(false)
				expect(view.page.isLoading()).toBe(false)
				view.page.close()
			}),
		))
	it("keeps a visit for each push and traversal, editing only the replaced visit", () =>
		withBrowser((browser, memory) =>
			Effect.gen(function* () {
				const url = "https://example.test/"
				const tab = browser.openTab(url, true, "Today")
				const { id } = browser.contentsOf(tab)!
				yield* Effect.yieldNow
				const first = url + "first"
				const revised = url + "revised"
				memory.emit({ _tag: "InPage", id, url: first, change: "push" })
				memory.emit({ _tag: "InPage", id, url: first, change: "push" })
				memory.emit({ _tag: "InPage", id, url: revised, change: "replace" })
				memory.emit({ _tag: "InPage", id, url: first, change: { offset: -1 } })
				// The page updates its title synchronously. Yield to its queued event consumer
				// before inspecting the independent shell journal.
				memory.emit({ _tag: "Title", id, title: "Back at first" })
				yield* Effect.yieldNow
				browser.runUserAction("ShowHistory", "Ui")
				browser.run({
					_tag: "QueryVisits",
					profile: browser.state().activeProfileId,
					request: 1,
					filter: { text: "", from: null, until: null, includeHidden: true, offset: 0 },
				})
				while (
					!memory.commands.some((cmd) => cmd.op === "message" && cmd.channel === Channel.visitPage)
				)
					yield* Effect.sleep(1)
				const visits = memory.commands.flatMap((cmd) =>
					cmd.op === "message" && cmd.channel === Channel.visitPage
						? Schema.decodeUnknownSync(VisitPage)(cmd.payload).rows
						: [],
				)
				expect(visits.map((visit) => visit.url)).toEqual([first, revised, first, url])
			}),
		))
	it("isolates untrusted messages and restores history in a fresh view", () =>
		withBrowser((browser, memory, engine) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://first.example/", true, "Today")
				const page = browser.contentsOf(id)!
				yield* Effect.yieldNow
				memory.emit({
					_tag: "Message",
					id: page.id,
					channel: Channel.command,
					payload: { _tag: "RemoveTab", id },
				})
				yield* page.loadAndWait("https://second.example/")
				expect(browser.contentsOf(id)).toBe(page)
				const saved = page.history()
				browser.close(id)
				const replacement = engine.createPageView(browser.session())
				replacement.page.restore(saved)
				yield* Effect.yieldNow
				expect(replacement.page.url()).toBe("https://second.example/")
				replacement.page.goBack()
				yield* Effect.yieldNow
				expect(replacement.page.url()).toBe("https://first.example/")
				expect(replacement.page.canGoForward()).toBe(true)
			}),
		))
	it("releases the private session and its pages on every retirement", () =>
		withBrowser((browser, memory) =>
			Effect.gen(function* () {
				const original = browser.session()
				for (let n = 0; n < 3; n++) {
					browser.runUserAction("NewPrivateProfile", "Ui")
					while (!browser.privateOnScreen()) yield* Effect.sleep(1)
					const session = browser.session()
					expect(session.profile).not.toBe(original.profile)
					const id = browser.openTab("https://private.example/", true, "Today")
					expect(browser.contentsOf(id)).toBeUndefined()
					const page = memory.commands.find(
						(cmd) => cmd.op === "create" && cmd.profile === session.profile,
					)!
					browser.runUserAction("ClosePrivateProfile", "Ui")
					while (
						!memory.commands.some((cmd) => cmd.op === "retire" && cmd.profile === session.profile)
					)
						yield* Effect.sleep(1)
					expect(memory.live.has(page.id)).toBe(false)
					expect(browser.session()).toBe(original)
				}
			}),
		))
})

it("closes a stuck page only once its unload deadline expires", () => {
	const runtime = memoryBrowser().pipe(
		Layer.updateService(Engine, (engine) => ({
			...engine,
			createPageView: (session) => {
				const view = engine.createPageView(session)
				return {
					...view,
					page: {
						...view.page,
						close: (askFirst) => {
							if (!askFirst) view.page.close()
						},
					},
				}
			},
		})),
		Layer.provideMerge(TestClock.layer()),
	)
	return withBrowser(
		(browser) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://stuck.example/", true, "Today")
				const page = browser.contentsOf(id)!
				browser.run(ShellCommand.cases.CloseTab.make({ id }))
				yield* TestClock.adjust(999)
				expect(page.isDestroyed()).toBe(false)
				expect(browser.activeTabId()).toBe(id)
				yield* TestClock.adjust(1)
				expect(page.isDestroyed()).toBe(true)
				expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(false)
			}),
		{ runtime },
	)
})
