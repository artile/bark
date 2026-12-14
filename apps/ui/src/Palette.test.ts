/**
 * Typing into the palette, fuzzed: whatever is typed or deleted, and whatever the history completes it
 * to, the field stays the one element that has focus and shows exactly what was typed. A completion that
 * appears or goes mid-typing once replaced the field, which lost focus and took no more keys.
 */
import {
	type BrowserState,
	DEFAULT_PROFILE_ID,
	DEFAULT_THEME_ID,
	type History,
	type Tab,
	TabId,
} from "@bark/protocol"
import { Html } from "@effect/ui/html"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Arbitrary, Effect, Layer, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { WaitForExit } from "./overlay-exit.ts"
import { PaletteNoDeps } from "./Palette.ts"
import { SendShellCommand } from "./SendShellCommand.ts"
import { TestHtmlHost as StaticHtmlHost, TestShell, testShell, testBrowser } from "./test-shell.ts"

const tab = (id: string, title: string, url: string): Tab => ({
	id: TabId.make(id),
	url,
	title,
	zone: "Today",
	folder: null,
	favicon: null,
	tint: null,
	color: null,
	loading: false,
	canGoBack: false,
	canGoForward: false,
	audible: false,
	muted: false,
	problem: null,
	waking: false,
	asleep: false,
	snapshot: null,
	certificateError: false,
	name: null,
})

const tabs = [tab("1", "Effect UI", "https://github.com/Effect-TS/ui"), tab("2", "Arc", "https://arc.net/")]

const browser: BrowserState = {
	...testBrowser,
	profiles: [
		{
			id: DEFAULT_PROFILE_ID,
			name: "Personal",
			themeId: DEFAULT_THEME_ID,
			icon: { _tag: "Glyph", name: "home" },
			tabs,
			activeTabId: TabId.make("1"),
			private: false,
		},
	],
	activeProfileId: DEFAULT_PROFILE_ID,
	tabs,
	activeTabId: TabId.make("1"),
	overlay: { _tag: "Palette", mode: "NewTab" },
}

/**
 * Sites whose names share their first letters, so typed text often completes, the completion changes as
 * it is typed, and it goes when the text stops matching.
 */
const SITES = [
	"github.com",
	"gitlab.com",
	"gist.github.com",
	"google.com",
	"news.ycombinator.com",
	"arc.net",
	"example.com",
]
const PATHS = ["", "/", "/a", "/abc", "/Effect-TS/ui", "/search?q=x"]

const HistoryEntryInput = Schema.Struct({
	site: Schema.Literals(SITES),
	path: Schema.Literals(PATHS),
	www: Schema.Boolean,
	visits: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
	lastVisit: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
})

/** The keys typed: the sites' own letters, so completions keep matching, and some that end them. */
const KEYS = Array.from(new Set([...SITES.join(""), ..."/ .?=-AGX"]))

/** One edit to the field: a key typed at the end, a character deleted, or the whole field cleared. */
const Edit = Schema.Union([
	Schema.Struct({ _tag: Schema.tag("Type"), key: Schema.Literals(KEYS) }),
	Schema.Struct({ _tag: Schema.tag("Delete") }),
	Schema.Struct({ _tag: Schema.tag("Clear") }),
])
type Edit = typeof Edit.Type

const Case = Schema.Struct({
	history: Schema.Array(HistoryEntryInput).check(Schema.isMaxLength(12)),
	edits: Schema.Array(Edit).check(Schema.isMinLength(1), Schema.isMaxLength(40)),
})
type Case = typeof Case.Type

const historyOf = (input: Case["history"]): History =>
	input.map(({ site, path, www, visits, lastVisit }) => ({
		url: `https://${www ? "www." : ""}${site}${path}`,
		title: site,
		favicon: null,
		lastVisit,
		visits,
	}))

const apply = (value: string, edit: Edit) =>
	Schema.is(Edit.members[0])(edit)
		? { value: value + edit.key, inputType: "insertText" }
		: Schema.is(Edit.members[1])(edit)
			? { value: value.slice(0, -1), inputType: "deleteContentBackward" }
			: { value: "", inputType: "deleteContentBackward" }

const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })

