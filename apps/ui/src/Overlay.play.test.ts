import { PromptId, SignInId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { mountOverlay as mount, runPlay as run } from "./test-play.ts"
import { testBrowser } from "./test-shell.ts"

const button = (name: string) => HtmlLocator.role("button", { name })

it("opts into and out of beta updates from About", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const state = { ...testBrowser, overlay: { _tag: "Settings", section: "About" } as const }
			yield* shell.state(state)
			const toggle = HtmlLocator.role("switch", { name: "Beta updates" })
			yield* play.click(toggle)
			expect(shell.sent).toEqual([{ _tag: "SetBetaUpdates", enabled: true }])
			yield* shell.state({ ...state, betaUpdates: true })
			yield* play.click(toggle)
			expect(shell.sent[1]).toEqual({ _tag: "SetBetaUpdates", enabled: false })
		}),
	))

it("keeps a failed report editable and sends only on explicit retry", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const sheet = { _tag: "Feedback", sending: false, failed: false } as const
			yield* shell.state({ ...testBrowser, overlay: sheet })
			const title = Locator.attr("aria-label", "Title")
			yield* play.type(title, "Crash on launch")
			yield* play.click(button("Send Report"))
			yield* shell.state({ ...testBrowser, overlay: { ...sheet, sending: true } })
			yield* play.expect(button("Sending…")).toExist()
			yield* shell.state({ ...testBrowser, overlay: { ...sheet, failed: true } })
			yield* play.expect(HtmlLocator.role("alert")).toExist()
			yield* play.expect(title).toHaveValue("Crash on launch")
			expect(shell.sent).toHaveLength(1)
			yield* play.click(button("Try Again"))
			const report = {
				_tag: "SubmitFeedback",
				kind: "Bug",
				title: "Crash on launch",
				details: "",
				screenshot: true,
				diagnostics: true,
			}
			expect(shell.sent).toEqual([report, report])
		}),
	))

it("opens a URL from the palette with Enter", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state({ ...testBrowser, overlay: { _tag: "Palette", mode: "NewTab" } })
			const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })
			yield* play.type(field, "https://example.org/")
			yield* play.keydown(field, "Enter")
			expect(shell.sent).toEqual([{ _tag: "OpenTab", input: "https://example.org/" }])
		}),
	))

it("renders incoming history and chooses a result by keyboard", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state({ ...testBrowser, overlay: { _tag: "Palette", mode: "NewTab" } })
			const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })
			yield* play.type(field, "documentation")
			yield* shell.history([
				{
					url: "https://example.org/docs",
					title: "Documentation guide",
					visits: 2,
					lastVisit: 10,
					favicon: null,
				},
			])
			yield* play.expect(Locator.text("Documentation guide")).toExist()
			yield* play.keydown(field, "ArrowDown")
			yield* play.keydown(field, "Enter")
			expect(shell.sent).toEqual([{ _tag: "OpenTab", input: "https://example.org/docs" }])
		}),
	))

it("displays find results, searches backwards, then dismisses", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const find = { _tag: "Find", request: 1, searched: false, matches: 0, active: 0 } as const
			yield* shell.state({ ...testBrowser, overlay: find })
			yield* play.type(Locator.attr("aria-label", "Find in page"), "Bark")
			yield* shell.state({
				...testBrowser,
				overlay: { ...find, searched: true, matches: 3, active: 2 },
			})
			yield* play.expect(Locator.text("2 of 3")).toExist()
			yield* play.click(button("Previous Match"))
			yield* play.click(button("Done"))
			expect(shell.sent).toEqual([
				{ _tag: "FindInPage", text: "Bark", forward: true },
				{ _tag: "FindInPage", text: "Bark", forward: false },
				{ _tag: "CloseOverlay" },
			])
		}),
	))

it("changes the archive retention interval", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state({ ...testBrowser, overlay: { _tag: "Archive" } })
			yield* play.click(HtmlLocator.role("radio", { name: "7 days" }))
			expect(shell.sent).toEqual([{ _tag: "SetArchiveAfter", after: "7Days" }])
		}),
	))

