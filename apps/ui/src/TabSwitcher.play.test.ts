import { type BrowserState, DEFAULT_THEME_ID, ProfileId, type Tab, TabId } from "@bark/protocol"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { Overlay } from "./Overlay.ts"
import { TAB_SWITCHER_EXIT_MS } from "./overlay-exit.ts"
import { overlayHost } from "./test-overlay.ts"
import { TestShell, testBrowser, testShell } from "./test-shell.ts"

const tab = (title: string, snapshot: string | null = null): Tab => ({
	id: TabId.make(title),
	url: `https://${title}.example/`,
	title,
	snapshot,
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
	certificateError: false,
	name: null,
})
const current = tab("Current")
const previous = tab("Previous", "bark-snapshot://sample/1")
const other = tab("Work")
const hidden = tab("Private")

const state = (selected: number): BrowserState => ({
	...testBrowser,
	activeTabId: current.id,
	tabs: [current, previous],
	profiles: [
		...testBrowser.profiles,
		...[other, hidden].map((page) => ({
			id: ProfileId.make(page.title),
			name: page.title,
			themeId: DEFAULT_THEME_ID,
			icon: { _tag: "Glyph", name: "home" } as const,
			tabs: [page],
			activeTabId: page.id,
			private: page === hidden,
		})),
	],
	overlay: { _tag: "TabSwitcher", tabs: [current.id, other.id, previous.id], selected },
})

const mount = Effect.gen(function* () {
	const shell = yield* TestShell
	const play = yield* HtmlPlay.make(Overlay, {})
	yield* shell.state(state(1))
	return { play, shell }
})
const run = <E>(program: Effect.Effect<void, E, Effect.Services<typeof mount>>) =>
	program.pipe(
		Effect.scoped,
		Effect.provide(Layer.mergeAll(overlayHost, testShell(), TestClock.layer())),
		Effect.runPromise,
	)

const option = (name: string) => HtmlLocator.role("option", { name })
const list = HtmlLocator.role("listbox", { name: "Recent Tabs" })

it("follows MRU order across spaces and previews without selecting a page until click", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* play.expect(list).toHaveAttribute("aria-activedescendant", "switch-tab-1")
			yield* play.expect(option("Work")).toHaveAttribute("aria-selected", "true")
			yield* play.expect(option("Previous")).toHaveAttribute("aria-selected", "false")
			yield* play.expect(Locator.attr("src", "bark-snapshot://sample/1")).toExist()
			yield* shell.state(state(2))
			yield* play.expect(option("Previous")).toHaveAttribute("aria-selected", "true")
			yield* play.expect(option("Work")).toHaveAttribute("aria-selected", "false")
			expect(shell.sent).toEqual([])
			yield* play.click(option("Work"))
			expect(shell.sent).toEqual([{ _tag: "CommitTabSwitcher", id: other.id }])
		}),
	))

it("never displays a private or stale entry, even in a stale switcher list", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state({
				...state(0),
				overlay: {
					_tag: "TabSwitcher",
					tabs: [current.id, hidden.id, TabId.make("gone")],
					selected: 0,
				},
			})
			yield* play.expect(option("Current")).toExist()
			yield* play.expect(option("Private")).toBeAbsent()
			yield* play.expect(option("Work")).toBeAbsent()
			expect(shell.sent).toEqual([])
		}),
	))

it("keeps a quick reopen alive through the previous exit, then releases the overlay exactly once", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(testBrowser)
			yield* TestHost.settle
			yield* TestClock.adjust(TAB_SWITCHER_EXIT_MS - 1)
			yield* shell.state(state(2))
			yield* TestHost.settle
			yield* TestClock.adjust(1)
			yield* play.expect(option("Previous")).toHaveAttribute("aria-selected", "true")
			expect(shell.sent).toEqual([])
			yield* shell.state(testBrowser)
			yield* TestHost.settle
			yield* TestClock.adjust(TAB_SWITCHER_EXIT_MS)
			yield* TestHost.settle
			yield* play.expect(list).toBeAbsent()
			expect(shell.sent).toEqual([{ _tag: "FinishedOverlayExit" }])
		}),
	))
