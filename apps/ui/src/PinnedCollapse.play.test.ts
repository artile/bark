/**
 * A profile's name collapses its Pinned section, as a space's name does in Arc (docs/sidebar.md, "Collapsing
 * Pinned"): only its open Pinned tab stays listed, its ⋯ button opens the profile menu (a double-click does
 * not edit it), and a tab dropped on the collapsed name is pinned.
 */
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect, Exit } from "effect"
import { expect, it } from "vitest"
import { FOLDER_DRAG } from "./app/def.ts"
import { TAB_DRAG } from "./SplitDrop.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
// The profile's name at the top of its pane, not its button in the bottom bar.
const header = Locator.inside(Locator.attr("class", "profile-pane active"), button("Personal"))
const headerRow = Locator.inside(
	Locator.attr("class", "profile-pane active"),
	Locator.attr("class", /^profile-header($| )/),
)
const moreButton = Locator.inside(Locator.attr("class", "profile-pane active"), button("More for Personal"))
// A click folds or opens Pinned at once, with no double-click wait.
const clickHeader = (app: { readonly click: (at: typeof header) => Effect.Effect<void, unknown> }) =>
	Effect.gen(function* () {
		yield* app.click(header)
		yield* publish
	})
const collapsedOf = (browser: {
	readonly state: () => { readonly profiles: ReadonlyArray<{ readonly pinnedCollapsed: boolean }> }
}) => browser.state().profiles[0]?.pinnedCollapsed

it("collapses Pinned from the profile's name, keeps the open pinned tab listed, and remembers it", () =>
	withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				browser.openTab("https://docs.example/", true, "Pinned")
				browser.openTab("https://mail.example/", true, "Pinned")
				yield* publish
				yield* app.expect(header).toHaveAttribute("aria-expanded", "true")
				yield* app.expect(header).toHaveAttribute("title", "Collapse Pinned Tabs")

				yield* clickHeader(app)
				expect(collapsedOf(browser)).toBe(true)
				yield* app.expect(header).toHaveAttribute("aria-expanded", "false")
				// The open one stays listed under the name; the rest fold away.
				yield* app.expect(button("mail.example")).toHaveAttribute("aria-current", "page")
				yield* app.expect(button("docs.example")).toBeAbsent()
				// Clicking the name never opens the name and icon editor now.
				expect(browser.state().overlay).toBeNull()
			}),
		"Memory",
		{
			afterRestart: ({ app }, browser) =>
				Effect.gen(function* () {
					expect(collapsedOf(browser)).toBe(true)
					yield* app.expect(header).toHaveAttribute("aria-expanded", "false")
					yield* clickHeader(app)
					expect(collapsedOf(browser)).toBe(false)
					yield* app.expect(button("docs.example")).toExist()
					yield* app.expect(button("mail.example")).toExist()
				}),
		},
	))

it("does not open the name editor on double-click, and opens the profile menu from the ⋯ button", () =>
	withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				browser.openTab("https://docs.example/", true, "Pinned")
				yield* publish
				const ignored = yield* Effect.exit(app.fire(header, "dblclick", { x: 40, y: 90 }))
				expect(Exit.isFailure(ignored) && String(ignored.cause)).toContain("nothing handles")
				expect(browser.state().overlay).toBeNull()
				yield* app.expect(moreButton).toHaveAttribute("aria-haspopup", "menu")
				yield* app.click(moreButton)
				yield* publish
				expect(browser.state().menu?.label).toBe("Profile")
				expect(browser.state().overlay?._tag).toBe("Menu")
			}),
		"Memory",
		{ desktop: { drawsMenus: true } },
	))

it("folds nothing for a profile with nothing pinned, so a first pin shows", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* publish
			// Nothing pinned, nothing to fold: the click asks nothing of the shell.
			yield* app.click(header)
			yield* app.expectIgnored()
			expect(collapsedOf(browser)).toBe(false)
			browser.openTab("https://docs.example/", false, "Pinned")
			yield* publish
			yield* app.expect(header).toHaveAttribute("aria-expanded", "true")
			yield* app.expect(button("docs.example")).toExist()
		}),
	))

it("lets the fold go with the last pin, so the next one pinned shows", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const only = browser.openTab("https://docs.example/", true, "Pinned")
			yield* publish
			yield* clickHeader(app)
			expect(collapsedOf(browser)).toBe(true)
			browser.run({ _tag: "MoveTab", id: only, zone: "Today", index: 0 })
			yield* publish
			expect(collapsedOf(browser)).toBe(false)
			// Out to Favorites, it goes too.
			browser.run({ _tag: "MoveTab", id: only, zone: "Pinned", index: 0 })
			yield* publish
			yield* clickHeader(app)
			expect(collapsedOf(browser)).toBe(true)
			browser.run({ _tag: "MoveTab", id: only, zone: "Favorite", index: 0 })
			yield* publish
			expect(collapsedOf(browser)).toBe(false)
			browser.openTab("https://mail.example/", false, "Pinned")
			yield* publish
			yield* app.expect(header).toHaveAttribute("aria-expanded", "true")
			yield* app.expect(button("mail.example")).toExist()
		}),
	))

