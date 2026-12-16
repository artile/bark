import { waitFor } from "./wait-for.ts"
import { type BrowserState, MenuId, PromptId } from "@bark/protocol"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import { documentFixture, sidebar } from "./fixture.ts"
import type { Patch } from "./Host.ts"
import { hungBox } from "./Popovers.ts"

const WINDOW = { width: 1440, height: 900 }

function projected(patches: readonly string[]) {
	const items = new Map<number, Patch["put"][number]>()
	for (const line of patches) {
		// SAFETY: every line the document writes for its surface is one encoded `Patch`.
		const patch = JSON.parse(line) as Patch
		for (const id of patch.drop) items.delete(id)
		for (const item of patch.put) items.set(item.id, item)
	}
	return items
}

const site: NonNullable<BrowserState["site"]> = {
	origin: "https://example.org",
	permissions: { Camera: "Allow", Microphone: "Ask", Location: "Block", Notifications: "Ask", Apps: "Ask" },
	muted: false,
	zoom: 100,
	boostHost: "example.org",
	boost: null,
}

it("hangs a panel centred under its point, 8 inside the window and its arrow clear of both corners", () => {
	expect(hungBox(700, 60, 304, WINDOW)).toEqual({ left: 548, top: 77, maxHeight: 811, arrow: 152 })
	// Too near a side, the panel stops 8 short of it and the arrow moves along its top edge.
	expect(hungBox(30, 60, 304, WINDOW)).toMatchObject({ left: 8, arrow: 26 })
	expect(hungBox(1420, 60, 304, WINDOW)).toMatchObject({ left: 1128, arrow: 278 })
	// It leaves 12 at the window's foot, however little that is.
	expect(hungBox(700, 890, 304, WINDOW).maxHeight).toBe(1)
})

it("lets the site controls be as tall as their sections, scrolling them in a short window", async () => {
	const anchor = { x: 1400, y: 50, width: 28, height: 28 }
	const { doc, patches } = documentFixture("view=overlay", {
		...sidebar(1),
		overlay: { _tag: "SiteControls", anchor },
		site,
	})
	try {
		await waitFor(() => expect(doc.find("site-popover")).toBeDefined())
		const items = projected(patches)
		const panel = items.get(doc.find("site-popover")!)!.attrs
		// No height of its own: fewer rows make a shorter panel, and the window only limits it.
		expect(panel.height).toBeUndefined()
		expect(panel).toMatchObject({ left: "1128", top: "95", width: "304", radius: "16", maxHeight: "793" })
		expect(items.get(doc.find("site-scroll")!)!.attrs).toMatchObject({ scroll: "1", shrink: "1" })
		// The arrow stays clear of the upper right corner, and the panel grows out of its tip.
		const arrow = items.get(doc.find("site-arrow")!)!.attrs
		expect(arrow).toMatchObject({ left: "260", top: "-14", glyph: "site-arrow" })
		expect(panel.pivot).toBe(278 / 304 + " 0")
		expect(panel.rise).toBe("14")
		expect(items.get(doc.find("site-row")!)?.attrs).toMatchObject({ height: "46", radius: "8" })
		expect(items.get(doc.find("site-row-icon")!)?.attrs).toMatchObject({ width: "34", height: "34" })
	} finally {
		doc.dispose()
	}
})

it("offers an extension's pin half there under the pointer, and keeps a pinned one solid", async () => {
	const extension = (id: string, name: string, pinned: boolean) => ({ id, name, version: "1", pinned })
	const { doc, patches } = documentFixture("view=overlay", {
		...sidebar(1),
		overlay: { _tag: "SiteControls", anchor: { x: 650, y: 20, width: 28, height: 28 } },
		extensions: [extension("a", "Blocker", true), extension("b", "Reader", false)],
		site,
	})
	try {
		await waitFor(() => expect(doc.find("site-pin")).toBeDefined())
		const pins = [...projected(patches).values()].filter((item) => item.attrs.class?.includes("site-pin"))
		// `.site-extension:hover .site-pin { opacity: 0.5 }`, and `.pinned` is always 1.
		expect(pins.map((pin) => pin.attrs.reveal)).toEqual([undefined, "0.5"])
	} finally {
		doc.dispose()
	}
})

