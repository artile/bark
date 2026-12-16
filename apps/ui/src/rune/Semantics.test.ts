import { waitFor } from "./wait-for.ts"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import { documentFixture, littleState, sidebar } from "./fixture.ts"
import type { Patch } from "./Host.ts"
import { type Part, roleOf, spoken } from "./Semantics.ts"

type Attrs = Readonly<Record<string, string>>
interface Built extends Part {
	parent?: Built
	readonly children: Built[]
}

let serial = 0
/** A part as the host keeps it: a string is a text node. */
function el(tag: string, attrs: Attrs = {}, ...children: (Built | string)[]): Built {
	const part: Built = { id: ++serial, tag, attrs: new Map(Object.entries(attrs)), children: [] }
	for (const child of children) {
		const node: Built =
			typeof child === "string"
				? { id: ++serial, tag: "text", text: child, attrs: new Map(), children: [] }
				: child
		node.parent = part
		part.children.push(node)
	}
	return part
}

/** Every part under `root` by its DOM id, as the host's own index resolves them. */
function byId(root: Built) {
	const ids = new Map<string, Built>()
	const walk = (part: Built) => {
		const id = part.attrs.get("id")
		if (id !== undefined) ids.set(id, part)
		part.children.forEach(walk)
	}
	walk(root)
	return (id: string) => ids.get(id)
}
const none = () => undefined
const say = (part: Built, find: (id: string) => Part | undefined = none) => spoken(part, find).attrs

it("gives each tag the role HTML gives it and lets an explicit role win", () => {
	const roles = (tag: string, attrs: Attrs = {}) => roleOf(el(tag, attrs))
	expect(
		["button", "a", "nav", "aside", "main", "hr", "img", "ul", "ol", "progress", "textarea"].map((t) =>
			roles(t),
		),
	).toEqual([
		"button",
		"link",
		"navigation",
		"complementary",
		"main",
		"separator",
		"img",
		"list",
		"list",
		"progressbar",
		"textbox",
	])
	expect(roles("h3")).toBe("heading")
	expect(say(el("h3", {}, "Layout"))).toEqual({ role: "heading", level: "3" })
	expect(roles("input")).toBe("textbox")
	expect(roles("input", { type: "checkbox" })).toBe("checkbox")
	expect(roles("input", { type: "radio" })).toBe("radio")
	expect(roles("input", { type: "range" })).toBe("slider")
	expect(roles("input", { type: "search" })).toBe("searchbox")
	expect(roles("div")).toBeUndefined()
	expect(roles("span")).toBeUndefined()
	// A sheet that takes focus is still a dialog, and a `div` that lists is a list.
	expect(roles("div", { role: "dialog", tabindex: "-1" })).toBe("dialog")
	expect(roles("button", { role: "switch" })).toBe("switch")
	expect(roles("button", { role: "menuitemradio" })).toBe("menuitemradio")
})

it("keeps a list item, a region and a form for where they mean something", () => {
	const list = el("ul", {}, el("li", {}, "one"))
	expect(roleOf(list.children[0]!)).toBe("listitem")
	expect(roleOf(el("div", {}, el("li", {}, "stray")).children[0]!)).toBeUndefined()
	expect(roleOf(el("section"))).toBeUndefined()
	expect(roleOf(el("section", { "aria-label": "Tabs" }))).toBe("region")
	expect(roleOf(el("form"))).toBeUndefined()
	expect(roleOf(el("form", { "aria-labelledby": "title" }))).toBe("form")
	// "List, 0 items" is not worth a stop.
	expect(say(el("ul"))).toEqual({})
	expect(say(list)).toEqual({ role: "list" })
})

it("says nothing for a plain box or a presentational one", () => {
	expect(say(el("div", { class: "row" }, "words"))).toEqual({})
	expect(say(el("div", { role: "presentation" }))).toEqual({})
	expect(say(el("ul", { role: "none" }, el("li", {}, "one")))).toEqual({})
})

