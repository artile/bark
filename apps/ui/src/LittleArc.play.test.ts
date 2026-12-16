import { LittleArcId } from "@bark/protocol"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { runPlay } from "./test-play.ts"
import { expect, it } from "vitest"
import { LittleArc } from "./LittleArc.ts"
import { TestShell, testBrowser } from "./test-shell.ts"

it("replays the latest state to a new toolbar and targets only its own window", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const id = LittleArcId.make("second")
			const page = {
				profile: testBrowser.activeProfileId,
				url: "https://example.org/",
				favicon: null,
				loading: false,
				canGoBack: true,
				canGoForward: false,
				toast: null,
			}
			yield* shell.state({
				...testBrowser,
				littleArcs: [
					{ ...page, id: LittleArcId.make("first"), title: "First page" },
					{ ...page, id, title: "Second page" },
				],
			})
			const play = yield* HtmlPlay.make(LittleArc, { id })
			yield* play.expect(Locator.text("Second page")).toExist()
			yield* play.expect(Locator.text("First page")).toBeAbsent()
			yield* play.click(HtmlLocator.role("button", { name: "Back" }))
			yield* play.click(HtmlLocator.role("button", { name: "Open in Bark" }))
			expect(shell.sent).toEqual([
				{ _tag: "NavigateLittleArc", id, navigation: "Back" },
				{ _tag: "OpenLittleArcInWindow", id },
			])
		}),
	))

it("updates Little Arc navigation and announces a copied link only in the owning window", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const id = LittleArcId.make("article")
			const page = {
				id,
				title: "Article",
				profile: testBrowser.activeProfileId,
				url: "https://example.org/article",
				favicon: null,
				loading: false,
				canGoBack: false,
				canGoForward: false,
				toast: null,
			}
			const play = yield* HtmlPlay.make(LittleArc, { id })
			yield* shell.state({ ...testBrowser, littleArcs: [page] })
			const forward = HtmlLocator.role("button", { name: "Forward" })
			yield* play.expect(forward).toHaveAttribute("disabled")
			yield* shell.state({ ...testBrowser, littleArcs: [{ ...page, canGoForward: true }] })
			yield* play.click(forward)
			yield* play.click(HtmlLocator.role("button", { name: "Reload" }))
			yield* play.click(HtmlLocator.role("button", { name: "Copy Link" }))
			expect(shell.sent).toEqual([
				{ _tag: "NavigateLittleArc", id, navigation: "Forward" },
				{ _tag: "NavigateLittleArc", id, navigation: "Reload" },
				{ _tag: "CopyLittleArcUrl", id },
			])
			const toast = { id: 1, kind: "CopiedUrl" } as const
			yield* shell.state({
				...testBrowser,
				littleArcs: [page, { ...page, id: LittleArcId.make("other"), toast }],
			})
			yield* play.expect(Locator.text("Copied Current URL")).toBeAbsent()
			yield* shell.state({ ...testBrowser, littleArcs: [{ ...page, toast }] })
			yield* play.expect(HtmlLocator.role("status")).toHaveText("Copied Current URL")
			yield* shell.state(testBrowser)
			yield* play.expect(forward).toBeAbsent()
		}),
	))
