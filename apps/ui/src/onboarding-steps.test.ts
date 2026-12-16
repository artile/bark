import type { ArcImport, ArcItem, ArcLibrary } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { type ArcDone, importLabelOf, selectionOf } from "./arc-library.ts"
import { chromiumPresenceOf } from "./chromium-library.ts"
import {
	arcPresenceOf,
	arcTabsOf,
	doneLineOf,
	leftOf,
	nextStepOf,
	type OnboardingFacts,
	shareUsageOf,
	stepsOf,
	tabsLineOf,
} from "./onboarding-steps.ts"

const item = (id: string, title: string): ArcItem => ({
	id,
	url: `https://${id}.example`,
	title,
	favicon: null,
	folders: [],
})

const library: ArcLibrary = {
	favorites: [item("f1", "Mail")],
	spaces: [
		{
			id: "work",
			title: "Work",
			icon: null,
			colors: [],
			pinned: [item("p1", "Docs"), item("p2", "Board")],
		},
		{ id: "bare", title: "Bare", icon: null, colors: [], pinned: [] },
	],
	cookies: { count: 40, sites: 7 },
	extensions: [
		{ id: "reader", name: "Dark Reader", icon: null, installed: false },
		{ id: "vault", name: "Bitwarden", icon: null, installed: true },
	],
}

const nothing: ArcLibrary = { favorites: [], spaces: [], cookies: null, extensions: [] }

const done = (counts: Partial<ArcDone>): ArcDone => ({
	_tag: "Done",
	favorites: 0,
	pinned: 0,
	profiles: 0,
	skipped: 0,
	cookies: 0,
	extensions: 0,
	problems: [],
	...counts,
})

const facts = (
	arc: OnboardingFacts["arc"],
	defaultBrowser: boolean,
	chromium: OnboardingFacts["chromium"] = "Absent",
): OnboardingFacts => ({
	arc,
	chromium,
	defaultBrowser,
})

describe("arcPresenceOf", () => {
	it("is not known until the shell has read Arc", () => {
		expect(arcPresenceOf(null)).toBe("Unknown")
		expect(arcPresenceOf({ _tag: "Scanning" })).toBe("Unknown")
	})

	it("counts an Arc that is missing, unreadable or empty as absent", () => {
		const absent: ReadonlyArray<ArcImport> = [
			{ _tag: "NotFound" },
			{ _tag: "Failed", reason: "The sidebar is not JSON." },
			{ _tag: "Ready", library: nothing },
			// Extensions Bark has already are nothing to bring.
			{
				_tag: "Ready",
				library: { ...nothing, extensions: [{ ...library.extensions[1]!, installed: true }] },
			},
		]
		expect(absent.map(arcPresenceOf)).toEqual(["Absent", "Absent", "Absent", "Absent"])
	})

	it("stays present while an import runs and after it", () => {
		expect(arcPresenceOf({ _tag: "Ready", library })).toBe("Present")
		expect(arcPresenceOf({ _tag: "Importing", step: "Tabs", finished: 1, total: 2 })).toBe("Present")
		expect(arcPresenceOf(done({ pinned: 2 }))).toBe("Present")
	})
})

describe("the steps a launch has", () => {
	it("asks about Arc and the default browser only where there is something to ask", () => {
		expect(stepsOf("Welcome", facts("Present", false))).toEqual(["Welcome", "Arc", "Theme", "Default"])
		expect(stepsOf("Welcome", facts("Absent", true))).toEqual(["Welcome", "Theme"])
	})

	it("still asks about an Arc it has not read yet", () => {
		expect(nextStepOf("Welcome", facts("Unknown", true))).toBe("Arc")
		expect(nextStepOf("Welcome", facts("Absent", true))).toBe("Theme")
	})

	it("keeps the step on screen once what it asked for is so", () => {
		// Bark was made the default browser on that step: it is still the fourth of four.
		expect(stepsOf("Default", facts("Present", true))).toEqual(["Welcome", "Arc", "Theme", "Default"])
	})

	it("ends after the theme for the default browser, and after the default browser otherwise", () => {
		expect(nextStepOf("Theme", facts("Absent", true))).toBeNull()
		expect(nextStepOf("Theme", facts("Absent", false))).toBe("Default")
		expect(nextStepOf("Default", facts("Absent", false))).toBeNull()
	})
})