it("names a control by its label, else its words, without key caps, badges read as their own word", () => {
	// `aria-label` wins over what is drawn.
	expect(say(el("button", { "aria-label": "Close Inbox" }, "×"))).toEqual({
		role: "button",
		label: "Close Inbox",
	})
	// The words of separate elements stay separate words.
	expect(say(el("button", {}, el("span", {}, "Work"), el("span", {}, "2"))).label).toBe("Work 2")
	expect(say(el("button", {}, "New ", el("b", {}, "Private"), " Profile")).label).toBe(
		"New Private Profile",
	)
	// Key caps are the shortcut, not part of the name.
	expect(
		say(el("button", {}, el("span", {}, "Open in Bark"), el("kbd", {}, "⌘"), el("kbd", {}, "O"))),
	).toEqual({
		role: "button",
		label: "Open in Bark",
		keys: "⌘O",
		describe: "⌘O",
	})
	const item = el(
		"button",
		{ role: "menuitem" },
		el("span", {}, "New Private Profile"),
		el("span", { class: "shortcut" }, el("kbd", {}, "⇧"), el("kbd", {}, "⌘"), el("kbd", {}, "N")),
	)
	expect(say(item)).toEqual({
		role: "menuitem",
		label: "New Private Profile",
		keys: "⇧⌘N",
		describe: "⇧⌘N",
	})
	// The key caps themselves are not read a second time.
	expect(say(item.children[1]!)).toEqual({ aria: "hidden" })
	// Outside a control a key cap is content, as in the list of shortcuts.
	expect(say(el("div", {}, el("kbd", {}, "⌘")).children[0]!)).toEqual({})
})

it("leaves hidden parts out of a name and uses a nested label or alt in place of what it covers", () => {
	const tab = el(
		"button",
		{},
		el("span", { "aria-hidden": "true" }, "D"),
		el("img", { alt: "" }),
		el("span", {}, "Document"),
		el("span", { hidden: "" }, "draft"),
		el("span", { inert: "" }, "gone"),
	)
	expect(say(tab).label).toBe("Document")
	expect(say(tab.children[0]!)).toEqual({ aria: "hidden" })
	expect(say(tab.children[1]!)).toEqual({ aria: "hidden" })
	expect(say(el("button", {}, el("img", { alt: "GitHub" }), "pull requests")).label).toBe(
		"GitHub pull requests",
	)
	expect(say(el("button", {}, el("span", { "aria-label": "3 unread" }, "3"), "Inbox")).label).toBe(
		"3 unread Inbox",
	)
	expect(say(el("img", { alt: "Avatar of Ada" }))).toEqual({ role: "img", label: "Avatar of Ada" })
})

it("names an icon-only control by its tooltip and keeps the tooltip's shortcut apart", () => {
	expect(say(el("button", { title: "Send Feedback (⌥⌘F)" }, el("svg", { "aria-hidden": "true" })))).toEqual(
		{
			role: "button",
			label: "Send Feedback",
			keys: "⌥⌘F",
			describe: "⌥⌘F",
		},
	)
	expect(say(el("button", { title: "Reload" }))).toEqual({ role: "button", label: "Reload" })
	// `aria-keyshortcuts` is written as the DOM writes keys, and said as macOS writes them.
	expect(say(el("button", { "aria-keyshortcuts": "Meta+Shift+c" }, "Copy URL"))).toMatchObject({
		label: "Copy URL",
		keys: "⌘⇧C",
	})
	// A tooltip that says more than the name is the description.
	expect(
		say(
			el(
				"button",
				{ title: "Move this page into Bark's window as a tab", "aria-keyshortcuts": "Meta+O" },
				"Open in Bark",
			),
		),
	).toEqual({
		role: "button",
		label: "Open in Bark",
		keys: "⌘O",
		describe: "Move this page into Bark's window as a tab, ⌘O",
	})
})