it("leaves the open pinned tab where it is when it is carried over the folded name and let go on itself", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const first = browser.openTab("https://docs.example/", true, "Pinned")
			const second = browser.openTab("https://mail.example/", false, "Pinned")
			browser.run({ _tag: "SelectTab", id: first })
			yield* publish
			yield* clickHeader(app)
			const open = Locator.attr("data-tab", first)
			yield* app.fire(open, "dragstart")
			yield* publish
			yield* app.fire(headerRow, "dragover")
			yield* app.expectIgnored()
			yield* app.fire(open, "dragover")
			yield* publish
			yield* app.expect(Locator.attr("class", "profile-header collapsed drop-pin")).toBeAbsent()
			yield* app.drop(open, { data: { [TAB_DRAG]: first } })
			yield* publish
			// The folded name does not take it at all.
			yield* app.fire(open, "dragstart")
			yield* publish
			const refused = yield* Effect.exit(app.drop(headerRow, { data: { [TAB_DRAG]: first } }))
			expect(Exit.isFailure(refused) && String(refused.cause)).toContain("accepts")
			yield* publish
			expect(
				browser
					.state()
					.tabs.filter((tab) => tab.zone === "Pinned")
					.map(({ id }) => id),
			).toEqual([first, second])
		}),
	))

it("opens collapsed Pinned for a new folder, which is named where it shows", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			browser.openTab("https://docs.example/", true, "Pinned")
			yield* publish
			yield* clickHeader(app)
			expect(collapsedOf(browser)).toBe(true)
			browser.runUserAction("NewFolder", "Ui")
			yield* publish
			expect(collapsedOf(browser)).toBe(false)
			yield* app.expect(header).toHaveAttribute("aria-expanded", "true")
		}),
	))

it("pins a Today tab dropped on a collapsed name last, and stays collapsed", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const first = browser.openTab("https://docs.example/", true, "Pinned")
			const second = browser.openTab("https://mail.example/", true, "Pinned")
			const today = browser.openTab("https://news.example/", true, "Today")
			yield* publish
			yield* clickHeader(app)
			expect(collapsedOf(browser)).toBe(true)

			yield* app.fire(Locator.attr("data-tab", today), "dragstart")
			yield* publish
			// Held over the name, it shows Arc's band; the Pinned rows stay folded away.
			yield* app.fire(headerRow, "dragover")
			yield* publish
			yield* app.expect(Locator.attr("class", "profile-header collapsed drop-pin")).toExist()
			yield* app.expect(button("docs.example")).toBeAbsent()
			yield* app.drop(headerRow, { data: { [TAB_DRAG]: today } })
			yield* publish
			expect(
				browser
					.state()
					.tabs.filter((tab) => tab.zone === "Pinned")
					.map(({ id }) => id),
			).toEqual([first, second, today])
			expect(collapsedOf(browser)).toBe(true)
			yield* app.expect(header).toHaveAttribute("aria-expanded", "false")
		}),
	))

it("takes a drop on the collapsed open tab as one on the name: pinned last, never a folder", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const first = browser.openTab("https://docs.example/", true, "Pinned")
			const today = browser.openTab("https://news.example/", false, "Today")
			yield* publish
			yield* clickHeader(app)
			const open = Locator.attr("data-tab", first)
			yield* app.fire(Locator.attr("data-tab", today), "dragstart")
			yield* publish
			// Its middle would make a folder, and its foot would draw a line under it, were it open.
			yield* app.fire(open, "dragover")
			yield* publish
			yield* app.expect(Locator.attr("class", "profile-header collapsed drop-pin")).toExist()
			yield* app.expect(Locator.attr("class", "tab active drop-after")).toBeAbsent()
			yield* app.drop(open, { data: { [TAB_DRAG]: today } })
			yield* publish
			expect(
				browser
					.state()
					.tabs.filter((tab) => tab.zone === "Pinned")
					.map(({ id }) => id),
			).toEqual([first, today])
			expect(browser.state().folders).toEqual([])
			expect(collapsedOf(browser)).toBe(true)
		}),
	))

