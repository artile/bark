import { waitFor } from "./wait-for.ts"
import { ArchivedTabId, DownloadId } from "@bark/protocol"
import type { Patch } from "./Host.ts"
import { expect, it, vi } from "vitest"
import { PALETTE_EXIT_MS } from "../overlay-exit.ts"
import { testBrowser } from "../test-shell.ts"
import { documentFixture, littleState, sidebar } from "./fixture.ts"
import { runeDocument } from "./Document.ts"

it("mounts a document that failed once more, then says it failed rather than leaving it dead", () => {
	const failures: Array<string> = []
	const errors = vi.spyOn(console, "error").mockImplementation(() => {})
	const doc = runeDocument(
		7,
		() => {},
		() => {},
		undefined,
		undefined,
		undefined,
		(view) => failures.push(view),
	)
	try {
		// No such document: it fails each time it is mounted.
		doc.mount({ view: "missing" })
		expect(failures).toEqual(["missing"])
		expect(errors).toHaveBeenCalledTimes(2)
	} finally {
		doc.dispose()
		errors.mockRestore()
	}
})

it("routes the same Rune element keys to the owning Little Arc and ignores disabled navigation", async () => {
	const first = documentFixture("view=little&id=first", littleState)
	const second = documentFixture("view=little&id=second", littleState)
	try {
		await waitFor(() => {
			expect(first.doc.find("Back")).toBeDefined()
			expect(second.doc.find("Back")).toBeDefined()
		})
		const back = second.doc.find("Back")!
		expect(first.doc.find("Back")).toEqual(back)
		expect(second.doc.input({ kind: "click", id: second.doc.find("Forward")! })).toBe(false)
		second.doc.input({ kind: "click", id: back })
		first.doc.input({ kind: "click", id: first.doc.find("little-arc-open")! })
		await waitFor(() => {
			expect(first.commands).toEqual([{ _tag: "OpenLittleArcInWindow", id: "first" }])
			expect(second.commands).toEqual([{ _tag: "NavigateLittleArc", id: "second", navigation: "Back" }])
		})
		second.state({ ...littleState, littleArcs: littleState.littleArcs.slice(0, 1) })
		await waitFor(() => expect(second.doc.find("Back")).toBeUndefined())
		expect(second.doc.input({ kind: "click", id: back })).toBe(false)
	} finally {
		first.doc.dispose()
		second.doc.dispose()
	}
})

it("accepts native edits, hides a dismissed palette and routes subsequent keyboard input only to the menu", async () => {
	const { doc, state, commands } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		const name = "Search or enter URL"
		await waitFor(() => expect(doc.find(name)).toBeDefined())
		const field = doc.find(name)!
		doc.input({ id: field, kind: "input", value: "example.org" })
		await waitFor(() => expect(doc.find("example.org")).toEqual(field))
		doc.input({ id: field, kind: "input", value: "exam" })
		await waitFor(() => expect(doc.find("exam")).toEqual(field))
		state({
			...testBrowser,
			overlay: { _tag: "NewMenu", anchor: { x: 220, y: 600, width: 28, height: 28 } },
		})
		await waitFor(() => expect(doc.find("new-menu")).toBeDefined())
		expect(doc.input({ id: field, kind: "keydown", value: "Enter" })).toBe(false)
		doc.input({ id: 0, kind: "keydown", value: "ArrowUp" })
		await waitFor(() => expect(doc.find("highlighted")).toBeDefined())
		doc.input({ id: 0, kind: "keydown", value: "Enter" })
		await waitFor(() =>
			expect(commands.filter((command) => command._tag !== "FinishedOverlayExit")).toEqual([
				{ _tag: "RunAction", id: "NewTab" },
			]),
		)
	} finally {
		doc.dispose()
	}
})

it("replays repeated Little Arc confirmations and returns to the current page title", async () => {
	const { doc, state } = documentFixture("view=little&id=first", littleState)
	const copy = (id: number) =>
		state({
			...littleState,
			littleArcs: littleState.littleArcs.map((page) => ({ ...page, toast: { id, kind: "CopiedUrl" } })),
		})
	try {
		await waitFor(() => expect(doc.find("little-arc-page")).toBeDefined())
		copy(1)
		await waitFor(() => expect(doc.find("little-arc-toast")).toBeDefined())
		const first = doc.find("little-arc-toast")
		expect(doc.find("little-arc-page")).toBeUndefined()
		expect(doc.find("spark")).toBeDefined()
		copy(2)
		await waitFor(() => {
			expect(doc.find("little-arc-toast")).toBeDefined()
			expect(doc.find("little-arc-toast")).not.toBe(first)
		})
		state(littleState)
		await waitFor(() => expect(doc.find("little-arc-page")).toBeDefined())
		expect(doc.find("little-arc-toast")).toBeUndefined()
		expect(doc.find("spark")).toBeUndefined()
	} finally {
		doc.dispose()
	}
})