it("names a field by its label element, then its tooltip, then its placeholder", () => {
	const labelled = el(
		"label",
		{},
		el("span", {}, "Title"),
		el("input", { placeholder: "What went wrong?" }),
	)
	expect(say(labelled.children[1]!)).toEqual({ role: "textbox", label: "Title" })
	expect(say(el("input", { title: "Folder name", placeholder: "Name" })).label).toBe("Folder name")
	expect(say(el("textarea", { placeholder: "Details" }))).toEqual({ role: "textbox", label: "Details" })
	expect(say(el("input", { "aria-label": "Search shortcuts", placeholder: "Search…" })).label).toBe(
		"Search shortcuts",
	)
})

it("resolves the parts ARIA names by id to the keys the native side knows them by", () => {
	const title = el("h2", { id: "sheet-title" }, "Edit Profile")
	const hint = el("p", { id: "hint" }, "Shown in the sidebar.")
	const option = el("div", { id: "result-2", role: "option" }, "Reload")
	const field = el("input", { "aria-describedby": "hint", "aria-activedescendant": "result-2" })
	const sheet = el("div", { role: "dialog", "aria-labelledby": "sheet-title" }, title, hint, field, option)
	const find = byId(sheet)
	expect(say(sheet, find)).toEqual({ role: "dialog", labelledBy: String(title.id) })
	expect(say(field, find)).toEqual({
		role: "textbox",
		describedBy: String(hint.id),
		active: String(option.id),
	})
	// A name that is not there is no name, and a label of its own wins.
	expect(say(sheet)).toEqual({ role: "dialog" })
	expect(
		say(el("div", { role: "dialog", "aria-label": "Settings", "aria-labelledby": "sheet-title" }), find),
	).toEqual({ role: "dialog", label: "Settings" })
})

it("says the parts a list of ids names as their words in order, and keeps one part by its key", () => {
	const title = el("h2", { id: "title" }, "Edit ", el("span", {}, "Profile"))
	const hint = el("p", { id: "hint", "aria-label": "Shown in the sidebar" }, "ignored")
	const field = el("input", { "aria-describedby": " hint  title missing " })
	const sheet = el("div", { role: "dialog", "aria-labelledby": "title\thint" }, title, hint, field)
	const find = byId(sheet)
	expect(say(sheet, find)).toEqual({ role: "dialog", label: "Edit Profile Shown in the sidebar" })
	expect(say(field, find)).toEqual({ role: "textbox", describe: "Shown in the sidebar Edit Profile" })
	// A list in which only one id is there points at that part, as a single id does.
	const one = el("div", { role: "dialog", "aria-labelledby": "missing title" })
	expect(say(one, find)).toEqual({ role: "dialog", labelledBy: String(title.id) })
})

it("says each state ARIA gives a part", () => {
	const aria = (attrs: Attrs, tag = "button") => say(el(tag, attrs, "x")).aria
	expect(aria({ role: "switch", "aria-checked": "true" })).toBe("checked")
	expect(aria({ role: "switch", "aria-checked": "false" })).toBe("unchecked")
	expect(aria({ role: "checkbox", "aria-checked": "mixed" })).toBe("mixed")
	expect(aria({ "aria-pressed": "true" })).toBe("checked")
	expect(aria({ type: "checkbox", checked: "" }, "input")).toBe("checked")
	expect(aria({ type: "radio" }, "input")).toBe("unchecked")
	expect(aria({ role: "tab", "aria-selected": "true" })).toBe("selected")
	expect(aria({ role: "tab", "aria-selected": "false" })).toBeUndefined()
	expect(aria({ "aria-expanded": "true" })).toBe("expanded")
	expect(aria({ "aria-expanded": "false" })).toBe("collapsed")
	expect(aria({ "aria-disabled": "true" })).toBe("dimmed")
	expect(aria({ "aria-busy": "true" })).toBe("busy")
	expect(aria({ "aria-invalid": "true" }, "input")).toBe("invalid")
	expect(aria({ readonly: "" }, "input")).toBe("readonly")
	// Settings sets it as the `readOnly` property, which the host keeps under that name.
	expect(aria({ readOnly: "true" }, "input")).toBe("readonly")
	expect(aria({ "aria-expanded": "true", "aria-disabled": "true", "aria-busy": "true" })).toBe(
		"expanded dimmed busy",
	)
	// The page a link is on is said after its name: Rune has no state for it.
	expect(say(el("a", { "aria-current": "page" }, "General")).describe).toBe("current page")
	expect(say(el("button", { "aria-current": "true" }, "Personal")).describe).toBe("current")
	expect(say(el("button", { "aria-current": "false" }, "Work")).describe).toBeUndefined()
	expect(say(el("button", { "aria-description": "Opens a menu" }, "New")).describe).toBe("Opens a menu")
})