it("opens the downloads folder from the empty list", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state({
				...testBrowser,
				overlay: { _tag: "Downloads", anchor: null, expanded: true },
			})
			yield* play.expect(Locator.text("Nothing downloaded yet")).toExist()
			yield* play.click(button("Open Folder"))
			expect(shell.sent).toEqual([{ _tag: "OpenDownloadsFolder" }])
		}),
	))

it("dismisses a shortcut search with Escape and ignores a stale exit after reopening", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const state = { ...testBrowser, overlay: { _tag: "Shortcuts" } as const }
			yield* shell.state(state)
			const field = Locator.attr("aria-label", "Search shortcuts")
			yield* play.type(field, "zzznosuchshortcut")
			yield* play.expect(Locator.text("No matching shortcuts. Try a different action name.")).toExist()
			yield* play.keydown("document", "Escape")
			yield* shell.state(testBrowser)
			yield* TestHost.settle
			yield* shell.state(state)
			yield* TestHost.settle
			yield* TestClock.adjust("1 second")
			yield* play.expect(field).toExist()
			expect(shell.sent).toEqual([{ _tag: "CloseOverlay" }])
			yield* shell.state(testBrowser)
			yield* TestHost.settle
			yield* TestClock.adjust("1 second")
			yield* TestHost.settle
			expect(shell.sent).toEqual([{ _tag: "CloseOverlay" }, { _tag: "FinishedOverlayExit" }])
		}),
	))

it("starts the permission delay again when a new origin replaces the prompt", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const ask = (origin: string) =>
				shell.state({
					...testBrowser,
					overlay: { _tag: "PermissionPrompt" },
					prompt: {
						id: PromptId.make(origin),
						origin,
						permissions: ["Camera"],
						embedder: null,
						link: null,
					},
				})
			const allow = button("Allow Once")
			yield* ask("https://first.example")
			yield* play.expect(allow).toHaveAttribute("disabled")
			yield* TestClock.adjust(400)
			yield* ask("https://second.example")
			yield* TestHost.settle
			yield* TestClock.adjust(100)
			yield* play.expect(allow).toHaveAttribute("disabled")
			yield* TestClock.adjust(400)
			yield* play.click(allow)
			expect(shell.sent).toEqual([
				{ _tag: "AnswerPermissionPrompt", id: "https://second.example", answer: "AllowOnce" },
			])
		}),
	))

it("clears sign-in fields when the request changes and cancels only the current request", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const ask = (host: string) =>
				shell.state({
					...testBrowser,
					overlay: { _tag: "SignIn" },
					signIn: { id: SignInId.make(host), host, realm: "", proxy: false },
				})
			const username = Locator.attr("aria-label", "Username")
			const password = Locator.attr("aria-label", "Password")
			yield* ask("first.example")
			yield* play.type(username, "test")
			yield* play.type(password, "example")
			yield* ask("second.example")
			yield* play.expect(username).toHaveValue("")
			yield* play.expect(password).toHaveValue("")
			yield* play.click(button("Cancel"))
			expect(shell.sent).toEqual([{ _tag: "AnswerSignIn", id: "second.example", credentials: null }])
		}),
	))

it("routes a sync join through dedicated IPC without recording a passphrase in shell commands", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state({
				...testBrowser,
				overlay: { _tag: "Settings", section: "Profiles" },
				sync: { connected: false, busy: false, lastSync: null, problem: null },
			})
			yield* play.click(button("Join existing sync"))
			yield* play.type(Locator.attr("aria-label", "Sync passphrase"), "only a test phrase")
			yield* play.click(button("Choose folder…"))
			expect(shell.operations).toEqual(["Join"])
			expect(shell.sent).toEqual([])
			yield* play.expect(Locator.attr("aria-label", "Sync passphrase")).toBeAbsent()
		}),
	))

it("wraps to the last item in the plus menu and selects it", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state({
				...testBrowser,
				overlay: { _tag: "NewMenu", anchor: { x: 10, y: 100, width: 20, height: 20 } },
			})
			yield* play.keydown("document", "ArrowUp")
			yield* play.keydown("document", "Enter")
			expect(shell.sent).toEqual([{ _tag: "RunAction", id: "NewTab" }])
		}),
	))

