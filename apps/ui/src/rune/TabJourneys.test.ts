import { SPLIT_GAP } from "@bark/protocol"
import { expect, it } from "vitest"
import { Effect } from "effect"
import { runeFlow, waitForPatch } from "./flow.ts"

// Rune's host dispatches SelectTab itself, before the tab row's click handler.
it("shows a pinned tab away from its page, takes it back from its icon, and closes it home", () =>
	runeFlow(({ browser, clickShell, shell, capture }) =>
		Effect.gen(function* () {
			const labelled = (label: string) => [...shell.nodes.values()].find((n) => n.attrs.label === label)
			const id = browser.openTab("https://first.example/", true, "Pinned")
			const pin = () => browser.state().tabs.find((t) => t.id === id)
			yield* waitForPatch(() => expect(pin()?.title).toBe("first.example"))
			capture("pinned-home")
			browser.run({ _tag: "NavigateTab", id, input: "https://second.example/" })
			// Away: its icon and a slash are the way back, then the page it is on.
			const home = yield* waitForPatch(() => {
				expect(pin()).toMatchObject({ title: "second.example", away: true, canGoBack: true })
				const found = labelled("Back to Pinned URL: first.example")
				expect(found).toBeDefined()
				expect([...shell.nodes.values()].some((n) => n.attrs.glyph === "icon-slash")).toBe(true)
				return found!.id
			})
			capture("pinned-away")
			expect(shell.input({ id: home, kind: "pointerenter" })).toBe(true)
			yield* waitForPatch(() => {
				expect([...shell.nodes.values()].some((n) => n.text === "Back to Pinned URL")).toBe(true)
				expect(labelled("Close second.example and Keep It Pinned")).toBeUndefined()
			})
			capture("pinned-away-hover")
			expect(shell.input({ id: home, kind: "click" })).toBe(true)
			yield* waitForPatch(() => {
				expect(pin()).toMatchObject({ url: "https://first.example/", away: false, canGoBack: true })
				expect(labelled("Back to Pinned URL: first.example")).toBeUndefined()
			})
			capture("pinned-back-home")

			// Away again, Close and Keep Pinned unloads it back on its pinned page.
			browser.run({ _tag: "NavigateTab", id, input: "https://second.example/" })
			yield* waitForPatch(() => expect(pin()?.away).toBe(true))
			const keep = yield* waitForPatch(() => {
				const found = labelled("Close second.example and Keep It Pinned")
				expect(found?.attrs.title).toBe("Close and Keep Pinned ⌘W")
				return found!
			})
			expect(keep.attrs.class).toContain("keeps")
			yield* clickShell("Close second.example and Keep It Pinned")
			yield* waitForPatch(() => {
				expect(pin()).toMatchObject({
					asleep: true,
					url: "https://first.example/",
					away: false,
					canGoBack: false,
				})
				expect(labelled("Archive first.example")?.attrs.title).toBe("Archive This Tab")
			})
			expect(browser.activeTabId()).not.toBe(id)
			capture("pinned-closed-home")
			yield* clickShell("first.example")
			yield* waitForPatch(() => {
				expect(browser.activeTabId()).toBe(id)
				expect(pin()).toMatchObject({ zone: "Pinned", asleep: false, url: "https://first.example/" })
			})
			expect(browser.state().tabs.filter((t) => t.zone === "Pinned")).toHaveLength(1)
		}),
	))