it("waits for the Rune cover and preserves the privacy decision when skipping the build", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
	const { doc, commands, state } = documentFixture("view=overlay", {
		...testBrowser,
		arcImport: { _tag: "NotFound" },
		chromiumImport: { _tag: "Ready", profiles: [] },
		overlay: { _tag: "Intro", onboarding: true },
	})
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		doc.coverDrawn()
		await waitFor(() => expect(doc.introPhase()).toBe("Building"))
		const key = (value: string) => doc.input({ kind: "keydown", value, id: 0 })
		key("Escape")
		await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
		const privacy = doc.find("Share anonymous usage")!
		doc.input({ id: privacy, kind: "click" })
		key("Enter")
		await waitFor(() => expect(doc.find("Dusk")).toBeDefined())
		expect(commands).toContainEqual({ _tag: "SetUsageSharing", enabled: false })
		expect(doc.input({ id: privacy, kind: "click" })).toBe(false)
		doc.input({ id: doc.find("Start Browsing")!, kind: "click" })
		await waitFor(() => expect(doc.introPhase()).toBe("Returning"))
		await vi.advanceTimersByTimeAsync(520)
		await waitFor(() => expect(commands).toContainEqual({ _tag: "CloseOverlay" }))
		state(testBrowser)
		await waitFor(() => expect(doc.introPhase()).toBe("Opening"))
		await vi.advanceTimersByTimeAsync(1000)
		await waitFor(() => expect(doc.introPhase()).toBe(""))
	} finally {
		vi.useRealTimers()
		doc.dispose()
	}
})

it("imports only the Chromium data selected in native onboarding and can continue during import", async () => {
	const initial = {
		...testBrowser,
		overlay: { _tag: "Intro" as const, onboarding: true },
		arcImport: { _tag: "NotFound" as const },
		chromiumImport: {
			_tag: "Ready" as const,
			profiles: [
				{
					id: "work",
					name: "Work",
					browser: "Chrome" as const,
					bookmarks: 3,
					bookmarksProblem: null,
					history: true,
				},
			],
		},
	}
	const { doc, commands, state } = documentFixture("view=overlay", initial)
	const click = async (name: string) => {
		await waitFor(() => expect(doc.find(name), name).toBeDefined())
		doc.input({ kind: "click", id: doc.find(name)! })
	}
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		doc.input({ kind: "keydown", value: "Escape", id: 0 })
		await click("Get Started")
		await click("History")
		await click("Import 3 Bookmarks")
		await waitFor(() =>
			expect(commands).toContainEqual({
				_tag: "ImportFromChromium",
				selection: { profileId: "work", bookmarks: true, history: false },
			}),
		)
		state({ ...initial, chromiumImport: { _tag: "Importing", step: "Bookmarks" } })
		await click("Continue")
		await waitFor(() => expect(doc.find("Dusk")).toBeDefined())
		expect(commands.filter((c) => c._tag === "ImportFromChromium")).toHaveLength(1)
	} finally {
		doc.dispose()
	}
})

it("releases Peek input once and restores it when a palette interrupts its exit", async () => {
	const { doc, state, controls } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Peek" },
		peek: {
			url: "https://example.org",
			title: "Preview",
			loading: false,
			frame: { x: 120, y: 80, width: 900, height: 600 },
		},
	})
	try {
		await waitFor(() => expect(doc.find("peek-card")).toBeDefined())
		state(testBrowser)
		state(testBrowser)
		state({ ...testBrowser, overlay: { _tag: "Palette", mode: "NewTab" } })
		await waitFor(() => expect(doc.find("Search or enter URL")).toBeDefined())
		state(testBrowser)
		state({
			...testBrowser,
			overlay: { _tag: "NewMenu", anchor: { x: 10, y: 30, width: 20, height: 20 } },
		})
		await waitFor(() => expect(doc.find("new-menu")).toBeDefined())
		const hitTest = { op: "control", id: 3, action: "hitTest" }
		expect(controls.filter((line) => line.includes('"hitTest"')).map((line) => JSON.parse(line))).toEqual(
			[
				{ ...hitTest, data: "capture" },
				{ ...hitTest, data: "pass" },
				{ ...hitTest, data: "capture" },
				{ ...hitTest, data: "pass", duration: PALETTE_EXIT_MS / 1000 },
				{ ...hitTest, data: "capture" },
			],
		)
	} finally {
		doc.dispose()
	}
})