it("retries an Arc scan and hides an ongoing import without cancelling it", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const overlay = { _tag: "ArcImport" } as const
			yield* shell.state({
				...testBrowser,
				overlay,
				arcImport: { _tag: "Failed", reason: "Missing sidebar" },
			})
			yield* play.click(button("Try Again"))
			expect(shell.sent).toEqual([{ _tag: "OpenArcImport" }])
			yield* shell.state({
				...testBrowser,
				overlay,
				arcImport: { _tag: "Importing", step: "Tabs", finished: 1, total: 2 },
			})
			yield* play.click(button("Hide"))
			expect(shell.sent).toEqual([{ _tag: "OpenArcImport" }, { _tag: "CloseOverlay" }])
		}),
	))

it("imports only the selected Chrome data and shows partial failures", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const overlay = { _tag: "ChromiumImport" } as const
			yield* shell.state({
				...testBrowser,
				overlay,
				chromiumImport: {
					_tag: "Ready",
					profiles: [
						{
							id: "work",
							name: "Work",
							browser: "Chrome",
							bookmarks: 3,
							bookmarksProblem: null,
							history: true,
						},
					],
				},
			})
			yield* play.click(HtmlLocator.role("button", { name: /^History/ }))
			yield* play.click(button("Import 3 Bookmarks"))
			expect(shell.sent).toEqual([
				{
					_tag: "ImportFromChromium",
					selection: { profileId: "work", bookmarks: true, history: false },
				},
			])
			yield* shell.state({
				...testBrowser,
				overlay,
				chromiumImport: {
					_tag: "Done",
					browser: "Chrome",
					pinned: 2,
					skipped: 0,
					history: 0,
					problems: ["One bookmark was unreadable"],
				},
			})
			yield* play.expect(Locator.text("One bookmark was unreadable")).toExist()
			yield* play.click(button("Done"))
			expect(shell.sent.at(-1)).toEqual({ _tag: "CloseOverlay" })
		}),
	))

it("retires the old zoom readout without swallowing a newer toast or painting over a menu", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			for (const zoom of [90, 100, 110, 90]) {
				yield* shell.state({ ...testBrowser, toast: { id: 1, kind: "Zoomed", zoom } })
				yield* play.expect(Locator.attr("aria-label", `Zoom ${zoom}%`)).toExist()
			}
			yield* shell.state(testBrowser)
			yield* TestHost.settle
			yield* TestClock.adjust(80)
			const label = Locator.text("Copied Current URL")
			yield* shell.state({ ...testBrowser, toast: { id: 2, kind: "CopiedUrl" } })
			yield* play.expect(label).toExist()
			yield* TestClock.adjust(200)
			yield* play.expect(label).toExist()
			yield* shell.state({ ...testBrowser, overlay: { _tag: "Settings", section: "About" } })
			yield* play.expect(label).toBeAbsent()
			yield* play.expect(button("Close")).toExist()
		}),
	))

it("resets the plus menu's keyboard selection and retires its previous exit on reopen", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const state = {
				...testBrowser,
				overlay: { _tag: "NewMenu" as const, anchor: { x: 20, y: 420, width: 28, height: 28 } },
			}
			yield* shell.state(state)
			yield* play.keydown("document", "ArrowUp")
			yield* shell.state(testBrowser)
			yield* TestHost.settle
			const menu = HtmlLocator.role("menu", { name: "New" })
			yield* play.expect(menu).toHaveAttribute("inert")
			yield* TestClock.adjust(60)
			yield* shell.state(state)
			yield* play.keydown("document", "Enter")
			yield* TestClock.adjust(200)
			yield* play.expect(menu).toExist()
			expect(shell.sent).toEqual([])
			yield* play.keydown("document", "ArrowUp")
			yield* play.keydown("document", "Enter")
			expect(shell.sent).toEqual([{ _tag: "RunAction", id: "NewTab" }])
		}),
	))

