/**
 * Pinned tabs that remember their page, as Arc's do (docs/sidebar.md, "Pinned tabs and their pages"): the
 * row of one that moved away, the way back from its icon, Close and Keep Pinned against Archive, and the pin
 * kept across a relaunch.
 */
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { ArcImport } from "@bark/protocol"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { Arc } from "../../shell/src/arc-import.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const PIN = "https://pin.example/"
const AWAY = "https://away.example/"

it("pins a tab to its page, shows a slash once it moves away, and takes it back from its icon", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab(PIN, true, "Pinned")
			yield* publish
			const tab = () => browser.state().tabs.find((each) => each.id === id)
			expect(tab()).toMatchObject({ pin: { url: PIN, title: "pin.example" }, away: false })
			const home = button("Back to Pinned URL: pin.example")
			yield* app.expect(home).toBeAbsent()

			yield* browser.contentsOf(id)!.loadAndWait(AWAY)
			yield* publish
			expect(tab()).toMatchObject({ url: AWAY, pin: { url: PIN }, away: true })
			// The icon and a slash, then the page it is on.
			yield* app.expect(home).toExist()
			yield* app.expect(Locator.attr("class", "icon icon-slash")).toExist()
			yield* app.expect(button("away.example")).toHaveAttribute("aria-current", "page")
			const subtitle = Locator.text("Back to Pinned URL")
			yield* app.expect(subtitle).toBeAbsent()

			// On the icon, the row says where it goes and its close button steps aside.
			yield* app.fire(home, "pointerenter")
			yield* app.expect(subtitle).toExist()
			yield* app.expect(button("Close away.example and Keep It Pinned")).toBeAbsent()
			yield* app.fire(home, "pointerleave")
			yield* app.expect(subtitle).toBeAbsent()

			yield* app.fire(home, "pointerenter")
			yield* app.click(home)
			yield* publishUntil("the pinned page", () => tab()?.url === PIN)
			// A navigation: Back goes to where it was.
			expect(tab()).toMatchObject({ away: false, canGoBack: true, zone: "Pinned" })
			yield* app.expect(home).toBeAbsent()
			yield* app.expect(subtitle).toBeAbsent()
			yield* app.expect(button("pin.example")).toHaveAttribute("aria-current", "page")
		}),
	))

it("stays home on its pinned page with a fragment, or a route the app puts on it as it starts", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab(PIN, true, "Pinned")
			yield* publish
			const page = browser.contentsOf(id)!
			const tab = () => browser.state().tabs.find((each) => each.id === id)
			const home = button("Back to Pinned URL: pin.example")
			// A place on the page, as Gmail's `#inbox`, is the page.
			memory.emit({ _tag: "InPage", id: page.id, url: `${PIN}#inbox`, entry: "Push" })
			yield* publishUntil("the fragment", () => tab()?.url === `${PIN}#inbox`)
			expect(tab()).toMatchObject({ away: false })
			yield* app.expect(home).toBeAbsent()

			// The app rewrites its address to its own route as it starts (`replaceState`): still home.
			memory.emit({ _tag: "InPage", id: page.id, url: `${PIN}home`, entry: "Replace" })
			yield* publishUntil("the app's route", () => tab()?.url === `${PIN}home`)
			expect(tab()).toMatchObject({ away: false, pin: { url: PIN } })
			yield* app.expect(home).toBeAbsent()

			// Only that first move: a click a second later, still inside the window, is the person's, and
			// does not become home.
			yield* TestClock.adjust("1 second")
			memory.emit({ _tag: "InPage", id: page.id, url: `${PIN}issue/1`, entry: "Push" })
			yield* publishUntil("the issue", () => tab()?.url === `${PIN}issue/1`)
			expect(tab()).toMatchObject({ away: true, pin: { url: PIN } })
			yield* app.expect(home).toExist()

			// Once it has settled, a move within the page is the person's too.
			yield* TestClock.adjust("4 seconds")
			memory.emit({ _tag: "InPage", id: page.id, url: `${PIN}settings`, entry: "Push" })
			yield* publishUntil("the settings", () => tab()?.url === `${PIN}settings`)
			expect(tab()).toMatchObject({ away: true })
			yield* app.expect(home).toExist()
			// The app's route is home still.
			memory.emit({ _tag: "InPage", id: page.id, url: `${PIN}home`, entry: "Push" })
			yield* publishUntil("home again", () => tab()?.url === `${PIN}home`)
			expect(tab()).toMatchObject({ away: false })
		}),
	))

