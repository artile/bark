import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { FolderId, TabId } from "@bark/protocol"
import { importPlan, parseArcSidebar, spaceHomes } from "./arc.ts"
import { type PinnedTree, placeInPath } from "@bark/browser-state/pinned"

const tab = (id: string, url: string, title: string | null = null) => [
	id,
	{ id, title, childrenIds: [], data: { tab: { savedURL: url, savedTitle: `Saved ${id}` } } },
]
const list = (id: string, title: string, childrenIds: ReadonlyArray<string>) => [
	id,
	{ id, title, childrenIds, data: { list: {} } },
]
const liveFolder = (id: string, title: string, childrenIds: ReadonlyArray<string>) => [
	id,
	{ id, title, childrenIds, data: { list: { automaticLiveFolderData: { dataSource: { github: {} } } } } },
]
const container = (id: string, childrenIds: ReadonlyArray<string>) => [
	id,
	{ id, title: null, childrenIds, data: { itemContainer: {} } },
]

const red = { red: 1, green: 0, blue: 0, alpha: 1, colorSpace: "sRGB" }
const blue = { red: 0, green: 0, blue: 1, alpha: 1, colorSpace: "sRGB" }

const file = JSON.stringify({
	sidebar: {
		containers: [
			{ global: {} },
			{
				topAppsContainerIDs: [{ default: true }, "top"],
				spaces: [
					"work",
					{
						id: "work",
						title: "Work",
						containerIDs: ["unpinned", "work-today", "pinned", "work-pinned"],
						customInfo: {
							iconType: { emoji_v2: "🛠️" },
							windowTheme: {
								background: { single: { _0: { style: { baseColors: [red, blue] } } } },
							},
						},
					},
					"home",
					{ id: "home", containerIDs: ["pinned", "home-pinned"] },
				],
				items: [
					...container("top", ["fav"]),
					...tab("fav", "https://mail.example"),
					...container("work-pinned", ["docs", "note", "loose", "prs"]),
					...liveFolder("prs", "My PRs", ["pr"]),
					...tab("pr", "https://github.com/acme/app/pull/1"),
					...list("docs", "Docs", ["spec", "inner"]),
					...tab("spec", "https://spec.example", "The spec"),
					...list("inner", "Drafts", ["draft"]),
					...tab("draft", "https://draft.example"),
					...tab("note", "arc://note/1"),
					...tab("loose", "https://mail.example"),
					...container("home-pinned", []),
				],
			},
		],
	},
})

const library = parseArcSidebar(file, (id) => (id === "fav" ? "data:image/png;base64,AA==" : null))

describe("parseArcSidebar", () => {
	it("reads the Favorites with their cached icons", () => {
		expect(library?.favorites).toEqual([
			{
				id: "fav",
				url: "https://mail.example",
				title: "Saved fav",
				favicon: "data:image/png;base64,AA==",
				folders: [],
			},
		])
	})

	it("gives each tab the folders it is in, keeps renamed titles, and drops live folders and pages not on the web", () => {
		const work = library?.spaces[0]
		expect(work?.pinned.map(({ url, title, folders }) => ({ url, title, folders }))).toEqual([
			{ url: "https://spec.example", title: "The spec", folders: [{ id: "docs", name: "Docs" }] },
			{
				url: "https://draft.example",
				title: "Saved draft",
				folders: [
					{ id: "docs", name: "Docs" },
					{ id: "inner", name: "Drafts" },
				],
			},
			{ url: "https://mail.example", title: "Saved loose", folders: [] },
		])
	})

	it("keeps the triangle symbol and gives an explicit emoji priority", () => {
		const triangle = file.replace('"emoji_v2":"🛠️"', '"icon":"triangle"')
		expect(parseArcSidebar(triangle, () => null)?.spaces[0]?.icon).toBe("▲")
		const both = file.replace('"emoji_v2":"🛠️"', '"icon":"triangle","emoji_v2":"🛠️"')
		expect(parseArcSidebar(both, () => null)?.spaces[0]?.icon).toBe("🛠️")
	})

	it("reads a space's name, emoji and gradient, and names an unnamed one", () => {
		expect(library?.spaces.map(({ title, icon, colors }) => ({ title, icon, colors }))).toEqual([
			{ title: "Work", icon: "🛠️", colors: ["#ff0000", "#0000ff"] },
			{ title: "Space", icon: null, colors: [] },
		])
	})

	it.each([
		["text that is not JSON", "{"],
		["JSON with no sidebar", JSON.stringify({ version: 1 })],
		["a sidebar with no spaces", JSON.stringify({ sidebar: { containers: [{ global: {} }] } })],
	])("reads %s as no library", (_name, text) => {
		expect(parseArcSidebar(text, () => null)).toBeNull()
	})
})