it("announces a live part and gives one with no role of its own a role to be announced by", () => {
	expect(say(el("div", { "aria-live": "polite" }, "3 of 12"))).toEqual({ role: "status", aria: "polite" })
	expect(say(el("p", { "aria-live": "assertive" }, "Couldn’t send."))).toEqual({
		role: "alert",
		aria: "assertive",
	})
	expect(say(el("div", { role: "log", "aria-live": "off" }))).toEqual({ role: "log", aria: "quiet" })
	expect(say(el("div", { role: "alert" }, "Failed"))).toEqual({ role: "alert" })
})

it("says where a slider or a progress bar stands", () => {
	expect(
		say(el("input", { type: "range", value: "40", min: "10", max: "90", "aria-label": "Grain" })),
	).toEqual({
		role: "slider",
		label: "Grain",
		meter: "40 10 90",
	})
	expect(
		say(
			el("div", {
				role: "progressbar",
				"aria-valuenow": "3",
				"aria-valuemax": "8",
				"aria-valuetext": "3 of 8",
			}),
		),
	).toEqual({ role: "progressbar", meter: "3 0 8", valueText: "3 of 8" })
	// With no value it is busy for an unknown time, and says no number.
	expect(say(el("progress", { "aria-label": "Importing" }))).toEqual({
		role: "progressbar",
		label: "Importing",
	})
})

it("reads a select as a pop-up button named for its setting, and as a list of choices once open", () => {
	const options = () => [
		el("option", { value: "google" }, "Google"),
		el("option", { value: "kagi" }, "Kagi"),
	]
	const closed = el("select", { "aria-label": "Search engine", value: "google" }, ...options())
	expect(say(closed)).toEqual({})
	expect(say(closed.children[0]!)).toEqual({
		role: "combobox",
		label: "Search engine",
		valueText: "Google",
		aria: "collapsed",
	})
	const open = el("select", { "aria-label": "Search engine", value: "kagi", expanded: "1" }, ...options())
	expect(say(open)).toEqual({ role: "listbox", label: "Search engine" })
	expect(open.children.map((option) => say(option))).toEqual([
		{ role: "option", label: "Google" },
		{ role: "option", label: "Kagi", aria: "selected" },
	])
})

it("names a row for its first control instead of everything in it", () => {
	const row = el(
		"li",
		{},
		el("button", {}, el("span", { "aria-hidden": "true" }, "D"), "Document 0"),
		el("button", { "aria-label": "Close Document 0" }, "×"),
	)
	el("ul", {}, row)
	const said = spoken(row, none)
	// As `row`, so that looking a control up by its label still finds the control.
	expect(said.attrs).toEqual({ role: "listitem", row: "Document 0" })
	// The name follows what is inside the row, so the host works it out again when that changes.
	expect(said.fromContent).toBe(true)
	expect(spoken(row.children[0]!, none).fromContent).toBe(true)
	expect(spoken(el("div", { role: "dialog", "aria-label": "Settings" }), none).fromContent).toBe(false)
	// A row of words has no control to be named for: the native side reads its words.
	const words = el("li", {}, "No open pull requests")
	el("ul", {}, words)
	expect(say(words)).toEqual({ role: "listitem" })
})

type Item = Patch["put"][number]

