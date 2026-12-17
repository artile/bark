import { expect, it } from "vitest"
import { Effect } from "effect"
import { sidebarFavoriteWidth } from "../favorites-grid.ts"
import { runeFlow, waitForPatch } from "./flow.ts"

type Item = {
	readonly id: number
	readonly attrs: Readonly<Record<string, string | undefined>>
	readonly children: ReadonlyArray<number>
}
const classesOf = (item: Item | undefined) => item?.attrs.class?.split(" ") ?? []

it("lifts a dragged tab onto the pointer as a row, and morphs it into a Favorite's tile over Favorites", () =>
	runeFlow(({ browser, shell, captureShell }) =>
		Effect.gen(function* () {
			browser.openTab("https://home.example/", true, "Favorite")
			browser.openTab("https://alpha.example/", true, "Today")
			const id = browser.openTab("https://travel.example/", true, "Today")
			const find = (test: (item: Item) => boolean) => [...shell.nodes.values()].find(test)
			const card = () => find((item) => classesOf(item).includes("drag-ghost"))
			const row = yield* waitForPatch(() => {
				const found = find((item) => item.attrs.label === "travel.example")
				if (found === undefined) throw new Error("Missing the travel.example row")
				return found.id
			})
			// The label is the row's button, which starts the drag of the row it is in.
			const lifted = Number(shell.nodes.get(row)?.attrs.dragSource)
			const sidebar = Number(find((item) => classesOf(item).includes("sidebar"))?.attrs.width)
			expect(card()).toBeUndefined()

			expect(shell.input({ id: row, kind: "dragstart" })).toBe(true)
			// Taken up from Today, it is a row as wide as the sidebar's, and its own row stays behind faded.
			// The card and the row are the same tab's, so what the tab becomes flies from the card.
			yield* waitForPatch(() => {
				expect(card()?.attrs.matched).toBe(id)
				expect(shell.nodes.get(lifted)?.attrs.matched).toBe(id)
				expect(classesOf(card())).not.toContain("drag-ghost-tile")
				expect(card()?.attrs).toMatchObject({ width: String(sidebar - 16), height: "36" })
				expect(classesOf(shell.nodes.get(lifted))).toContain("lifted")
				expect(shell.nodes.get(lifted)?.attrs.opacity).toBe("0.35")
			})
			captureShell("carried-0-row", ["carry 150 330 60 19"])

			const favorites = find((item) => classesOf(item).includes("favorites-zone"))
			expect(favorites).toBeDefined()
			expect(shell.input({ id: favorites!.id, kind: "dragover", x: 20, y: 10 })).toBe(true)
			const gap = () => find((item) => classesOf(item).includes("favorite-gap"))
			const grid = () => find((item) => classesOf(item).includes("favorites"))
			yield* waitForPatch(() => {
				// The grid makes room where it would land, past Home, and springs its tiles aside.
				expect(gap()).toBeDefined()
				expect(grid()?.children.at(-1)).toBe(gap()?.id)
				expect(grid()?.attrs).toMatchObject({ columns: "2", settle: "1" })
				expect(classesOf(card())).toContain("drag-ghost-tile")
				// As wide as a tile of the grid with it among the Favorites: Home and it, side by side.
				expect(card()?.attrs).toMatchObject({
					width: String(sidebarFavoriteWidth(2, sidebar)),
					height: "47",
				})
			})
			captureShell("carried-1-tile", ["carry 120 70 60 19"])

			const today = find((item) => classesOf(item).includes("today-zone"))
			expect(shell.input({ id: today!.id, kind: "dragover", x: 20, y: 10 })).toBe(true)
			yield* waitForPatch(() => {
				expect(classesOf(card())).not.toContain("drag-ghost-tile")
				expect(gap()).toBeUndefined()
				expect(grid()?.attrs.settle).toBeUndefined()
			})

			expect(shell.input({ id: row, kind: "dragend" })).toBe(true)
			yield* waitForPatch(() => {
				expect(card()).toBeUndefined()
				expect(classesOf(shell.nodes.get(lifted))).not.toContain("lifted")
			})
			expect(browser.state().tabs.find((tab) => tab.id === id)?.zone).toBe("Today")
		}),
	))