describe("importPlan", () => {
	it("opens each URL once, skipping what Bark has and the spaces not chosen", () => {
		if (library === null) throw new Error("the fixture did not parse")
		const taken = new Set(["https://draft.example"])
		const plan = importPlan(
			library,
			{ favorites: true, spaceIds: ["work"], cookies: false, extensionIds: [] },
			() => taken,
		)
		expect({
			favorites: plan.favorites.map(({ url, title }) => ({ url, title })),
			spaces: plan.spaces.map(({ space, pinned }) => [space.id, pinned.map(({ url }) => url)]),
			skipped: plan.skipped,
		}).toEqual({
			favorites: [{ url: "https://mail.example", title: "Saved fav" }],
			spaces: [["work", ["https://spec.example"]]],
			skipped: 2,
		})
	})

	it("keeps each space's tabs apart, bringing a URL once to each profile", () => {
		if (library === null) throw new Error("the fixture did not parse")
		const perSpace = new Map<string | null, Set<string>>()
		const plan = importPlan(
			library,
			{ favorites: false, spaceIds: ["work", "home"], cookies: false, extensionIds: [] },
			(spaceId) => {
				const known = perSpace.get(spaceId) ?? new Set<string>()
				perSpace.set(spaceId, known)
				return known
			},
		)
		expect(plan.spaces.map(({ space, pinned }) => [space.id, pinned.length > 0])).toEqual([
			["work", true],
			["home", false],
		])
		expect(plan.skipped).toBe(0)
	})

	it("brings nothing when nothing is chosen", () => {
		if (library === null) throw new Error("the fixture did not parse")
		expect(
			importPlan(
				library,
				{ favorites: false, spaceIds: [], cookies: false, extensionIds: [] },
				() => new Set(),
			),
		).toEqual({
			favorites: [],
			spaces: [],
			skipped: 0,
		})
	})
})

describe("Arc profiles and shared Favorites", () => {
	const standard = { default: true }
	const custom = { custom: { _0: { directoryBasename: "Profile 5", machineID: "mac-one" } } }
	const otherMac = { custom: { _0: { directoryBasename: "Profile 5", machineID: "mac-two" } } }
	const sidebar = JSON.stringify({
		sidebar: {
			containers: [
				{
					topAppsContainerIDs: [
						standard,
						"personal",
						{ custom: { _0: { machineID: "mac-one", directoryBasename: "Profile 5" } } },
						"business",
					],
					spaces: [
						{ id: "home", profile: standard, containerIDs: [] },
						{ id: "read", profile: standard, containerIDs: ["pinned", "pins"] },
						{ id: "work", profile: custom, containerIDs: [] },
						{ id: "other", profile: otherMac, containerIDs: ["pinned", "pins"] },
					],
					items: [
						...container("personal", ["news", "mail"]),
						...container("business", ["work-mail", "docs"]),
						...container("pins", ["mail-again"]),
						...tab("news", "https://news.example/"),
						...tab("mail", "https://mail.example/", "Personal mail"),
						...tab("work-mail", "https://mail.example/", "Work mail"),
						...tab("docs", "https://docs.example/"),
						...tab("mail-again", "https://mail.example/"),
					],
				},
			],
		},
	})
	const source = parseArcSidebar(sidebar, (id) => "icon-" + id)!
	const selection = {
		favorites: true,
		spaceIds: ["home", "read", "work", "other"],
		cookies: false,
		extensionIds: [],
	}

	it("matches a profile by both machine and directory, independently of property order", () => {
		expect(source.spaces.map((space) => space.favoriteIds)).toEqual([
			["news", "mail"],
			["news", "mail"],
			["work-mail", "docs"],
			[],
		])
		expect(JSON.stringify(source)).not.toContain("mac-one")
		expect(JSON.stringify(source)).not.toContain("Profile 5")
	})

	it("reserves Favorites before pinned URLs per destination and keeps each title and icon", () => {
		const known = new Map<string | null, Set<string>>([["home", new Set(["https://news.example/"])]])
		const taken = (id: string | null) => {
			const urls = known.get(id) ?? new Set<string>()
			known.set(id, urls)
			return urls
		}
		const first = importPlan(source, selection, taken)
		expect(first.favorites).toEqual([])
		expect(
			first.spaces.map(({ favorites, pinned }) => [
				favorites.map((item) => item.id),
				pinned.map((item) => item.id),
			]),
		).toEqual([
			[["mail"], []],
			[["news", "mail"], []],
			[["work-mail", "docs"], []],
			[[], ["mail-again"]],
		])
		expect(first.spaces[2]?.favorites[0]).toMatchObject({ title: "Work mail", favicon: "icon-work-mail" })
		expect(first.skipped).toBe(2)
		const next = importPlan(source, selection, taken)
		expect(next.spaces.flatMap((space) => [...space.favorites, ...space.pinned])).toEqual([])
		expect(next.skipped).toBe(8)
	})

	it("never sends unselected profiles' Favorites to the open profile or a selected custom space", () => {
		const plan = importPlan(source, { ...selection, spaceIds: ["work"] }, () => new Set())
		expect(plan.favorites).toEqual([])
		expect(plan.spaces.map((entry) => entry.favorites.map((item) => item.id))).toEqual([
			["work-mail", "docs"],
		])
		const noFavorites = importPlan(source, { ...selection, favorites: false }, () => new Set())
		expect(noFavorites.spaces.flatMap((space) => space.favorites)).toEqual([])
		expect(noFavorites.spaces[1]?.pinned[0]?.id).toBe("mail-again")
	})

	it("keeps the single destination for a Favorites-only choice", () => {
		const target = new Set<string>()
		const plan = importPlan(source, { ...selection, spaceIds: [] }, () => target)
		expect(plan.spaces).toEqual([])
		expect(plan.favorites.map((each) => each.id)).toEqual(["news", "mail", "docs"])
	})
})