/** What the native process holds after these patches. */
function projected(patches: readonly string[]) {
	const items = new Map<number, Item>()
	for (const line of patches) {
		// SAFETY: the fixture records the patches this host serialized for the native process.
		const patch = JSON.parse(line) as Patch
		for (const id of patch.drop) items.delete(id)
		for (const item of patch.put) items.set(item.id, item)
	}
	const all = [...items.values()]
	return {
		all,
		get: (id: number | undefined) => (id === undefined ? undefined : items.get(id)),
		role: (role: string) => all.filter((item) => item.attrs.role === role),
		labelled: (label: string) => all.find((item) => item.attrs.label === label),
	}
}

it("sends the palette as a dialog with a list of named options and the field's highlighted one", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...sidebar(3),
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		await waitFor(() => expect(doc.find("palette-keys")).toBeDefined())
		const { role, labelled, get, all } = projected(patches)
		expect(role("dialog").map((item) => item.attrs.label)).toEqual(["Command Bar"])
		// The sheet takes focus and clicks: neither makes it a button.
		expect(role("dialog")[0]?.tag).toBe("div")
		expect(role("listbox").map((item) => item.attrs.label)).toEqual(["Results"])
		const options = role("option")
		expect(options).toHaveLength(3)
		expect(options.every((option) => (option.attrs.label ?? "") !== "")).toBe(true)
		const field = labelled("Search or enter URL")
		expect(field?.attrs.role).toBe("combobox")
		const highlighted = get(Number(field?.attrs.active))
		expect(highlighted?.attrs).toMatchObject({ role: "option", aria: "selected" })
		expect(options.filter((option) => option.attrs.aria === "selected")).toEqual([highlighted])
		// Commands appear when searched. A row’s shortcut is said apart from its name.
		doc.input({ id: field!.id, kind: "input", value: "Copy URL" })
		await waitFor(() =>
			expect(projected(patches).labelled("Copy URL")?.attrs).toMatchObject({
				role: "option",
				keys: "⇧⌘C",
				describe: "⇧⌘C",
			}),
		)
		// The scrim behind the sheet listens for a click, and is not a control.
		expect(all.filter((item) => item.attrs.role === "button" && !item.attrs.label)).toEqual([])
	} finally {
		doc.dispose()
	}
})

it("renames a control when the words inside it change, and moves the highlight with the arrow keys", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...sidebar(3),
		overlay: { _tag: "Palette", mode: "NewTab" },
	})
	try {
		await waitFor(() => expect(doc.find("palette-keys")).toBeDefined())
		const before = projected(patches)
		const field = before.labelled("Search or enter URL")!
		const first = before.get(Number(field.attrs.active))!
		doc.input({ id: field.id, kind: "keydown", value: "ArrowDown" })
		await waitFor(() => {
			const now = projected(patches)
			const active = now.get(Number(now.get(field.id)?.attrs.active))
			expect(active?.id).not.toBe(first.id)
			expect(active?.attrs.aria).toBe("selected")
			expect(now.get(first.id)?.attrs.aria).toBeUndefined()
		})
		doc.input({ id: field.id, kind: "input", value: "relo" })
		await waitFor(() => {
			const now = projected(patches)
			const active = now.get(Number(now.get(field.id)?.attrs.active))
			expect(active?.attrs.label).toContain("Reload")
		})
	} finally {
		doc.dispose()
	}
})

it("names Little Arc's controls without their shortcuts and says the shortcut apart", async () => {
	const { doc, patches } = documentFixture("view=little&id=first", littleState)
	try {
		await waitFor(() => expect(doc.find("little-arc-open")).toBeDefined())
		const { labelled, all } = projected(patches)
		expect(labelled("Open in Bark")?.attrs).toMatchObject({ role: "button", keys: "⌘O" })
		expect(labelled("Back")?.attrs.role).toBe("button")
		expect(all.some((item) => /[⌘⇧⌥⌃]/.test(item.attrs.label ?? ""))).toBe(false)
	} finally {
		doc.dispose()
	}
})