it("fades the last frame of each overlay that borrows the palette's layer, and of no other", async () => {
	const { doc, state, controls } = documentFixture("view=overlay", testBrowser)
	const closed = () => controls.map((line) => JSON.parse(line)).filter((line) => line.data === "pass")
	try {
		const overlays = [
			{ _tag: "Palette", mode: "NewTab" },
			{ _tag: "Archive" },
			{ _tag: "Shortcuts" },
			{ _tag: "Feedback", sending: false, failed: false },
			{ _tag: "Settings", section: null },
			{ _tag: "NewMenu", anchor: { x: 10, y: 30, width: 20, height: 20 } },
		] as const
		await waitFor(() => expect(closed()).toHaveLength(1))
		for (const [index, overlay] of overlays.entries()) {
			state({ ...testBrowser, overlay })
			state(testBrowser)
			await waitFor(() => expect(closed()).toHaveLength(index + 2))
		}
		// The document starts closed, then each overlay closes in turn.
		expect(closed().map((line) => line.duration)).toEqual([
			undefined,
			...overlays.map((overlay) => (overlay._tag === "NewMenu" ? undefined : PALETTE_EXIT_MS / 1000)),
		])
	} finally {
		doc.dispose()
	}
})

it("tells an anchored panel the point it hangs from, in units of its own box", async () => {
	const anchor = { x: 300, y: 600, width: 28, height: 28 }
	const { doc, state, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "NewMenu", anchor },
	})
	const hangs = (name: string) => {
		const { left, top, width, height, pivot, rise } = projected(patches).get(doc.find(name)!)!.attrs
		const [x, y] = pivot!.split(" ").map(Number)
		// A panel as tall as its content names its top edge, and how far over it the point stands.
		const down = y === 0 ? -Number(rise ?? 0) : y! * Number(height)
		return [Number(left) + x! * Number(width), Number(top) + down]
	}
	try {
		// The new menu's arrow tip, 4 above the plus's top middle (`.new-menu`'s `transform-origin`).
		await waitFor(() => expect(doc.find("new-menu")).toBeDefined())
		expect(hangs("new-menu")).toEqual([314, 596])
		// The site controls' arrow tip, 3 under the sliders button's bottom middle (`.site-layer`).
		state({
			...sidebar(1),
			overlay: { _tag: "SiteControls", anchor },
			site: {
				origin: "https://example.org",
				permissions: {
					Camera: "Ask",
					Microphone: "Ask",
					Location: "Ask",
					Notifications: "Ask",
					Apps: "Ask",
				},
				muted: false,
				darkMode: false,
				darkModeSetting: "Auto",
				zoom: 100,
				boostHost: "example.org",
				boost: null,
			},
		})
		await waitFor(() => expect(doc.find("site-popover")).toBeDefined())
		const [x, y] = hangs("site-popover")
		expect([x, y]).toEqual([expect.closeTo(314, 6), expect.closeTo(631, 6)])
	} finally {
		doc.dispose()
	}
})

function projected(patches: readonly string[]) {
	const items = new Map<number, Patch["put"][number]>()
	for (const line of patches) {
		const patch: Patch = JSON.parse(line)
		for (const id of patch.drop) items.delete(id)
		for (const item of patch.put) items.set(item.id, item)
	}
	return items
}

it("keeps the palette query focused while a visible completion is accepted and cleared", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...sidebar(3),
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		await waitFor(() => expect(doc.find("Search or enter URL")).toBeDefined())
		const field = doc.find("Search or enter URL")!
		expect(projected(patches).get(field)?.attrs).toMatchObject({ navigate: "1", autofocus: "1" })
		expect(projected(patches).get(field)?.attrs.completion).toBeUndefined()
		doc.input({ id: field, kind: "input", value: "exam" })
		await waitFor(() => expect(doc.find("ts-searchField-rest")).toBeDefined())
		const items = projected(patches)
		expect(items.get(field)?.attrs.completion).toBe("ple.org")
		expect(items.get(doc.find("ts-searchField-completion")!)?.attrs).toMatchObject({
			absolute: "1",
			inert: "1",
		})
		// `white-space: pre` and the input's exact type: the typed spacer and suffix inherit size/weight/tracking
		// from the completion container even though it started `hidden` at mount.
		for (const part of ["ts-searchField-typed", "ts-searchField-rest"]) {
			const [text] = items.get(doc.find(part)!)?.children ?? []
			expect(items.get(text!)?.attrs).toMatchObject({
				pre: "1",
				size: "17",
				weight: "400",
				tracking: "-0.17",
			})
		}
		doc.input({ id: field, kind: "keydown", value: "Tab" })
		await waitFor(() => expect(projected(patches).get(field)?.attrs.value).toBe("example.org"))
		expect(doc.find("ts-searchField-completion")).toBeUndefined()
		expect(projected(patches).get(field)?.attrs.completion).toBeUndefined()
	} finally {
		doc.dispose()
	}
})

