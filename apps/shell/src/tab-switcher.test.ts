import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { withBrowser } from "./engine/portable/test-browser.ts"
import { shortcutActions, switchDirection } from "./shortcuts.ts"

describe("Control-Tab", () => {
	it("keeps a five-tab snapshot, wraps in reverse, and commits only on release or click", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				const ids = Array.from({ length: 7 }, (_, i) =>
					browser.openTab("https://example.test/" + i, true, "Today"),
				)
				const [first, second, third, fourth, fifth] = ids.reverse()
				if (!first || !second || !third || !fourth || !fifth) throw Error("No tabs")
				const tabs = [first, second, third, fourth, fifth]
				browser.stepTabSwitcher(1)
				expect(browser.state().overlay).toEqual({ _tag: "TabSwitcher", tabs, selected: 1 })
				browser.stepTabSwitcher(1)
				expect(browser.state().overlay).toEqual({ _tag: "TabSwitcher", tabs, selected: 2 })
				expect(browser.activeTabId()).toBe(first)
				browser.cancelTabSwitcher()
				browser.finishTabSwitcher()
				expect(browser.activeTabId()).toBe(first)
				browser.stepTabSwitcher(-1)
				expect(browser.state().overlay).toEqual({ _tag: "TabSwitcher", tabs, selected: 4 })
				browser.run({ _tag: "CommitTabSwitcher", id: third })
				expect(browser.activeTabId()).toBe(third)
				browser.stepTabSwitcher(1)
				browser.finishTabSwitcher()
				expect(browser.activeTabId()).toBe(first)
				browser.stepTabSwitcher(1)
				browser.finishTabSwitcher()
				expect(browser.activeTabId()).toBe(third)
			}),
		))
	it("returns to the last selection on successive quick taps without flashing an overlay", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				const a = browser.openTab("https://a.example", true, "Today")
				browser.openTab("https://b.example", true, "Today")
				const c = browser.openTab("https://c.example", true, "Today")
				browser.run({ _tag: "SelectTab", id: a })
				expect(browser.stepTabSwitcher(1, true)).toBe(true)
				expect(browser.activeTabId()).toBe(c)
				expect(browser.switchingTabs()).toBe(false)
				browser.stepTabSwitcher(1, true)
				expect(browser.activeTabId()).toBe(a)
				expect(browser.switchingTabs()).toBe(false)
			}),
		))
	it("switches between spaces but never exposes another profile inside private browsing", () =>
		withBrowser((browser) =>
			Effect.gen(function* () {
				const home = browser.state().activeProfileId
				const original = browser.openTab("https://original.test/", true, "Today")
				browser.runUserAction("NewProfile", "Ui")
				while (browser.state().activeProfileId === home) yield* Effect.sleep(1)
				browser.openTab("https://other.test/", true, "Today")
				browser.stepTabSwitcher(1)
				browser.finishTabSwitcher()
				expect(browser.activeTabId()).toBe(original)
				browser.runUserAction("NewPrivateProfile", "Ui")
				while (!browser.privateOnScreen()) yield* Effect.sleep(1)
				browser.openTab("https://private.test/", true, "Today")
				browser.stepTabSwitcher(1)
				const overlay = browser.state().overlay
				if (overlay?._tag === "TabSwitcher") expect(overlay.tabs).not.toContain(original)
			}),
		))
	it("respects unbound and reassigned Control-Tab without changing normal arrows", () => {
		expect(switchDirection("⌃⇥", "NextTab")).toBe(1)
		expect(switchDirection("⌃⇧⇥", "PreviousTab")).toBe(-1)
		expect(switchDirection("⌃⇥", "PreviousTab")).toBe(-1)
		expect(switchDirection("⌃⇥", "NewTab")).toBeUndefined()
		expect(switchDirection("⇧⌘↓", "NextTab")).toBeUndefined()
		expect(shortcutActions({ NextTab: [] }).has("⌃⇥")).toBe(false)
	})
	it("delivers held, cancelled and completed gestures through a native window", () =>
		withBrowser(
			(browser, memory) =>
				Effect.sync(() => {
					const first = browser.openTab("https://a.example/", true, "Today")
					const second = browser.openTab("https://b.example/", true, "Today")
					const main = memory.commands.find((cmd) => cmd.op === "window")!
					const press = (key: string) => memory.emit({ _tag: "Shortcut", id: main.id, key })
					press("hold:⌃⇥")
					expect(browser.switchingTabs()).toBe(true)
					expect(browser.activeTabId()).toBe(second)
					press("switch:cancel")
					press("switch:finish")
					expect(browser.activeTabId()).toBe(second)
					press("hold:⌃⇥")
					press("switch:finish")
					expect(browser.activeTabId()).toBe(first)
					press("⌃⇥")
					expect(browser.activeTabId()).toBe(second)
					expect(browser.switchingTabs()).toBe(false)
				}),
			{ desktop: { platform: "darwin" } },
		))
})