it("sends a menu, its items and a sheet's switches as what they are", async () => {
	const { doc, patches, state } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "NewMenu", anchor: { x: 220, y: 600, width: 28, height: 28 } },
	})
	try {
		await waitFor(() => expect(doc.find("new-menu")).toBeDefined())
		const menu = projected(patches)
		expect(menu.role("menu")).toHaveLength(1)
		expect(menu.role("menuitem").map((item) => item.attrs.label)).toContain("New Private Profile")
		expect(menu.labelled("New Private Profile")?.attrs.keys).toBe("⇧⌘N")
		state({ ...testBrowser, overlay: { _tag: "Settings", section: "General" } })
		await waitFor(() => expect(projected(patches).role("tab").length).toBeGreaterThan(3))
		const settings = projected(patches)
		expect(settings.role("dialog").map((item) => item.attrs.label)).toEqual(["Settings"])
		expect(settings.role("tablist")).toHaveLength(1)
		expect(settings.role("tab").filter((tab) => tab.attrs.aria === "selected")).toMatchObject([
			{ attrs: { label: "General" } },
		])
		const switches = settings.role("switch")
		expect(switches.length).toBeGreaterThan(0)
		expect(switches.every((item) => /^(un)?checked$/.test(item.attrs.aria ?? ""))).toBe(true)
		expect(settings.role("heading").every((item) => item.attrs.level !== undefined)).toBe(true)
	} finally {
		doc.dispose()
	}
})

it("tells a reader what a live part of a document comes to say, once for each change", async () => {
	const find = (matches: number, active: number) => ({
		...testBrowser,
		overlay: { _tag: "Find" as const, request: 1, searched: true, matches, active },
	})
	const { doc, controls, state } = documentFixture("view=overlay", find(12, 3))
	const announced = () => {
		const said: { action: string; data: string }[] = []
		for (const line of controls) {
			// SAFETY: the fixture records the control lines this document serialized.
			const { action, data } = JSON.parse(line) as { action: string; data: string }
			if (action === "announce" || action === "alert") said.push({ action, data })
		}
		return said
	}
	try {
		await waitFor(() => expect(doc.find("Find in page")).toBeDefined())
		const field = doc.find("Find in page")!
		// An empty count says nothing.
		expect(announced()).toEqual([])
		doc.input({ id: field, kind: "input", value: "bark" })
		await waitFor(() => expect(announced()).toEqual([{ action: "announce", data: "3 of 12" }]))
		// The same state drawn again is not said again.
		state(find(12, 3))
		state(find(12, 4))
		await waitFor(() => expect(announced().at(-1)?.data).toBe("4 of 12"))
		expect(announced()).toHaveLength(2)
		state({ ...testBrowser, overlay: { _tag: "Feedback", sending: false, failed: true } })
		await waitFor(() =>
			expect(announced().at(-1)).toMatchObject({
				action: "alert",
				data: expect.stringContaining("Couldn’t send"),
			}),
		)
	} finally {
		doc.dispose()
	}
})

it("says nothing of what a live part holds when it appears, only of what it comes to hold", async () => {
	const { doc, controls, patches, state } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Settings", section: "Extensions" },
	})
	const announced = () =>
		controls.filter((line) => line.includes('"action":"announce"') || line.includes('"action":"alert"'))
	try {
		await waitFor(() => expect(doc.find("mod-listing")).toBeDefined())
		// A mod's page has a status line that holds its details from the start.
		doc.input({ id: doc.find("mod-listing")!, kind: "click" })
		await waitFor(() => expect(doc.find("mod-access")).toBeDefined())
		const statuses = projected(patches).role("status")
		expect(statuses.length).toBeGreaterThan(0)
		// Going to another section and back draws them again, and still says nothing.
		state({ ...testBrowser, overlay: { _tag: "Settings", section: "General" } })
		await waitFor(() => expect(doc.find("mod-access")).toBeUndefined())
		state({ ...testBrowser, overlay: { _tag: "Settings", section: "Extensions" } })
		await waitFor(() => expect(doc.find("mod-access")).toBeDefined())
		expect(announced()).toEqual([])
	} finally {
		doc.dispose()
	}
})