it("moves the Archive highlight from the focused search field and restores that row", async () => {
	const { doc, patches, commands } = documentFixture("view=overlay", {
		...testBrowser,
		archive: {
			...testBrowser.archive,
			tabs: ["first", "second"].map((title) => ({
				title,
				id: ArchivedTabId.make(title),
				url: "https://example.org/" + title,
				favicon: null,
				archivedAt: 0,
				reason: "Archived",
			})),
		},
		overlay: { _tag: "Archive" },
	})
	try {
		await waitFor(() => expect(doc.find("Search the Archive")).toBeDefined())
		const field = doc.find("Search the Archive")!
		expect(projected(patches).get(field)?.attrs).toMatchObject({ navigate: "1", autofocus: "1" })
		doc.input({ id: field, kind: "keydown", value: "ArrowDown" })
		doc.input({ id: field, kind: "keydown", value: "Enter" })
		await waitFor(() => expect(commands).toContainEqual({ _tag: "RestoreArchivedTab", id: "second" }))
	} finally {
		doc.dispose()
	}
})

it("drops only the shortcut from a narrow Little Arc and brings it back when the window grows", async () => {
	const { doc, patches } = documentFixture("view=little&id=first", littleState)
	try {
		await waitFor(() => expect(doc.find("little-arc-keys")).toBeDefined())
		doc.resize({ width: 420, height: 520 })
		await waitFor(() => expect(doc.find("little-arc-keys")).toBeUndefined())
		// The web's toolbar keeps the address at every width: the title is what gives way.
		expect(doc.find("little-arc-address")).toBeDefined()
		const narrow = projected(patches)
		expect(narrow.get(doc.find("little-arc-site")!)?.attrs.clip).toBe("1")
		expect(narrow.get(doc.find("little-arc-title")!)?.attrs).toMatchObject({ givesWay: "1", clip: "1" })
		expect(narrow.get(doc.find("little-arc-address")!)?.attrs.shrink).toBe("1")
		expect(narrow.get(doc.find("little-arc-open")!)?.attrs["padding-right"]).toBe("10")
		doc.resize({ width: 900, height: 520 })
		await waitFor(() => expect(doc.find("little-arc-keys")).toBeDefined())
		expect(projected(patches).get(doc.find("little-arc-open")!)?.attrs["padding-right"]).toBe("4")
	} finally {
		doc.dispose()
	}
})

it("shows one app icon check and moves it with the chosen artwork", async () => {
	const initial = { ...testBrowser, overlay: { _tag: "Settings", section: "Appearance" } as const }
	const { doc, patches, state, commands } = documentFixture("view=overlay", initial)
	const selected = () => {
		const items = projected(patches)
		const checks = [...items.values()].filter((item) => item.attrs.part === "settings-app-icon-check")
		expect(checks).toHaveLength(1)
		const picture = [...items.values()].find((item) => item.children.includes(checks[0]!.id))!
		return picture.children.map((id) => items.get(id)?.attrs.src).find(Boolean)
	}
	try {
		await waitFor(() => expect(doc.find("Gold")).toBeDefined())
		const swatches = [...projected(patches).values()].filter(
			(item) => item.attrs.part === "settings-theme-swatch",
		)
		expect(swatches.length).toBeGreaterThan(0)
		for (const { attrs } of swatches) {
			expect(attrs.fill).toBeDefined()
			expect(attrs.end).toBeDefined()
		}
		expect(selected()).toBe("./app-icons/Default.webp")
		doc.input({ id: doc.find("Gold")!, kind: "click" })
		await waitFor(() => expect(commands).toContainEqual({ _tag: "SetAppIcon", icon: "Gold" }))
		state({ ...initial, appIcon: "Gold" })
		await waitFor(() => expect(selected()).toBe("./app-icons/Gold.webp"))
		expect(projected(patches).get(doc.find("settings-app-icon-hero")!)?.attrs).toMatchObject({
			width: "64",
			height: "64",
			src: "./app-icons/Gold.webp",
		})
	} finally {
		doc.dispose()
	}
})