describe("what the Arc step brings", () => {
	it("counts Favorites once per selected space, even with no pinned tabs", () => {
		const shared = {
			...library,
			spaces: library.spaces.map((space) => ({ ...space, favoriteIds: ["f1"] })),
		}
		const left = leftOf({ tabs: true, signIns: false, extensions: false }, shared)
		const selection = selectionOf(left, shared)
		expect(selection.spaceIds).toEqual(["work", "bare"])
		expect(importLabelOf(selection, shared)).toBe("Import 4 Tabs")
		const justBare = selectionOf({ ...left, leftSpaces: ["work"] }, shared)
		expect(importLabelOf(justBare, shared)).toBe("Import 1 Tab")
		expect(selectionOf({ ...left, leftFavorites: true }, shared).spaceIds).toEqual(["work"])
	})

	it("brings everything while all three are ticked", () => {
		const selection = selectionOf(
			leftOf({ tabs: true, signIns: true, extensions: true }, library),
			library,
		)
		expect(selection).toEqual({
			favorites: true,
			spaceIds: ["work"],
			cookies: true,
			extensionIds: ["reader"],
		})
		expect(importLabelOf(selection, library)).toBe("Import 3 Tabs, 1 Extension & Sign-ins")
	})

	it("leaves the Favorites and every space behind with the tabs", () => {
		const selection = selectionOf(
			leftOf({ tabs: false, signIns: true, extensions: false }, library),
			library,
		)
		expect(selection).toEqual({ favorites: false, spaceIds: [], cookies: true, extensionIds: [] })
		expect(importLabelOf(selection, library)).toBe("Import Sign-ins")
	})

	it("says how many tabs there are, Favorites first", () => {
		expect(tabsLineOf(library)).toBe("1 favorite and 2 pinned tabs")
		expect(tabsLineOf({ ...library, favorites: [] })).toBe("2 pinned tabs")
		expect(arcTabsOf(library).map(({ id }) => id)).toEqual(["f1", "p1", "p2"])
	})
})

describe("doneLineOf", () => {
	it("lists what came over", () => {
		expect(doneLineOf(done({ favorites: 1, pinned: 12, extensions: 2, cookies: 1840 }))).toBe(
			"Brought over 1 favorite, 12 pinned tabs, 2 extensions and 1,840 cookies.",
		)
	})

	it("tells nothing new from nothing at all", () => {
		expect(doneLineOf(done({ skipped: 3 }))).toBe(
			"Everything you picked was already in Bark, so nothing was added.",
		)
		expect(doneLineOf(done({ problems: ["The Keychain refused."] }))).toBe("Nothing was added to Bark.")
	})
})

describe("shareUsageOf", () => {
	it("offers sharing to someone who has not been asked", () => {
		expect(shareUsageOf(null, { usageAsked: false, usageSharing: false })).toBe(true)
	})

	it("shows the choice made before when the welcome is shown again", () => {
		expect(shareUsageOf(null, { usageAsked: true, usageSharing: false })).toBe(false)
		expect(shareUsageOf(null, { usageAsked: true, usageSharing: true })).toBe(true)
	})

	it("follows the switch once it is pressed", () => {
		expect(shareUsageOf(false, { usageAsked: false, usageSharing: false })).toBe(false)
		expect(shareUsageOf(true, { usageAsked: true, usageSharing: false })).toBe(true)
	})
})

describe("the step for Chrome and its kind", () => {
	it("comes after Arc's while the shell is looking, and when there is something to bring", () => {
		expect(stepsOf("Welcome", facts("Present", false, "Unknown"))).toEqual([
			"Welcome",
			"Arc",
			"Chromium",
			"Theme",
			"Default",
		])
		expect(nextStepOf("Welcome", facts("Absent", true, "Present"))).toBe("Chromium")
		expect(nextStepOf("Chromium", facts("Absent", true, "Present"))).toBe("Theme")
	})

	it("is passed by when there is no such browser, or nothing in it", () => {
		expect(chromiumPresenceOf({ _tag: "Ready", profiles: [] })).toBe("Absent")
		expect(
			chromiumPresenceOf({
				_tag: "Ready",
				profiles: [
					{
						id: "c",
						browser: "Chrome",
						name: "Person 1",
						bookmarks: 0,
						bookmarksProblem: null,
						history: false,
					},
				],
			}),
		).toBe("Absent")
		expect(stepsOf("Welcome", facts("Absent", true, "Absent"))).toEqual(["Welcome", "Theme"])
	})
})