it("keeps a pinned tab's pin when ⇧⌘T brings it back", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab(PIN, true, "Pinned")
			yield* publish
			yield* browser.contentsOf(id)!.loadAndWait(AWAY)
			yield* publish
			browser.run({ _tag: "RemoveTab", id })
			yield* publishUntil("the removed tab", () => !browser.state().tabs.some((each) => each.id === id))
			browser.runUserAction("ReopenClosedTab", "Ui")
			yield* publishUntil("the reopened tab", () =>
				browser.state().tabs.some((each) => each.zone === "Pinned" && each.url === AWAY),
			)
			expect(browser.state().tabs.find((each) => each.zone === "Pinned")).toMatchObject({
				url: AWAY,
				pin: { url: PIN, title: "pin.example" },
				away: true,
			})
			yield* app.expect(button("Back to Pinned URL: pin.example")).toExist()
		}),
	))

it("closes the open pinned tab back to its pinned page, keeps it, and shows the tab used before it", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const earlier = browser.openTab("https://earlier.example/", true, "Today")
			yield* TestClock.adjust("1 second")
			const newest = browser.openTab("https://newest.example/", true, "Today")
			yield* TestClock.adjust("1 second")
			yield* publish
			// Today is newest first, so `newest` is the pinned tab's neighbour, but `earlier` was used last.
			browser.run({ _tag: "SelectTab", id: earlier })
			yield* publish
			expect(browser.activeTabId()).toBe(earlier)
			yield* TestClock.adjust("1 second")
			const id = browser.openTab(PIN, true, "Pinned")
			yield* publish
			yield* browser.contentsOf(id)!.loadAndWait(AWAY)
			yield* publish

			const keep = button("Close away.example and Keep It Pinned")
			yield* app.expect(keep).toHaveAttribute("title", "Close and Keep Pinned ⌘W")
			yield* app.click(keep)
			yield* publishUntil("the kept tab", () => browser.activeTabId() !== id)
			expect(browser.activeTabId()).toBe(earlier)
			expect(browser.activeTabId()).not.toBe(newest)
			const tab = browser.state().tabs.find((each) => each.id === id)
			expect(tab).toMatchObject({
				zone: "Pinned",
				asleep: true,
				url: PIN,
				title: "pin.example",
				away: false,
				canGoBack: false,
			})
			// On its page and in the background, its button archives it.
			yield* app.expect(button("Archive pin.example")).toHaveAttribute("title", "Archive This Tab")

			// It wakes on its pinned page.
			yield* app.click(button("pin.example"))
			yield* publishUntil("the woken pin", () => browser.contentsOf(id)?.url() === PIN)
		}),
	))

it("passes over a tab opened in the background and never shown when it closes a pinned tab", () =>
	withBrowserPlay((_, browser) =>
		Effect.gen(function* () {
			const shown = browser.openTab("https://shown.example/", true, "Today")
			yield* TestClock.adjust("1 second")
			const id = browser.openTab(PIN, true, "Pinned")
			yield* TestClock.adjust("1 second")
			// A link opened in the background: newer than `shown`, but never on screen.
			const background = browser.openTab("https://background.example/", false, "Today")
			yield* publish
			expect(browser.activeTabId()).toBe(id)
			browser.run({ _tag: "CloseTab", id })
			yield* publishUntil("the kept pin", () => browser.activeTabId() !== id)
			expect(browser.activeTabId()).toBe(shown)
			expect(browser.activeTabId()).not.toBe(background)
		}),
	))

it("still knows the tab used before the pinned one after a relaunch", () =>
	withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				browser.openTab("https://a.example/", true, "Today")
				yield* TestClock.adjust("1 second")
				// Newest, so on top of Today, but `a` is shown after it.
				browser.openTab("https://b.example/", true, "Today")
				yield* TestClock.adjust("1 second")
				const a = browser.state().tabs.find((each) => each.url === "https://a.example/")!.id
				browser.run({ _tag: "SelectTab", id: a })
				yield* TestClock.adjust("1 second")
				browser.openTab(PIN, true, "Pinned")
				yield* publish
			}),
		"Memory",
		{
			afterRestart: (_, browser) =>
				Effect.gen(function* () {
					const pinned = browser.state().tabs.find((each) => each.zone === "Pinned")!
					expect(browser.activeTabId()).toBe(pinned.id)
					browser.run({ _tag: "CloseTab", id: pinned.id })
					yield* publishUntil("the kept pin", () => browser.activeTabId() !== pinned.id)
					const shown = browser.state().tabs.find((each) => each.id === browser.activeTabId())
					expect(shown?.url).toBe("https://a.example/")
				}),
		},
	))