it("expands the download preview without moving its bottom edge or losing the close action", async () => {
	const open = { _tag: "Downloads", expanded: false, anchor: null } as const
	const { doc, patches, state, commands } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: open,
	})
	const card = () => projected(patches).get(doc.find("dl-card")!)!.attrs
	try {
		await waitFor(() => expect(doc.find("dl-show-all")).toBeDefined())
		const preview = card()
		doc.input({ kind: "click", id: doc.find("dl-show-all")! })
		await waitFor(() =>
			expect(commands).toContainEqual({ _tag: "OpenDownloads", anchor: null, expanded: true }),
		)
		state({ ...testBrowser, overlay: { ...open, expanded: true } })
		await waitFor(() => expect(doc.find("dl-header")).toBeDefined())
		expect(Number(card().width)).toBeGreaterThan(Number(preview.width))
		expect(Number(card().top) + Number(card().height)).toBe(Number(preview.top) + Number(preview.height))
		doc.input({ kind: "click", id: doc.find("Close")! })
		await waitFor(() => expect(commands).toContainEqual({ _tag: "CloseOverlay" }))
	} finally {
		doc.dispose()
	}
})

it.each(["meta", "ctrl"])(
	"routes %s + Enter from the native Feedback editor exactly once",
	async (modifier) => {
		const { doc, commands } = documentFixture("view=overlay", {
			...testBrowser,
			overlay: { _tag: "Feedback", sending: false, failed: false },
		})
		try {
			await waitFor(() => expect(doc.find("feedback-details")).toBeDefined())
			doc.input({ id: doc.find("feedback-field")!, kind: "input", value: "Sidebar width" })
			await waitFor(() => expect(doc.find("Sidebar width")).toBeDefined())
			const id = doc.find("feedback-details")!
			doc.input({ id, kind: "keydown", value: "Enter" })
			expect(commands).toHaveLength(0)
			doc.input({ id, kind: "keydown", value: "Enter", [modifier]: true })
			await waitFor(() =>
				expect(commands).toEqual([
					expect.objectContaining({ _tag: "SubmitFeedback", title: "Sidebar width" }),
				]),
			)
		} finally {
			doc.dispose()
		}
	},
)

it("hands a panel recipe's colour and font down to nested labels, as CSS inherits them", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...sidebar(3),
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		await waitFor(() => expect(doc.find("ts-item-detail")).toBeDefined())
		const items = new Map<number, Patch["put"][number]>()
		// SAFETY: the fixture records the patches this host serialized for the native process.
		for (const line of patches)
			for (const item of (JSON.parse(line) as Patch).put) items.set(item.id, item)
		const all = [...items.values()]
		const named = (name: string) =>
			all.find(
				(item) =>
					item.attrs.part === name ||
					[item.attrs.class, item.attrs.states].join(" ").split(" ").includes(name),
			)
		const label = (item: Patch["put"][number] | undefined) =>
			item?.children.map((id) => items.get(id)).find((child) => child?.tag === "text")
		expect(named("ts-sheet-panel")?.attrs).toMatchObject({
			fill: "ink-palette",
			shadow: "palette",
			panel: "1",
		})
		expect(named("ts-sheet-backdrop")?.attrs.fill).toBe("scrim")
		expect(label(named("ts-item-detail"))?.attrs).toMatchObject({ color: "ink-muted", size: "13" })
		expect(label(named("ts-item-title"))?.attrs.color).toBe("ink-text")
		const cap = all.find((item) => item.tag === "kbd")
		// A key in the palette's hints: its own, larger cap.
		expect(cap?.attrs).toMatchObject({ height: "22", minWidth: "22", fill: "ink-text@0.04" })
		const glyph = cap?.children.map((id) => items.get(id)).find((child) => child !== undefined)
		const text = glyph?.tag === "text" ? glyph : label(glyph)
		expect(text?.attrs).toMatchObject({ color: "ink-muted", size: "12", numeric: "tabular" })
	} finally {
		doc.dispose()
	}
})

