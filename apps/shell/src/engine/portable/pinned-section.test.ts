import { Effect } from "effect"
import { expect, it } from "vitest"
import { withBrowser } from "./test-browser.ts"

it("keeps Pinned folded after a real profile save and restart without removing its tabs", () =>
	withBrowser(
		(browser) =>
			Effect.sync(() => {
				browser.openTab("https://kept.example/", true, "Pinned")
				const id = browser.state().activeProfileId
				browser.run({ _tag: "TogglePinnedSection", id })
				expect(browser.state().profiles.find((profile) => profile.id === id)?.pinnedCollapsed).toBe(
					true,
				)
			}),
		{
			afterRestart: (browser) =>
				Effect.sync(() => {
					const id = browser.state().activeProfileId
					const current = () => browser.state().profiles.find((profile) => profile.id === id)
					expect(current()?.pinnedCollapsed).toBe(true)
					expect(browser.state().tabs).toContainEqual(
						expect.objectContaining({ zone: "Pinned", url: "https://kept.example/" }),
					)
					browser.run({ _tag: "TogglePinnedSection", id })
					expect(current()?.pinnedCollapsed).toBe(false)
				}),
		},
	))