it("still passes over a tab opened in the background after a relaunch", () =>
	withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				browser.openTab("https://shown.example/", true, "Today")
				yield* TestClock.adjust("1 second")
				browser.openTab(PIN, true, "Pinned")
				yield* TestClock.adjust("1 second")
				// Newer than `shown`, but never on screen.
				browser.openTab("https://background.example/", false, "Today")
				yield* publish
			}),
		"Memory",
		{
			afterRestart: (_, browser) =>
				Effect.gen(function* () {
					const pinned = browser.state().tabs.find((each) => each.zone === "Pinned")!
					expect(browser.activeTabId()).toBe(pinned.id)
					browser.run({ _tag: "CloseTab", id: pinned.id })
					yield* publishUntil("the kept pin", () => browser.activeTabId() !== pinned.id)
					const shown = browser.state().tabs.find((each) => each.id === browser.activeTabId())
					expect(shown?.url).toBe("https://shown.example/")
				}),
		},
	))

it("closes the last open pinned tab to no tab, rather than waking one closed before it", () =>
	withBrowserPlay((_, browser) =>
		Effect.gen(function* () {
			const first = browser.openTab("https://first.example/", true, "Pinned")
			const second = browser.openTab("https://second.example/", true, "Pinned")
			yield* publish
			for (const { id } of browser.state().tabs.filter((each) => each.zone === "Today"))
				browser.run({ _tag: "CloseTab", id })
			browser.run({ _tag: "SelectTab", id: first })
			yield* publish
			const tab = (id: typeof first) => browser.state().tabs.find((each) => each.id === id)
			browser.run({ _tag: "CloseTab", id: first })
			yield* publishUntil("the first pin closed", () => tab(first)?.asleep === true)
			expect(browser.activeTabId()).toBe(second)

			// Arc passes over pinned tabs that were closed, so nothing is left to show.
			browser.run({ _tag: "CloseTab", id: second })
			yield* publishUntil("the second pin closed", () => tab(second)?.asleep === true)
			expect(browser.activeTabId()).toBeNull()
			expect(tab(first)).toMatchObject({ zone: "Pinned", asleep: true })
		}),
	))

it("keeps a background pinned tab that moved away and archives one on its page", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const home = browser.openTab("https://home.example/", true, "Pinned")
			const wandered = browser.openTab(PIN, true, "Pinned")
			yield* publish
			yield* browser.contentsOf(wandered)!.loadAndWait(AWAY)
			const today = browser.openTab("https://today.example/", true, "Today")
			yield* publish

			const keep = button("Close away.example and Keep It Pinned")
			yield* app.expect(keep).toHaveAttribute("title", "Close and Keep Pinned")
			yield* app.click(keep)
			yield* publish
			expect(browser.activeTabId()).toBe(today)
			expect(browser.state().tabs.find((each) => each.id === wandered)).toMatchObject({
				zone: "Pinned",
				asleep: true,
				url: PIN,
				away: false,
			})

			yield* app.click(button("Archive home.example"))
			yield* publishUntil(
				"the archived pin",
				() => !browser.state().tabs.some((each) => each.id === home),
			)
			browser.runUserAction("ShowArchive", "Ui")
			yield* publishUntil("the Archive", () =>
				browser.state().archive.tabs.some((each) => each.url === "https://home.example/"),
			)
			// Unpinning stays its own act: the kept tab is still pinned.
			expect(
				browser
					.state()
					.tabs.filter((each) => each.zone === "Pinned")
					.map(({ id }) => id),
			).toEqual([wandered])
		}),
	))

