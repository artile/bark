import { MenuId, type OpenMenu } from "@bark/protocol"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { TestHost } from "@effect/ui/testing"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { MENU_EXIT_MS } from "./overlay-exit.ts"
import { Overlay } from "./Overlay.ts"
import { overlayHost } from "./test-overlay.ts"
import { TestShell, testBrowser, testShell } from "./test-shell.ts"

const menu: OpenMenu = {
	id: MenuId.make(1),
	label: "Tab",
	x: 639,
	y: 400,
	viewport: { width: 640, height: 410 },
	items: [
		{
			_tag: "Submenu",
			label: "Move to Folder",
			enabled: true,
			items: [{ _tag: "Action", label: "Design", enabled: true, checked: null, id: 2 }],
		},
	],
}

const mount = Effect.gen(function* () {
	const shell = yield* TestShell
	const play = yield* HtmlPlay.make(Overlay, {})
	yield* shell.state({ ...testBrowser, overlay: { _tag: "Menu" }, menu })
	return { play, shell }
})

const run = <E>(program: Effect.Effect<void, E, Effect.Services<typeof mount>>) =>
	program.pipe(
		Effect.scoped,
		Effect.provide(Layer.mergeAll(overlayHost, testShell(), TestClock.layer())),
		Effect.runPromise,
	)

const parent = HtmlLocator.role("menuitem", { name: "Move to Folder" })
const child = HtmlLocator.role("menuitem", { name: "Design" })

it("distinguishes keyboard focus from expansion and fades all columns together", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* play.keydown("document", "ArrowDown")
			yield* play.expect(parent).toHaveAttribute("aria-expanded", "false")
			yield* play.keydown("document", "ArrowRight")
			yield* play.expect(parent).toHaveAttribute("aria-expanded", "true")
			yield* play.expect(child).toExist()
			yield* play.keydown("document", "Enter")
			yield* shell.state(testBrowser)
			yield* TestHost.settle
			yield* TestClock.adjust(MENU_EXIT_MS - 1)
			yield* play.expect(child).toExist()
			yield* play.expect(parent).toExist()
			yield* TestClock.adjust(1)
			yield* TestHost.settle
			yield* play.expect(child).toBeAbsent()
			yield* play.expect(parent).toBeAbsent()
			expect(shell.sent).toEqual([
				{ _tag: "ChooseMenuItem", menu: menu.id, item: 2 },
				{ _tag: "FinishedOverlayExit" },
			])
		}),
	))

it("resets the submenu and ignores the old dismissal when another menu opens mid-fade", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* play.click(parent)
			yield* play.expect(child).toExist()
			yield* shell.state(testBrowser)
			yield* TestHost.settle
			yield* shell.state({
				...testBrowser,
				overlay: { _tag: "Menu" },
				menu: { ...menu, id: MenuId.make(2) },
			})
			yield* TestHost.settle
			yield* TestClock.adjust(MENU_EXIT_MS)
			yield* play.expect(parent).toHaveAttribute("aria-expanded", "false")
			yield* play.expect(child).toBeAbsent()
			yield* play.keydown("document", "Escape")
			expect(shell.sent).toEqual([{ _tag: "DismissMenu", menu: 2 }])
		}),
	))