it("collapses Pinned from the space header and keeps the open pinned tab in view", () =>
	runeFlow(
		({ browser, shell, capture }) =>
			Effect.gen(function* () {
				const titled = (title: RegExp) =>
					[...shell.nodes.values()].find((n) => title.test(n.attrs.title ?? ""))
				const first = browser.openTab("https://first.example/", true, "Pinned")
				browser.openTab("https://second.example/", false, "Pinned")
				const profile = () => browser.state().profiles[0]
				const header = yield* waitForPatch(() => {
					expect(browser.state().tabs.filter((t) => t.zone === "Pinned")).toHaveLength(2)
					const found = titled(/^Collapse Pinned Tabs$/)
					expect(found).toBeDefined()
					return found!.id
				})
				capture("pinned-expanded")
				expect(shell.input({ id: header, kind: "click" })).toBe(true)
				yield* waitForPatch(() => {
					expect(profile()?.pinnedCollapsed).toBe(true)
					expect(titled(/^Show Pinned Tabs$/)).toBeDefined()
				})
				expect(browser.activeTabId()).toBe(first)
				capture("pinned-collapsed")
				// The ⋯ button opens the profile menu anchored where the button sits, not in the corner.
				const more = [...shell.nodes.values()].find((n) => n.attrs.class === "profile-header-more")
				expect(more?.attrs).toMatchObject({ anchor: "1", reveal: "1", collapse: "4" })
				expect(shell.input({ id: more!.id, kind: "click", rect: [222, 100, 24, 24] })).toBe(true)
				yield* waitForPatch(() => {
					expect(browser.state().menu).toMatchObject({ label: "Profile", x: 234, y: 112 })
				})
				expect(profile()?.pinnedCollapsed).toBe(true)
			}),
		{ desktop: { drawsMenus: true } },
	))

it("keeps the split when changing panes, resizes the pair and resets it on double click", () =>
	runeFlow(({ browser, clickShell, shell, capture }) =>
		Effect.gen(function* () {
			const right = browser.openTab("https://right.example/", true, "Today")
			const left = browser.openTab("https://left.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
			const split = () => browser.state().splits[0]
			const focusedShare = () =>
				[...shell.nodes.values()].find((n) => n.attrs.class === "split-pane focused")?.attrs.grow
			const id = yield* waitForPatch(() => {
				const divider = [...shell.nodes.values()].find((n) => n.attrs.class === "split-divider")
				expect(divider).toBeDefined()
				return divider!.id
			})
			expect(split()?.tabs).toEqual([left, right])
			expect(browser.activeTabId()).toBe(right)
			yield* clickShell("left.example")
			yield* waitForPatch(() => expect(browser.activeTabId()).toBe(left))
			expect(shell.input({ id, kind: "splitStart" })).toBe(true)
			expect(shell.input({ id, kind: "split", x: 125, width: 1000 + SPLIT_GAP })).toBe(true)
			expect(shell.input({ id, kind: "splitEnd" })).toBe(true)
			yield* waitForPatch(() => {
				expect(split()?.sizes).toEqual([0.625, 0.375])
				expect(focusedShare()).toBe("1.25")
			})
			yield* clickShell("right.example")
			yield* waitForPatch(() => {
				expect(browser.activeTabId()).toBe(right)
				expect(focusedShare()).toBe("0.75")
			})
			expect(split()).toMatchObject({ tabs: [left, right], sizes: [0.625, 0.375] })
			capture("resized-split")
			expect(shell.input({ id, kind: "dblclick" })).toBe(true)
			yield* waitForPatch(() => {
				expect(split()?.sizes).toEqual([0.5, 0.5])
				expect(focusedShare()).toBe("1")
			})
		}),
	))

it("shows a tab pressed in the sidebar, and takes it back when the press drags it to the page's edge", () =>
	runeFlow(({ browser, shell }) =>
		Effect.gen(function* () {
			const behind = browser.openTab("https://behind.example/", false, "Today")
			const shown = browser.openTab("https://shown.example/", true, "Today")
			const row = yield* waitForPatch(() => {
				const found = [...shell.nodes.values()].find(
					(n) => n.attrs.label === "behind.example" && n.attrs.dragSource !== undefined,
				)
				expect(found).toBeDefined()
				return found!
			})
			// The press chooses it as the button goes down.
			expect(shell.input({ id: row.id, kind: "click" })).toBe(true)
			yield* waitForPatch(() => expect(browser.activeTabId()).toBe(behind))
			// The same press, dragged: the page shown before it comes back, and its edges offer Split View.
			shell.input({ id: Number(row.attrs.dragSource), kind: "dragstart" })
			yield* waitForPatch(() => {
				expect(browser.activeTabId()).toBe(shown)
				expect(browser.state().overlay).toMatchObject({ _tag: "SplitDrop", tab: behind })
			})
			shell.input({ id: Number(row.attrs.dragSource), kind: "dragend" })
		}),
	))