it("keeps the open pinned tab's split whole under a collapsed name", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			browser.openTab("https://other.example/", false, "Pinned")
			const right = browser.openTab("https://right.example/", true, "Pinned")
			const left = browser.openTab("https://left.example/", true, "Pinned")
			browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
			yield* publish
			expect(browser.state().splits[0]?.tabs).toEqual([left, right])
			yield* clickHeader(app)
			expect(collapsedOf(browser)).toBe(true)
			yield* app.expect(Locator.attr("aria-label", "Split View")).toExist()
			yield* app.expect(button(/^left\.example/)).toExist()
			yield* app.expect(button(/^right\.example/)).toExist()
			yield* app.expect(button(/^other\.example/)).toBeAbsent()
		}),
	))

it("folds and unfolds on repeated clicks without opening the name editor", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			browser.openTab("https://docs.example/", true, "Pinned")
			yield* publish
			yield* app.click(header)
			yield* app.click(header)
			yield* publish
			expect(browser.state().overlay).toBeNull()
			expect(collapsedOf(browser)).toBe(false)
			yield* app.click(header)
			yield* publish
			expect(browser.state().overlay).toBeNull()
			expect(collapsedOf(browser)).toBe(true)
		}),
	))

it("folds Pinned at once from Return, and back on a second Return, and renames from F2 or ⌘Return", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			browser.openTab("https://docs.example/", true, "Pinned")
			yield* publish
			yield* app.expect(header).toHaveAttribute("aria-keyshortcuts", "F2 Meta+Enter")
			yield* app.keydown(header, "Enter")
			yield* publish
			expect(collapsedOf(browser)).toBe(true)
			yield* app.keydown(header, "Enter")
			yield* publish
			expect(collapsedOf(browser)).toBe(false)
			yield* app.keydown(header, "F2")
			yield* publish
			expect(browser.state().overlay?._tag).toBe("EditProfile")
			browser.run({ _tag: "CloseOverlay" })
			yield* publish
			yield* app.keydown(header, "Enter", { meta: true })
			yield* publish
			expect(browser.state().overlay?._tag).toBe("EditProfile")
			expect(collapsedOf(browser)).toBe(false)
			browser.run({ _tag: "CloseOverlay" })
			yield* publish
			// Space folds at once too.
			yield* app.keydown(header, " ")
			yield* publish
			expect(collapsedOf(browser)).toBe(true)
		}),
	))

it("renames from Return on a name with nothing pinned", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* publish
			yield* app.keydown(header, "Enter")
			yield* publish
			expect(browser.state().overlay?._tag).toBe("EditProfile")
			expect(collapsedOf(browser)).toBe(false)
		}),
	))

it("folds only the profile it is asked of, and never the Private profile", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			browser.openTab("https://docs.example/", true, "Pinned")
			yield* publish
			const personal = browser.state().profiles[0]!.id
			browser.runUserAction("NewProfile", "Ui")
			yield* publishUntil("second profile", () => browser.state().profiles.length === 2)
			const work = browser.state().profiles.find((each) => each.id !== personal && !each.private)!.id
			browser.openTab("https://work.example/", true, "Pinned")
			yield* publish
			browser.run({ _tag: "TogglePinnedCollapsed", id: work })
			yield* publish
			const folded = (id: typeof work) => browser.state().profiles.find((each) => each.id === id)
			expect(folded(work)?.pinnedCollapsed).toBe(true)
			expect(folded(personal)?.pinnedCollapsed).toBe(false)

			browser.runUserAction("NewPrivateProfile", "Ui")
			yield* publishUntil("private profile", () =>
				browser.state().profiles.some((each) => each.private),
			)
			const secret = browser.state().profiles.find((each) => each.private)!
			browser.openTab("https://private.example/", true, "Pinned")
			yield* publish
			browser.run({ _tag: "TogglePinnedCollapsed", id: secret.id })
			yield* publish
			expect(folded(secret.id)?.pinnedCollapsed).toBe(false)
			yield* app.expect(header).toBeAbsent()
		}),
	))

it("pins a Favorite dropped on the collapsed name, and refuses a folder there", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const pinned = browser.openTab("https://docs.example/", true, "Pinned")
			const favorite = browser.openTab("https://mail.example/", false, "Favorite")
			yield* publish
			yield* clickHeader(app)
			expect(collapsedOf(browser)).toBe(true)
			yield* app.fire(Locator.attr("data-tab", favorite), "dragstart")
			yield* publish
			yield* app.drop(headerRow, { data: { [TAB_DRAG]: favorite } })
			yield* publish
			expect(
				browser
					.state()
					.tabs.filter((tab) => tab.zone === "Pinned")
					.map(({ id }) => id),
			).toEqual([pinned, favorite])
			expect(collapsedOf(browser)).toBe(true)
			// A folder has nothing to gain on a collapsed name.
			const refused = yield* Effect.exit(app.drop(headerRow, { data: { [FOLDER_DRAG]: "folder" } }))
			expect(Exit.isFailure(refused) && String(refused.cause)).toContain("accepts")
		}),
	))
