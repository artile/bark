import { Effect } from "effect"
import { expect, it } from "vitest"
import { runeFlow, waitForPatch } from "./flow.ts"

const history = [
	{ title: "Work", url: "https://notes.example/work", lastVisit: 1_700_000_000_000, favicon: null },
	{ title: "Home", url: "https://notes.example/home", lastVisit: 1_600_000_000_000, favicon: null },
]

it("routes ⌘Y, search, deletion and reopening through Rune's trusted History surface", () =>
	runeFlow(
		({ browser, memory, overlay, fill, click, control, press, capture }) =>
			Effect.gen(function* () {
				const main = memory.commands
					.filter((cmd) => cmd.op === "window")
					.find((cmd) => cmd.role === "main")!
				expect(main.shortcuts).toContain("⌘Y")
				memory.emit({ _tag: "Shortcut", id: main.id, key: "⌘Y" })
				const field = yield* control("Search history")
				expect(overlay.nodes.get(field)?.attrs).toMatchObject({ autofocus: "1", navigate: "1" })
				const list = yield* control("visit-list")
				expect(overlay.nodes.get(list)?.attrs).toMatchObject({ scroll: "1", shrink: "1" })
				yield* control("Remove visit to Home")
				yield* control("Remove visit to Work")
				capture("browsing-history")
				yield* click("Remove visit to Work")
				yield* waitForPatch(() => expect(overlay.doc.find("Remove visit to Work")).toBeUndefined())
				yield* control("Remove visit to Home")
				yield* fill("Search history", "notes.example/home")
				yield* waitForPatch(() => expect(overlay.doc.find("Remove visit to Home")).toBeUndefined())
				yield* control("Remove visit to Home")
				yield* press("Search history", "Enter")
				yield* waitForPatch(() => {
					expect(browser.state().overlay).toBeNull()
					expect(browser.state().tabs.some((tab) => tab.url === "https://notes.example/home")).toBe(
						true,
					)
				})
			}),
		{ history },
	))