it("names a replaced selection an insertion, so the palette keeps completing what was typed", async () => {
	const { doc } = documentFixture("view=overlay", {
		...sidebar(3),
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		await waitFor(() => expect(doc.find("Search or enter URL")).toBeDefined())
		const field = doc.find("Search or enter URL")!
		doc.input({ id: field, kind: "input", value: "example.org/1", inputType: "insertText" })
		await waitFor(() => expect(doc.find("example.org/1")).toEqual(field))
		// Typed over the whole query: shorter than before, and still typing.
		doc.input({ id: field, kind: "input", value: "exam", inputType: "insertText" })
		await waitFor(() => expect(doc.find("ts-searchField-rest")).toBeDefined())
		doc.input({ id: field, kind: "input", value: "exa", inputType: "deleteContentBackward" })
		await waitFor(() => expect(doc.find("exa")).toEqual(field))
		expect(doc.find("ts-searchField-rest")).toBeUndefined()
	} finally {
		doc.dispose()
	}
})

it("takes a kept Settings page out of the native tree while another section shows, and draws it again as it was", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Settings", section: "Shortcuts" },
	})
	try {
		await waitFor(() => expect(doc.find("Search shortcuts")).toBeDefined())
		const field = doc.find("Search shortcuts")!
		doc.input({ id: field, kind: "input", value: "command e" })
		await waitFor(() => expect(doc.find("command e")).toEqual(field))
		doc.input({ id: doc.find("About")!, kind: "click" })
		await waitFor(() => expect(doc.find("Search shortcuts")).toBeUndefined())
		expect(doc.find("command e")).toBeUndefined()
		expect([...projected(patches).keys()]).not.toContain(field)
		doc.input({ id: doc.find("Shortcuts")!, kind: "click" })
		// What was typed in its search is there again, and the native side has the page's parts once more.
		await waitFor(() => expect(doc.find("command e")).toEqual(field))
		expect(projected(patches).get(field)?.attrs.value).toBe("command e")
	} finally {
		doc.dispose()
	}
})

it("gives a key to the focused part, then the document, and presses a button only when neither took it", async () => {
	const { doc, commands, controls, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Settings", section: null },
	})
	try {
		await waitFor(() => expect(doc.find("Appearance")).toBeDefined())
		const items = projected(patches)
		const general = doc.find("General")!
		const appearance = doc.find("Appearance")!
		// One Tab stop for the list of sections: the arrows move within it.
		expect(items.get(general)?.attrs.tabindex).toBe("0")
		expect(items.get(appearance)?.attrs.tabindex).toBe("-1")
		doc.input({ id: general, kind: "keydown", value: "ArrowDown" })
		await waitFor(() =>
			expect(controls.map((line) => JSON.parse(line))).toContainEqual(
				expect.objectContaining({ action: "focus", data: String(appearance) }),
			),
		)
		expect(commands).toEqual([])
		const close = doc.find("Close")!
		expect(doc.input({ id: close, kind: "keydown", value: "Enter", meta: true })).toBe(true)
		expect(commands).toEqual([])
		doc.input({ id: close, kind: "keydown", value: "Enter" })
		await waitFor(() => expect(commands).toEqual([{ _tag: "CloseOverlay" }]))
	} finally {
		doc.dispose()
	}
})

it("presses the sheet's main button for Return wherever the keyboard is, and only once", async () => {
	const { doc, commands, patches } = documentFixture("view=overlay", {
		...testBrowser,
		arcImport: { _tag: "NotFound" },
		overlay: { _tag: "ArcImport" },
	})
	try {
		await waitFor(() => expect(doc.find("arc-sheet")).toBeDefined())
		// The sheet takes focus itself, so Return is not the first button's.
		expect(projected(patches).get(doc.find("arc-sheet")!)?.attrs.tabindex).toBe("-1")
		doc.input({ id: 0, kind: "keydown", value: "Enter" })
		await waitFor(() => expect(commands).toEqual([{ _tag: "CloseOverlay" }]))
		// On a focused button the document still answers, and cancels that button's own press.
		doc.input({ id: doc.find("arc-button")!, kind: "keydown", value: "Enter" })
		await waitFor(() => expect(commands).toHaveLength(2))
		await new Promise((resolve) => setTimeout(resolve, 30))
		expect(commands).toHaveLength(2)
	} finally {
		doc.dispose()
	}
})

