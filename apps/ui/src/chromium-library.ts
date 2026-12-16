/**
 * What Chrome and its kind have and what of it comes along, as the import sheet (`ChromiumImport.ts`) and
 * the onboarding's step (`Onboarding.ts`) both say it: which profile is picked, what Import sends, and the
 * words for the import under way and done.
 */
import {
	ChromiumImport,
	type ChromiumImportStep,
	type ChromiumProfile,
	type ChromiumSelection,
} from "@bark/protocol"
import { listOf, numeral, plural } from "./arc-library.ts"

export type ChromiumDone = Extract<ChromiumImport, { readonly _tag: "Done" }>

/** What the user has ticked, kept as what was left behind: everything comes along until it is unticked. */
export interface ChromiumLeft {
	/** The profile picked, or `null` for the first one found. */
	readonly picked: string | null
	readonly leftBookmarks: boolean
	readonly leftHistory: boolean
}

/**
 * A profile with something to bring, or bookmarks that could not be read: it is listed so the sheet can
 * say why they are not coming.
 */
const hasSomething = (profile: ChromiumProfile) =>
	profile.bookmarks > 0 || profile.history || profile.bookmarksProblem !== null

/** The profiles there is a choice of: those with anything in them. */
export const choicesOf = (profiles: ReadonlyArray<ChromiumProfile>) => profiles.filter(hasSomething)

/** The profile that is picked: the one chosen, else the first there is. */
export const pickedOf = (left: ChromiumLeft, profiles: ReadonlyArray<ChromiumProfile>) => {
	const choices = choicesOf(profiles)
	return choices.find((profile) => profile.id === left.picked) ?? choices[0] ?? null
}

/** What Import sends for the picked profile: what it has, of what was not unticked. */
export const chromiumSelectionOf = (left: ChromiumLeft, profile: ChromiumProfile): ChromiumSelection => ({
	profileId: profile.id,
	bookmarks: !left.leftBookmarks && profile.bookmarks > 0,
	history: !left.leftHistory && profile.history,
})

export const isNothingPicked = (selection: ChromiumSelection) => !selection.bookmarks && !selection.history

/**
 * How a profile is named in a list of them: the browser, and the profile's own name when the browser has
 * more than one in the list ("Chrome · Work").
 */
export const profileLabelOf = (profile: ChromiumProfile, profiles: ReadonlyArray<ChromiumProfile>) =>
	choicesOf(profiles).filter((each) => each.browser === profile.browser).length > 1
		? `${profile.browser} · ${profile.name}`
		: profile.browser

/** What a profile has: "120 bookmarks and its history". */
export const contentsOf = (profile: ChromiumProfile) =>
	listOf(
		[
			profile.bookmarks > 0 ? plural(profile.bookmarks, "bookmark", "bookmarks") : "",
			profile.history ? "its history" : "",
		].filter((part) => part !== ""),
		" and ",
	)

/** What the cedar button says it will do: "Import 120 Bookmarks & History". */
export const chromiumImportLabelOf = (selection: ChromiumSelection, profile: ChromiumProfile) => {
	const parts = [
		selection.bookmarks ? plural(profile.bookmarks, "Bookmark", "Bookmarks") : "",
		selection.history ? "History" : "",
	].filter((part) => part !== "")
	return parts.length === 0 ? "Nothing Picked" : `Import ${listOf(parts, " & ")}`
}

/** What the import is doing, for each of its steps. */
export const CHROMIUM_STEP_LINES = {
	Bookmarks: "Pinning your bookmarks…",
	History: "Reading your history…",
} satisfies Record<ChromiumImportStep, string>

/** The heading over a finished import, by whether anything came over and whether anything failed. */
export const chromiumDoneTitleOf = (done: ChromiumDone) => {
	const brought = done.pinned > 0 || done.history > 0
	const troubled = done.problems.length > 0
	if (brought) return troubled ? "You’re mostly moved in" : "You’re moved in"
	return troubled ? "Nothing came over" : "Already here"
}

/** What a finished import says came over and where it went. */
export const chromiumDoneLineOf = (done: ChromiumDone) => {
	const parts = [
		done.pinned > 0
			? `${plural(done.pinned, "bookmark", "bookmarks")} to Pinned, in “Imported from ${done.browser}”`
			: "",
		done.history > 0 ? `${plural(done.history, "visit", "visits")}` : "",
	].filter((part) => part !== "")
	if (parts.length > 0) return `Brought over ${listOf(parts, " and ")}.`
	return done.problems.length > 0
		? "Nothing was added to Bark."
		: "Everything you picked was already in Bark, so nothing was added."
}

/** What a finished import says of the bookmarks it left out, or `null` when it left none. */
export const chromiumSkippedLineOf = ({ skipped }: ChromiumDone) =>
	skipped === 0
		? null
		: skipped === 1
			? "1 bookmark was already a tab in Bark and was left as it is."
			: `${numeral(skipped)} bookmarks were already tabs in Bark and were left as they are.`

/**
 * Whether there is anything to bring from Chrome and its kind. `Unknown` until the shell has looked,
 * which it starts as the intro does.
 */
export type ChromiumPresence = "Unknown" | "Present" | "Absent"

export const chromiumPresenceOf = (stage: ChromiumImport | null): ChromiumPresence =>
	stage === null
		? "Unknown"
		: ChromiumImport.match(stage, {
				Scanning: (): ChromiumPresence => "Unknown",
				Ready: ({ profiles }): ChromiumPresence =>
					choicesOf(profiles).length > 0 ? "Present" : "Absent",
				Importing: (): ChromiumPresence => "Present",
				Done: (): ChromiumPresence => "Present",
			})

/** How far along the bar each step of the import stands, as the shell reports no counts for it. */
export const CHROMIUM_STEP_PROGRESS = {
	Bookmarks: 0.35,
	History: 0.8,
} satisfies Record<ChromiumImportStep, number>