it("replaces the pinned URL with the page the tab is on from its menu", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab(PIN, true, "Pinned")
			yield* publish
			yield* browser.contentsOf(id)!.loadAndWait(AWAY)
			yield* publish
			// The pointer is on the way back as the menu takes it away, and never says it left.
			yield* app.fire(button("Back to Pinned URL: pin.example"), "pointerenter")
			yield* app.fire(button(/^away\.example/), "contextmenu", { x: 40, y: 120 })
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: "Replace Pinned URL with Current" }))
			yield* publish
			expect(browser.state().tabs.find((each) => each.id === id)).toMatchObject({
				pin: { url: AWAY, title: "away.example" },
				away: false,
			})
			yield* app.expect(button(/^Back to Pinned URL/)).toBeAbsent()
			// Away again, the row is not drawn as if the pointer were still on it.
			yield* browser.contentsOf(id)!.loadAndWait(PIN)
			yield* publish
			yield* app.expect(button("Back to Pinned URL: away.example")).toExist()
			yield* app.expect(Locator.text("Back to Pinned URL")).toBeAbsent()
		}),
	))

it("pins a tab saved before pins to its page, and brings a pin back across a relaunch", () =>
	withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				// `pins` writes a sidebar.json from before pins: the tab is pinned to the page it was saved on,
				// and wakes there (the profile's only tab), where the page names itself.
				const saved = browser.state().tabs[0]!
				expect(saved).toMatchObject({
					zone: "Pinned",
					pin: { url: "https://example.org/0" },
					away: false,
				})
				yield* publishUntil(
					"the woken tab",
					() => browser.state().tabs[0]?.pin?.title === "example.org",
				)
				yield* app.expect(button("example.org")).toHaveAttribute("aria-current", "page")
				yield* browser.contentsOf(saved.id)!.loadAndWait(AWAY)
				yield* publish
				expect(browser.state().tabs[0]).toMatchObject({ url: AWAY, away: true })
			}),
		"Memory",
		{
			pins: 1,
			afterRestart: ({ app }, browser) =>
				Effect.gen(function* () {
					// It comes back where it was, still pinned to its page.
					expect(browser.state().tabs[0]).toMatchObject({
						url: AWAY,
						pin: { url: "https://example.org/0", title: "example.org" },
						away: true,
					})
					yield* app.expect(button("Back to Pinned URL: example.org")).toExist()
				}),
		},
	))

const arc = Layer.succeed(Arc, {
	directory: Effect.succeedNone,
	sidebarFile: Effect.succeedNone,
	readLibrary: () =>
		Effect.succeed(
			ArcImport.cases.Ready.make({
				library: {
					// Renamed in Arc: its pinned page's own title is Arc's `savedTitle`.
					favorites: [
						{
							id: "mail",
							url: "https://mail.example/",
							title: "My mail",
							pinnedTitle: "Inbox",
							favicon: null,
							folders: [],
						},
					],
					spaces: [],
					cookies: null,
					extensions: [],
					archived: 0,
				},
			}),
		),
	readArchive: Effect.succeed({ tabs: [], faviconFor: () => null }),
	importCookies: () => Effect.die(new Error("Cookies were unchecked")),
})

it("pins a tab imported from Arc to Arc's pinned page, with that page's title", () =>
	withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				browser.openTab("https://today.example/", true, "Today")
				yield* publish
				browser.runUserAction("ImportFromArc", "Ui")
				yield* publishUntil("Arc's library", () => browser.state().arcImport?._tag === "Ready")
				browser.run({
					_tag: "ImportFromArc",
					selection: {
						favorites: true,
						spaceIds: [],
						archive: false,
						cookies: false,
						extensionIds: [],
					},
				})
				yield* publishUntil("the import", () => browser.state().arcImport?._tag === "Done")
				expect(browser.state().tabs.find((each) => each.zone === "Favorite")).toMatchObject({
					url: "https://mail.example/",
					pin: { url: "https://mail.example/", title: "Inbox" },
					away: false,
				})
			}),
		"Memory",
		{ services: { arc } },
	))