it("sends a sync request from Settings on its own channel, never as a command", async () => {
	const { doc, commands, syncs } = documentFixture("view=overlay", {
		...testBrowser,
		sync: { connected: true, busy: false, lastSync: null, problem: null },
		overlay: { _tag: "Settings", section: "Profiles" },
	})
	try {
		await waitFor(() => expect(doc.find("Sync now")).toBeDefined())
		doc.input({ id: doc.find("Sync now")!, kind: "click" })
		await waitFor(() => expect(syncs).toEqual([{ _tag: "Now" }]))
		expect(commands).toEqual([])
	} finally {
		doc.dispose()
	}
})

it("draws no control for what the host says it cannot do, and every one where it can", async () => {
	const site = {
		origin: "https://example.org",
		permissions: { Camera: "Ask", Microphone: "Ask", Location: "Ask", Notifications: "Ask", Apps: "Ask" },
		muted: false,
		darkMode: false,
		darkModeSetting: "Auto",
		zoom: 100,
		boostHost: "example.org",
		boost: null,
	} as const
	const anchor = { x: 300, y: 600, width: 28, height: 28 }
	const settings = { ...testBrowser, overlay: { _tag: "Settings", section: "General" } as const }
	const controls = { ...sidebar(1), overlay: { _tag: "SiteControls", anchor } as const, site }
	const limits = {
		unsupported: [
			"DevTools",
			"UiDevTools",
			"ViewSource",
			"PictureInPicture",
			"Sound",
			"SitePermissions",
			"AgentControl",
			"QuitConfirmation",
			"AppIcon",
			"Updates",
		],
	} as const
	const { doc, state, patches } = documentFixture("view=overlay", settings)
	const texts = () => [...projected(patches).values()].map((item) => item.text)
	try {
		await waitFor(() => expect(doc.find("Open Archive")).toBeDefined())
		expect(doc.find("Agents")).toBeDefined()
		expect(doc.find("Ask before quitting")).toBeDefined()
		state({ ...settings, ...limits })
		await waitFor(() => expect(doc.find("Ask before quitting")).toBeUndefined())
		expect(doc.find("Agents")).toBeUndefined()
		expect(doc.find("About")).toBeDefined()
		expect(doc.find("Open Archive")).toBeDefined()

		state({ ...settings, overlay: { _tag: "Settings", section: "About" } })
		await waitFor(() => expect(texts()).toContain("Software update"))
		state({ ...settings, ...limits, overlay: { _tag: "Settings", section: "About" } })
		await waitFor(() => expect(texts()).not.toContain("Software update"))
		expect(texts()).toContain("Keyboard shortcuts")

		state(controls)
		await waitFor(() => expect(doc.find("Developer Tools")).toBeDefined())
		expect(texts()).toEqual(expect.arrayContaining(["Camera", "Apps", "Sound", "Zoom"]))
		state({ ...controls, ...limits })
		await waitFor(() => expect(doc.find("Developer Tools")).toBeUndefined())
		expect(doc.find("Copy Link")).toBeDefined()
		expect(texts()).toContain("Zoom")
		expect(texts()).not.toContain("Camera")
		expect(texts()).not.toContain("Sound")
		// Asked on every engine, so what was answered is there to change.
		expect(texts()).toContain("Apps")
	} finally {
		doc.dispose()
	}
})

it("asks for a download's menu where it was right-clicked, for a host that draws the menu there", async () => {
	const { doc, commands } = documentFixture("view=overlay", {
		...testBrowser,
		downloads: [
			{
				id: DownloadId.make("d1"),
				name: "report.pdf",
				url: "https://example.org/report.pdf",
				state: "Completed",
				receivedBytes: 10,
				totalBytes: 10,
				startedAt: 0,
			},
		],
		overlay: { _tag: "Downloads", expanded: true, anchor: null },
	})
	try {
		await waitFor(() => expect(doc.find("dl-tile")).toBeDefined())
		doc.input({ kind: "contextmenu", id: doc.find("dl-tile")!, x: 120.4, y: 310.6 })
		await waitFor(() =>
			expect(commands).toEqual([{ _tag: "ShowDownloadMenu", id: "d1", x: 120, y: 311 }]),
		)
	} finally {
		doc.dispose()
	}
})