it("keeps Find's query on a new request and steps both ways from the keyboard", () =>
	run(
		Effect.gen(function* () {
			const { shell, play } = yield* mount
			const find = { _tag: "Find", request: 1, searched: false, matches: 0, active: 0 } as const
			const field = Locator.attr("aria-label", "Find in page")
			yield* shell.state({ ...testBrowser, overlay: find })
			yield* play.expect(button("Next Match")).toHaveAttribute("disabled")
			yield* play.type(field, "Bark")
			yield* play.keydown(field, "Enter", { shift: true })
			yield* play.keydown(field, "Enter")
			yield* shell.state({ ...testBrowser, overlay: { ...find, request: 2 } })
			yield* play.expect(field).toHaveValue("Bark")
			expect(shell.sent).toEqual(
				[true, false, true, true].map((forward) => ({ _tag: "FindInPage", text: "Bark", forward })),
			)
		}),
	))

it("submits a proxy sign-in only when Enter finishes outside text composition", () =>
	run(
		Effect.gen(function* () {
			const { shell, play } = yield* mount
			const id = SignInId.make("proxy")
			yield* shell.state({
				...testBrowser,
				overlay: { _tag: "SignIn" },
				signIn: { id, host: "proxy.example", realm: "Workspace", proxy: true },
			})
			yield* play.expect(Locator.text("“Workspace”")).toExist()
			const password = Locator.attr("aria-label", "Password")
			yield* play.type(Locator.attr("aria-label", "Username"), "reader")
			yield* play.type(password, "example")
			yield* play.keydown(password, "Enter", { composing: true })
			yield* play.expectIgnored()
			expect(shell.sent).toEqual([])
			yield* play.keydown(password, "Enter")
			expect(shell.sent).toEqual([
				{ _tag: "AnswerSignIn", id, credentials: { username: "reader", password: "example" } },
			])
		}),
	))

it("updates open shortcut rows for alternatives and explicit unbinds", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const state = { ...testBrowser, overlay: { _tag: "Shortcuts" } as const }
			yield* shell.state(state)
			const keys = (label: string) => Locator.attr("aria-label", label)
			yield* play.expect(keys("⇧⌘C")).toExist()
			yield* shell.state({ ...state, shortcuts: { CopyUrl: ["⌃⌘C", "⌥⌘C"], NewFolder: [] } })
			yield* play.expect(keys("⇧⌘C")).toBeAbsent()
			yield* play.expect(keys("⌃⌘C")).toExist()
			yield* play.expect(keys("⌥⌘C")).toExist()
			yield* play.expect(Locator.text("New Folder")).toBeAbsent()
			yield* play.type(keys("Search shortcuts"), "copy url")
			yield* play.expect(keys("⌥⌘C")).toExist()
			yield* play.expect(keys("⌘T")).toBeAbsent()
		}),
	))

it("uses the primary remap in the plus menu and reports every binding to assistive technology", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state({
				...testBrowser,
				shortcuts: { NewFolder: [], NewTab: ["⇧⌘↓", "⌃⇥"] },
				overlay: { _tag: "NewMenu", anchor: { x: 10, y: 100, width: 20, height: 20 } },
			})
			yield* play.expect(HtmlLocator.role("menuitem", { name: "New Folder" })).toExist()
			const remapped = Locator.attr("aria-keyshortcuts", "Shift+Meta+ArrowDown Control+Tab")
			yield* play.expect(remapped).toExist()
			yield* play.expect(Locator.text("↓")).toExist()
			yield* play.expect(Locator.text("⇥")).toBeAbsent()
			yield* play.click(remapped)
			expect(shell.sent).toEqual([{ _tag: "RunAction", id: "NewTab" }])
		}),
	))

it("removes a command palette shortcut chip when an action is unbound", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const state = { ...testBrowser, overlay: { _tag: "Palette", mode: "NewTab" } as const }
			yield* shell.state({ ...state, shortcuts: { NewFolder: ["⌃⌘N", "⌥⌘N"] } })
			yield* play.type(Locator.attr("aria-label", "Search or enter URL"), "New Folder")
			yield* play.expect(Locator.attr("aria-label", "⌃⌘N")).toExist()
			yield* play.expect(Locator.attr("aria-label", "⌥⌘N")).toBeAbsent()
			yield* shell.state({ ...state, shortcuts: { NewFolder: [] } })
			yield* play.expect(Locator.text("New Folder")).toExist()
			yield* play.expect(Locator.attr("aria-label", "⌃⌘N")).toBeAbsent()
			yield* play.expect(Locator.attr("aria-label", "⌥⌘N")).toBeAbsent()
		}),
	))