/**
 * Opens the palette on the history, types the edits into its field as a browser would, and fails at the
 * first edit after which the field is no longer the element it opened with or doesn't show what was typed.
 */
const typeInto = ({ history, edits }: Case) => {
	// The element the palette last focused, as a browser would keep it: a field that is replaced loses it.
	let focused: unknown = undefined
	const TestHtmlHost = Layer.succeed(
		Html.Host,
		Html.Host.of({
			focus: (element) => {
				focused = element
			},
			blur: () => {
				focused = undefined
			},
			scrollIntoView: () => undefined,
			measure: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }),
			select: () => undefined,
			requestSubmit: () => false,
			showPicker: () => false,
		}),
	)
	return Effect.gen(function* () {
		const root = yield* TestHost.mount(PaletteNoDeps, {})
		yield* TestHost.settle
		root.send({ _tag: "ChangedHistory", history: historyOf(history) })
		root.send({ _tag: "ChangedBrowserState", state: browser })
		yield* TestHost.settle
		const input = root.get(field)
		if (focused !== input) return yield* Effect.fail("opening the palette didn't focus its field")
		let typed = ""
		for (const [at, edit] of edits.entries()) {
			const next = apply(typed, edit)
			typed = next.value
			// The user edits the field, then the browser tells the palette.
			if (input._tag === "Element") input.props.value = typed
			Locator.fire(input, "input", { ...next, composing: false, checked: false, files: [] })
			yield* TestHost.settle
			const now = root.get(field)
			if (now !== input) {
				return yield* Effect.fail(`edit ${at} (${JSON.stringify(edit)}) replaced the field`)
			}
			const shown = now._tag === "Element" ? now.props.value : undefined
			if (shown !== typed || root.model()?.query !== typed) {
				return yield* Effect.fail(
					`edit ${at} (${JSON.stringify(edit)}) left ${JSON.stringify(shown)}, not ${JSON.stringify(typed)}`,
				)
			}
		}
		return true
	}).pipe(
		Effect.scoped,
		Effect.provide(
			Layer.mergeAll(TestHost.layer(), TestHtmlHost, WaitForExit.layer, SendShellCommand.layer).pipe(
				Layer.provideMerge(testShell()),
			),
		),
	)
}

const check = (cases: Arbitrary.Arbitrary<Case>, options: Arbitrary.CheckOptions) =>
	Effect.runPromise(Arbitrary.checkEffect(cases, typeInto, options)).then((result) => {
		expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
	})

describe("Palette typing", () => {
	it("keeps the field as a completion appears, changes and goes", () =>
		check(
			Arbitrary.Constant<Case>({
				history: [{ site: "github.com", path: "/", www: false, visits: 3, lastVisit: 1 }],
				edits: [
					{ _tag: "Type", key: "g" },
					{ _tag: "Type", key: "i" },
					{ _tag: "Type", key: "t" },
					{ _tag: "Type", key: "X" },
					{ _tag: "Delete" },
					{ _tag: "Type", key: "h" },
				],
			}),
			{ runs: 1 },
		))

	it(
		"keeps the field and the typed text through any edits, whatever the history completes",
		() => check(Arbitrary.schema(Case), { runs: 300, size: 40 }),
		60_000,
	)
})

const shortcut = { keyword: "c", name: "Example AI", template: "https://example.org/search?q=%s&mode=ai" }
const recentSearches = [
	"https://example.org/search?q=wrong+mode",
	"https://example.org/other?q=wrong+path&mode=ai",
	"https://example.org.evil.test/search?q=wrong+site&mode=ai",
	"https://example.org/search?q=First&mode=ai",
	"https://example.org/search?q=first&mode=ai&utm_source=news",
	"https://example.org/search?mode=ai&q=Second+%26+third",
].map((url, i) => ({ url, title: "Page title", favicon: null, lastVisit: 10 - i }))

const openSearch = (state: BrowserState, history: History) =>
	Effect.gen(function* () {
		const shell = yield* TestShell
		const play = yield* HtmlPlay.make(PaletteNoDeps, {})
		yield* shell.state(state)
		yield* TestHost.settle
		yield* shell.history(history)
		yield* TestHost.settle
		return { play, shell }
	})

const openSiteSearch = openSearch({ ...browser, siteSearches: [shortcut] }, recentSearches)