it("draws a prompt with no arrow when its address is in the hidden sidebar", async () => {
	const prompt: NonNullable<BrowserState["prompt"]> = {
		id: PromptId.make("p1"),
		origin: "https://meet.example.org",
		embedder: "https://portal.example.org",
		permissions: ["Camera"],
		link: null,
	}
	const shown = { ...sidebar(1), overlay: { _tag: "PermissionPrompt" as const }, prompt }
	const { doc, patches, state } = documentFixture("view=overlay", shown)
	try {
		await waitFor(() => expect(doc.find("prompt-popover")).toBeDefined())
		const attrs = (name: string) => projected(patches).get(doc.find(name)!)!.attrs
		const arrow = doc.find("site-arrow")!
		expect(projected(patches).get(arrow)!.attrs.hidden).toBeUndefined()
		expect(attrs("prompt-popover").width).toBe("320")
		// The paragraphs keep the browser's margins: each block 14 under the last, the answers 16.
		expect(attrs("prompt-text")).toMatchObject({ "margin-top": "14", rich: "1" })
		expect(attrs("prompt-frame")["margin-top"]).toBe("14")
		expect(attrs("prompt-buttons")).toMatchObject({ "margin-top": "16", columns: "3" })
		state({ ...shown, sidebarVisible: false })
		await waitFor(() => expect(projected(patches).get(arrow)!.attrs.hidden).toBe("1"))
		expect(attrs("prompt-popover")).toMatchObject({ left: "8", top: "12" })
	} finally {
		doc.dispose()
	}
})

it("scrolls a long menu to the row the arrow keys reach", async () => {
	const items = Array.from({ length: 60 }, (_, index) => ({
		_tag: "Action" as const,
		id: index,
		label: "Page " + index,
		enabled: true,
		checked: null,
	}))
	const { doc, controls, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Menu" },
		menu: { id: MenuId.make(1), label: "History", x: 300, y: 200, viewport: WINDOW, items },
	})
	try {
		await waitFor(() => expect(doc.find("Page 59")).toBeDefined())
		const menu = projected(patches).get(doc.find("bark-menu")!)!.attrs
		// Taller than the window, it is cut 8 short of the foot and scrolls.
		expect(menu).toMatchObject({ top: "8", maxHeight: "884", scroll: "1" })
		doc.input({ id: 0, kind: "keydown", value: "ArrowUp" })
		await waitFor(() =>
			expect(controls.map((line) => JSON.parse(line))).toContainEqual(
				expect.objectContaining({ action: "scroll", data: String(doc.find("Page 59")) }),
			),
		)
		expect(projected(patches).get(doc.find("Page 59")!)!.attrs.fill).toBe("tile-hover")
	} finally {
		doc.dispose()
	}
})

it("sets the find bar 16 into its fitted view, with a field as tall as the bar", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Find", request: 1, searched: true, matches: 0, active: 0 },
	})
	try {
		await waitFor(() => expect(doc.find("find-bar")).toBeDefined())
		const items = projected(patches)
		expect(items.get(doc.find("find-bar")!)!.attrs).toMatchObject({
			left: "16",
			top: "16",
			width: "340",
			height: "44",
			fill: "sheet",
			shadow: "bar",
		})
		const bar = items.get(doc.find("find-bar")!)!
		const field = bar.children.map((id) => items.get(id)!).find((item) => item.tag === "input")!.attrs
		const pad = String((44 - 14 * 1.3) / 2)
		expect(field).toMatchObject({ "padding-top": pad, "padding-bottom": pad, caret: "ink-accent" })
		expect(field.fill).toBeUndefined()
	} finally {
		doc.dispose()
	}
})