describe("spaceHomes", () => {
	const space = (id: string, title: string) => ({ id, title, icon: null, colors: [], pinned: [] })
	const main = { name: "Main" }
	const work = { name: "work" }

	it("sends a space to the profile of its name, the first other one to the profile on screen, the rest to new ones", () => {
		const homes = spaceHomes(
			[space("a", "Personal"), space("b", "Work"), space("c", "Side")],
			[main, work],
			main,
		)
		expect([...homes]).toEqual([
			["a", main],
			["b", work],
			["c", null],
		])
	})

	it("reserves a named destination once when spaces from different profiles share a title", () => {
		const spaces = [space("a", "Work"), space("b", "Work")]
		expect([...spaceHomes(spaces, [work], work)]).toEqual([
			["a", work],
			["b", null],
		])
		const other = { name: "Work" }
		const destinations = spaceHomes(spaces, [work, other], work)
		expect(destinations.get("a")).toBe(work)
		expect(destinations.get("b")).toBe(other)
	})

	it("makes a new profile for each when the profile on screen is one a space is named after", () => {
		const homes = spaceHomes([space("a", "Personal"), space("b", "Main")], [main], main)
		expect([...homes]).toEqual([
			["a", null],
			["b", main],
		])
	})
})

describe("importing Arc's folders", () => {
	it("rebuilds the chosen space's folders around the tabs that come over", () => {
		if (library === null) throw new Error("the fixture did not parse")
		const plan = importPlan(
			library,
			{ favorites: false, spaceIds: ["work"], cookies: false, extensionIds: [] },
			() => new Set(),
		)
		const made = new Map<string, FolderId>()
		const tree = (plan.spaces[0]?.pinned ?? []).reduce<PinnedTree>(
			(each, item, index) =>
				placeInPath(each, TabId.make(String(index)), item.folders, made, () =>
					FolderId.make(`folder-${made.size}`),
				),
			[],
		)
		const outline = (nodes: PinnedTree): Array<unknown> =>
			nodes.map((node) => (node._tag === "Tab" ? node.id : { [node.name]: outline(node.children) }))
		expect(outline(tree)).toEqual([{ Docs: ["0", { Drafts: ["1"] }] }, "2"])
	})
})

describe("Arc for Windows' sidebar", () => {
	it("reads the library from the container that has it, past an empty one", () => {
		const text = readFileSync(
			join(import.meta.dirname, "fixtures", "StorableSidebar.windows.json"),
			"utf8",
		)
		const sidebar = parseArcSidebar(text, () => null)
		expect(sidebar?.favorites.map((item) => item.url)).toEqual(["https://mail.example"])
		expect(sidebar?.spaces.map((space) => [space.title, space.colors])).toEqual([["Home", ["#ff0000"]]])
		expect(
			sidebar?.spaces[0]?.pinned.map((item) => [item.title, item.folders.map((folder) => folder.name)]),
		).toEqual([
			["Blog", ["Reading"]],
			["Saved news", []],
		])
	})
})