const runSiteSearch = <E>(program: Effect.Effect<void, E, Effect.Services<typeof openSiteSearch>>) =>
	program.pipe(
		Effect.scoped,
		Effect.provide(
			Layer.mergeAll(TestHost.layer(), StaticHtmlHost, WaitForExit.layer, SendShellCommand.layer).pipe(
				Layer.provideMerge(testShell()),
			),
		),
		Effect.runPromise,
	)

describe("Site Search", () => {
	it("keeps the query blank on Space and lets arrows and Enter choose only this provider’s recent searches", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSiteSearch
				yield* play.type(field, "c ")
				yield* play.expect(field).toHaveValue("")
				yield* play.expect(Locator.text("First")).toExist()
				yield* play.expect(Locator.text("Second & third")).toExist()
				yield* play.expect(Locator.text("wrong mode")).toBeAbsent()
				yield* play.expect(Locator.text("wrong path")).toBeAbsent()
				yield* play.expect(Locator.text("wrong site")).toBeAbsent()
				yield* play.keydown(field, "ArrowDown")
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([
					{ _tag: "OpenTab", input: "https://example.org/search?q=Second%20%26%20third&mode=ai" },
				])
			}),
		))

	it("activates on Tab, filters by prefix, and puts the user’s input first", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSiteSearch
				yield* play.type(field, "c")
				yield* play.keydown(field, "Tab")
				yield* play.expect(Locator.text("Example AI")).toExist()
				yield* play.type(field, "Sec")
				yield* play.expect(Locator.text("First")).toBeAbsent()
				yield* play.expect(Locator.text("Second & third")).toExist()
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([
					{ _tag: "OpenTab", input: "https://example.org/search?q=Sec&mode=ai" },
				])
			}),
		))

	it("does not submit empty queries or suggest history while private, and Backspace clears the pill", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSiteSearch
				yield* shell.state({
					...browser,
					siteSearches: [shortcut],
					profiles: browser.profiles.map((p) => ({ ...p, private: true })),
				})
				yield* play.type(field, "c ")
				yield* play.expect(field).toHaveAttribute("aria-expanded", "false")
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([])
				yield* play.keydown(field, "Backspace")
				yield* play.expect(Locator.text("Example AI")).toBeAbsent()
				yield* play.expect(field).toHaveValue("")
			}),
		))
})

const localBrowser: BrowserState = {
	...browser,
	siteSearches: [
		{ keyword: "@history", name: "History", template: "chrome://history/?q=%s" },
		{ keyword: "@історія", name: "Історія", template: "chrome://history/?q=%s" },
		{ keyword: "@bookmarks", name: "Bookmarks", template: "chrome://bookmarks/?q=%s" },
		{ keyword: "@закладки", name: "Закладки", template: "chrome://bookmarks/?q=%s" },
	],
	tabs: [
		...tabs,
		{ ...tab("3", "Project board", "https://work.test/"), zone: "Pinned", name: "Команда" },
		{ ...tab("4", "Inbox", "https://mail.test/"), zone: "Favorite", favicon: "bark-icon://mail" },
	],
}
const visits: History = [
	{ url: "https://other.test/", title: "Other", favicon: null, lastVisit: 2 },
	{ url: "https://docs.test/", title: "Довідка", favicon: "https://docs.test/icon", lastVisit: 1 },
]