it("carries a finished download out by the button that fills its row, and still opens it on a click", async () => {
	const { doc, commands, patches } = documentFixture("view=overlay", {
		...testBrowser,
		downloads: [
			{
				id: DownloadId.make("d1"),
				name: "report.pdf",
				url: "https://example.org/report.pdf",
				state: "Completed",
				receivedBytes: 10,
				totalBytes: 10,
				startedAt: 0,
			},
		],
		overlay: { _tag: "Downloads", expanded: false, anchor: null },
	})
	try {
		await waitFor(() => expect(doc.find("dl-row")).toBeDefined())
		const row = doc.find("dl-row")!
		// The press lands on the button, the innermost part: the renderer is told whose drag it starts.
		// SAFETY: the fixture records the patches this host serialized for the native process.
		const items = patches.flatMap((line) => (JSON.parse(line) as Patch).put)
		const open = items.findLast((item) => item.attrs.class?.split(" ").includes("dl-open"))
		expect(open?.attrs.dragSource).toBe(String(row))
		doc.input({ kind: "dragstart", id: row })
		await waitFor(() => expect(commands).toEqual([{ _tag: "DragDownload", id: "d1" }]))
		doc.input({ kind: "click", id: open!.id })
		await waitFor(() => expect(commands).toContainEqual({ _tag: "OpenDownload", id: "d1" }))
	} finally {
		doc.dispose()
	}
})

it("updates permission rows and action feedback in an open site panel", async () => {
	const initial = {
		...sidebar(1),
		site: {
			origin: "https://example.org",
			muted: false,
			darkMode: false,
			darkModeSetting: "Auto",
			zoom: 100,
			boost: null,
			boostHost: "example.org",
			permissions: {
				Camera: "Ask",
				Microphone: "Ask",
				Location: "Ask",
				Notifications: "Ask",
				Apps: "Ask",
			},
		},
		overlay: { _tag: "SiteControls", anchor: { x: 160, y: 40, width: 28, height: 28 } },
	} as const
	const { doc, commands, state } = documentFixture("view=overlay", initial)
	try {
		const click = (name: string) => doc.input({ kind: "click", id: doc.find(name)! })
		// A row is named by what it says, as the web's accessible name joins its text.
		await waitFor(() => expect(doc.find("Camera Ask")).toBeDefined())
		click("Camera Ask")
		await waitFor(() =>
			expect(commands).toContainEqual({
				_tag: "SetSitePermission",
				permission: "Camera",
				setting: "Allow",
			}),
		)
		state({
			...initial,
			site: {
				...initial.site,
				permissions: { ...initial.site.permissions, Camera: "Allow", Microphone: "Block" },
			},
		})
		await waitFor(() => expect(doc.find("Camera Allowed")).toBeDefined())
		expect(doc.find("Microphone Blocked")).toBeDefined()
		click("Sound On")
		click("Zoom In")
		click("boost-row-button")
		click("Copy Link")
		await waitFor(() => expect(doc.find("Copied")).toBeDefined())
		expect(commands).toContainEqual({ _tag: "ToggleSiteMuted" })
		expect(commands).toContainEqual({ _tag: "ZoomSite", direction: "In" })
		expect(commands).toContainEqual({ _tag: "ZapElements" })
	} finally {
		doc.dispose()
	}
})

it("opens a clicked extension's popup from its row", async () => {
	const reader = { id: "reader", name: "Dark Reader", version: "1", pinned: false }
	const { doc, commands, patches } = documentFixture("view=overlay", {
		...sidebar(3),
		extensions: [reader],
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		await waitFor(() => expect(doc.find("Search or enter URL")).toBeDefined())
		const field = doc.find("Search or enter URL")!
		doc.input({ id: field, kind: "keydown", value: "Tab" })
		doc.input({ id: field, kind: "input", value: "dark", inputType: "insertText" })
		await waitFor(() => expect(patches.join("\n")).toContain("Extension: Dark Reader"))
		// Narrowed to the actions and typed, the extension's row is the only one.
		const row = doc.find("ts-item-control")!
		doc.input({ id: row, kind: "click", rect: [100, 200, 300, 40] })
		await waitFor(() =>
			expect(commands).toContainEqual(
				expect.objectContaining({
					_tag: "ActivateExtension",
					anchor: { x: 100, y: 200, width: 300, height: 40 },
				}),
			),
		)
	} finally {
		doc.dispose()
	}
})

it("sends a key control action on the native wire for doc.key", () => {
	const lines: Array<string> = []
	const doc = runeDocument(
		7,
		(line) => lines.push(line),
		() => {},
	)
	try {
		doc.key("Escape")
		doc.key("Enter")
		expect(lines.map((line) => JSON.parse(line))).toEqual([
			{ op: "control", id: 7, action: "key", data: "Escape" },
			{ op: "control", id: 7, action: "key", data: "Enter" },
		])
	} finally {
		doc.dispose()
	}
})
