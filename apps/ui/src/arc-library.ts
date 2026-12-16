/**
 * What Arc has and what of it comes along, as the import sheet (`ArcImport.ts`) and the onboarding's step
 * (`Onboarding.ts`) both say it: what there is a choice about, what a choice sends the shell, and the
 * words for the import under way and done.
 */
import {
	arcSpaceHasTabs,
	type ArcImport,
	type ArcImportStep,
	type ArcLibrary,
	type ArcSelection,
} from "@bark/protocol"

/** Everything comes along unless it is left behind, so a choice is kept as what was left. */
export interface ArcLeft {
	readonly leftFavorites: boolean
	/** The ids of the spaces left behind. */
	readonly leftSpaces: ReadonlyArray<string>
	readonly leftCookies: boolean
	/** The ids of the extensions left behind. */
	readonly leftExtensions: ReadonlyArray<string>
}

/** The extensions Bark does not have yet, which are the ones there is a choice about. */
export const installableOf = (library: ArcLibrary) =>
	library.extensions.filter((extension) => !extension.installed)

/** Arc's sign-ins, when it has any Bark could read. */
export const signInsOf = (library: ArcLibrary) =>
	library.cookies !== null && library.cookies.count > 0 ? library.cookies : null

/**
 * What Import sends: a space may have Favorites even when it has nothing pinned.
 */
export const selectionOf = (left: ArcLeft, library: ArcLibrary): ArcSelection => ({
	favorites: !left.leftFavorites && library.favorites.length > 0,
	spaceIds: library.spaces
		.filter((space) => arcSpaceHasTabs(space, !left.leftFavorites) && !left.leftSpaces.includes(space.id))
		.map((space) => space.id),
	cookies: !left.leftCookies && signInsOf(library) !== null,
	extensionIds: installableOf(library)
		.filter((extension) => !left.leftExtensions.includes(extension.id))
		.map((extension) => extension.id),
})

/** Arc is there, with nothing in it that Bark could bring over. */
export const isEmpty = (library: ArcLibrary) =>
	library.favorites.length === 0 &&
	library.spaces.every((space) => space.pinned.length === 0) &&
	signInsOf(library) === null &&
	installableOf(library).length === 0

const tabCountOf = (selection: ArcSelection, library: ArcLibrary) => {
	const spaces = library.spaces.filter((space) => selection.spaceIds.includes(space.id))
	const favorites = spaces.some((space) => space.favoriteIds !== undefined)
		? spaces.reduce((total, space) => total + (space.favoriteIds?.length ?? 0), 0)
		: library.favorites.length
	return spaces.reduce((count, space) => count + space.pinned.length, selection.favorites ? favorites : 0)
}

export const isNothing = (selection: ArcSelection, library: ArcLibrary) =>
	tabCountOf(selection, library) === 0 && !selection.cookies && selection.extensionIds.length === 0

export const numeral = (count: number) => count.toLocaleString("en-US")

export const plural = (count: number, one: string, many: string) =>
	`${numeral(count)} ${count === 1 ? one : many}`

/** "a", "a & b", "a, b & c": what the cedar button and the summary list. */
export const listOf = (parts: ReadonlyArray<string>, last: string) =>
	parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")}${last}${parts.at(-1) ?? ""}`

/** What the cedar button says it will do: "Import 54 Tabs, 4 Extensions & Sign-ins". */
export const importLabelOf = (selection: ArcSelection, library: ArcLibrary) => {
	const tabs = tabCountOf(selection, library)
	const extensions = selection.extensionIds.length
	const parts = [
		tabs > 0 ? plural(tabs, "Tab", "Tabs") : "",
		extensions > 0 ? plural(extensions, "Extension", "Extensions") : "",
		selection.cookies ? "Sign-ins" : "",
	].filter((part) => part !== "")
	return parts.length === 0 ? "Nothing Picked" : `Import ${listOf(parts, " & ")}`
}

/** What the import is doing, for each of its steps. */
export const STEP_LINES = {
	Cookies: "Bringing your sign-ins over…",
	Extensions: "Installing extensions from the Chrome Web Store…",
	Tabs: "Opening your tabs…",
} satisfies Record<ArcImportStep, string>

export type ArcDone = Extract<ArcImport, { readonly _tag: "Done" }>

/** One kind of thing an import brought over, and how many of it. */
export interface ArcBrought {
	readonly count: number
	/** What it is, for that many: "pinned tab" or "pinned tabs". */
	readonly noun: string
}

const brought = (count: number, one: string, many: string): ArcBrought => ({
	count,
	noun: count === 1 ? one : many,
})

/** What came over, in the order the summary lists it, leaving out what there was none of. */
export const broughtOf = ({
	favorites,
	pinned,
	profiles,
	extensions,
	cookies,
}: ArcDone): ReadonlyArray<ArcBrought> =>
	[
		brought(favorites, "favorite", "favorites"),
		brought(pinned, "pinned tab", "pinned tabs"),
		brought(profiles, "new profile", "new profiles"),
		brought(extensions, "extension", "extensions"),
		brought(cookies, "cookie", "cookies"),
	].filter(({ count }) => count > 0)

/** The heading over a finished import, by whether anything came over and whether anything failed. */
export const doneTitleOf = (done: ArcDone) => {
	const troubled = done.problems.length > 0
	if (broughtOf(done).length > 0) return troubled ? "You’re mostly moved in" : "You’re moved in"
	return troubled ? "Nothing came over" : "Already here"
}

/** What a finished import says of the tabs it left as they were, or `null` when it left none. */
export const skippedLineOf = ({ skipped }: ArcDone) =>
	skipped === 0
		? null
		: skipped === 1
			? "1 tab was already in Bark and was left as it is."
			: `${numeral(skipped)} tabs were already in Bark and were left as they are.`