describe("Local Site Search", () => {
	it("filters recent visits by title or URL and opens the selected address without fetching icons", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSearch(localBrowser, visits)
				const input = play.root.get(field)
				yield* play.type(field, "@історія ДОВІД")
				yield* play.expect(field).toHaveValue("ДОВІД")
				yield* play.expect(Locator.text("Історія")).toExist()
				yield* play.expect(Locator.text("Довідка")).toExist()
				yield* play.expect(Locator.text("Other")).toBeAbsent()
				yield* play.expect(Locator.tag("img")).toBeAbsent()
				yield* play.expect(Locator.text("View Full History")).toExist()
				yield* play.type(field, "docs.test")
				expect(play.root.get(field)).toBe(input)
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([{ _tag: "OpenTab", input: "https://docs.test/" }])
			}),
		))

	it("offers the local journal when no recent visit matches", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSearch(localBrowser, visits)
				yield* play.type(field, "@history older visit")
				yield* play.expect(field).toHaveAttribute("aria-activedescendant", "palette-result-0")
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([{ _tag: "RunAction", id: "ShowHistory" }])
			}),
		))

	it("keeps the journal reachable after recent matches and skips non-address history data", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSearch(localBrowser, [
					{ url: "not an address", title: "Bad entry", favicon: null, lastVisit: 3 },
					...visits,
				])
				yield* play.type(field, "@history ")
				yield* play.expect(Locator.text("Bad entry")).toBeAbsent()
				yield* play.keydown(field, "ArrowUp")
				yield* play.expect(field).toHaveAttribute("aria-activedescendant", "palette-result-2")
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([{ _tag: "RunAction", id: "ShowHistory" }])
			}),
		))

	it("hides both cached visits and the journal in Private and never submits the query", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSearch(
					{ ...localBrowser, profiles: browser.profiles.map((p) => ({ ...p, private: true })) },
					visits,
				)
				yield* play.type(field, "@history docs")
				yield* play
					.expect(HtmlLocator.role("status"))
					.toHaveText("History is unavailable in Private.")
				yield* play.expect(field).toHaveAttribute("aria-expanded", "false")
				yield* play.expect(HtmlLocator.role("option")).toBeAbsent()
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([])
			}),
		))

	it("lists only saved tabs and selects a Favorite by URL or a renamed pin by name", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSearch(localBrowser, visits)
				yield* play.type(field, "@закладки")
				yield* play.keydown(field, "Tab")
				yield* play.expect(Locator.text("Закладки")).toExist()
				yield* play.expect(Locator.text("Команда")).toExist()
				yield* play.expect(Locator.text("Inbox")).toExist()
				yield* play.expect(Locator.text("Arc")).toBeAbsent()
				yield* play.expect(Locator.text("Other")).toBeAbsent()
				yield* play.expect(Locator.tag("img")).toBeAbsent()
				yield* play.type(field, "MAIL.test")
				yield* play.keydown(field, "Enter")
				yield* play.type(field, "команд")
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([
					{ _tag: "SelectTab", id: TabId.make("4") },
					{ _tag: "SelectTab", id: TabId.make("3") },
				])
			}),
		))

	it("keeps an empty bookmark search editable and ignores Enter until a saved tab matches", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSearch(localBrowser, visits)
				const input = play.root.get(field)
				yield* play.type(field, "@bookmarks arc.net")
				yield* play.expect(HtmlLocator.role("status")).toHaveText("No matching bookmarks.")
				yield* play.expect(field).toHaveAttribute("aria-expanded", "false")
				yield* play.keydown(field, "ArrowDown")
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([])
				yield* play.type(field, "Project")
				expect(play.root.get(field)).toBe(input)
				yield* play.expect(field).toHaveAttribute("aria-expanded", "true")
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([{ _tag: "SelectTab", id: TabId.make("3") }])
			}),
		))

	it("uses the exact template even when a web shortcut has the same keyword", () =>
		runSiteSearch(
			Effect.gen(function* () {
				const { play, shell } = yield* openSearch(
					{ ...browser, siteSearches: [{ ...shortcut, keyword: "@history" }] },
					visits,
				)
				yield* play.type(field, "@history docs")
				yield* play.keydown(field, "Enter")
				expect(shell.sent).toEqual([
					{ _tag: "OpenTab", input: "https://example.org/search?q=docs&mode=ai" },
				])
			}),
		))
})

it("links the info button to shortcuts and Contact the Team to the feedback form without submitting", () =>
	runSiteSearch(
		Effect.gen(function* () {
			const { play, shell } = yield* openSiteSearch
			yield* play.expect(Locator.text("Open Tabs")).toBeAbsent()
			yield* play.expect(Locator.text("Suggestions")).toBeAbsent()
			yield* play.click(HtmlLocator.role("button", { name: "Keyboard Shortcuts" }))
			yield* play.click(HtmlLocator.role("option", { name: "Contact the Team" }))
			expect(shell.sent).toEqual([
				{ _tag: "RunAction", id: "ShowShortcuts" },
				{ _tag: "RunAction", id: "SendFeedback" },
			])
		}),
	))