// Fable's re-check of #91: a Pinned tab restored at launch counts as not seen in the palette until shown.
it("counts a Pinned tab restored at launch as unseen until it is shown, then by when it was", () =>
	withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				browser.openTab(PIN, false, "Pinned")
				browser.openTab(AWAY, true, "Today")
				yield* publish
			}),
		"Memory",
		{
			afterRestart: (_, browser) =>
				Effect.gen(function* () {
					yield* publish
					const pinned = () => browser.state().tabs.find((each) => each.zone === "Pinned")
					// The test clock starts again at 0 with each launch, so 0 here is also when it was restored; what
					// tells them apart is that showing it gives it a time, which a tab left unseen would not.
					expect(pinned()?.lastShown).toBe(0)
					const id = pinned()?.id
					if (id === undefined) throw new Error("No Pinned tab after the relaunch")
					browser.run({ _tag: "SelectTab", id })
					yield* publishUntil("the pinned tab shown", () => (pinned()?.lastShown ?? 0) > 0)
				}),
		},
	))

it("keeps a Favorite's and Pinned tab's bookmark icon across reloads and navigations", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			const favId = browser.openTab(PIN, true, "Favorite")
			const pinnedId = browser.openTab("https://docs.example/", false, "Pinned")
			const todayId = browser.openTab("https://today.example/", false, "Today")
			yield* publish

			const favPage = browser.contentsOf(favId)!
			const pinnedPage = browser.contentsOf(pinnedId)!
			const todayPage = browser.contentsOf(todayId)!
			const favIcon = "https://pin.example/icon.png"
			const pinnedIcon = "https://docs.example/icon.png"
			const todayIcon = "https://today.example/icon.png"
			const awayIcon = "https://away.example/icon.png"

			memory.emit({ _tag: "Favicon", id: favPage.id, icon: favIcon })
			memory.emit({ _tag: "Favicon", id: pinnedPage.id, icon: pinnedIcon })
			memory.emit({ _tag: "Favicon", id: todayPage.id, icon: todayIcon })
			yield* publishUntil(
				"initial favicons",
				() => browser.state().tabs.find((each) => each.id === favId)?.pin?.favicon !== null,
			)

			const favState = () => browser.state().tabs.find((each) => each.id === favId)!
			const pinnedState = () => browser.state().tabs.find((each) => each.id === pinnedId)!
			const favTile = Locator.attr("data-tab", favId)
			const pinnedRow = Locator.attr("data-tab", pinnedId)
			const todayRow = Locator.attr("data-tab", todayId)
			const imgIn = (parent: ReturnType<typeof Locator.attr>) =>
				Locator.inside(parent, Locator.attr("class", "favicon"))
			const placeholderIn = (parent: ReturnType<typeof Locator.attr>) =>
				Locator.inside(parent, Locator.attr("class", "favicon placeholder"))

			const originalFavSrc = favState().pin!.favicon!
			const originalPinnedSrc = pinnedState().pin!.favicon!
			yield* app.expect(imgIn(favTile)).toHaveAttribute("src", originalFavSrc)
			yield* app.expect(imgIn(pinnedRow)).toHaveAttribute("src", originalPinnedSrc)

			// Commit clears live page favicons (`icon: ""`): Favorite and Pinned keep their bookmark icons,
			// while a Today tab falls back to its monogram placeholder.
			memory.emit({ _tag: "Favicon", id: favPage.id, icon: "" })
			memory.emit({ _tag: "Favicon", id: pinnedPage.id, icon: "" })
			memory.emit({ _tag: "Favicon", id: todayPage.id, icon: "" })
			yield* publishUntil(
				"live favicons cleared",
				() => favState().favicon === null && pinnedState().favicon === null,
			)

			yield* app.expect(placeholderIn(favTile)).toBeAbsent()
			yield* app.expect(imgIn(favTile)).toHaveAttribute("src", originalFavSrc)
			yield* app.expect(placeholderIn(pinnedRow)).toBeAbsent()
			yield* app.expect(imgIn(pinnedRow)).toHaveAttribute("src", originalPinnedSrc)
			yield* app.expect(placeholderIn(todayRow)).toExist()

			// Navigating a Favorite away to another site with a different icon still keeps its bookmark icon.
			yield* favPage.loadAndWait(AWAY)
			memory.emit({ _tag: "Favicon", id: favPage.id, icon: awayIcon })
			yield* publishUntil(
				"away favicon on Favorite",
				() => favState().url === AWAY && favState().favicon !== null,
			)
			expect(favState().favicon).not.toBe(originalFavSrc)
			yield* app.expect(imgIn(favTile)).toHaveAttribute("src", originalFavSrc)
		}),
	))
