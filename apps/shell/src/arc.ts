/**
 * Reads Arc's sidebar (`~/Library/Application Support/Arc/StorableSidebar.json`) into an `ArcLibrary`:
 * its Favorites (the "top apps" container) and each space's pinned tabs, each with the folders it is in.
 * Pure but for the favicon lookup it is handed, so it is tested without Arc or Electron.
 *
 * Arc's file is a CloudKit-shaped dump: `items` and `spaces` alternate an id string with the record, and a
 * space's `containerIDs` alternate a kind (`"pinned"`, `"unpinned"`) with that container's item id.
 */
import type { ArcFolder, ArcItem, ArcLibrary, ArcSelection, ArcSpace } from "@bark/protocol"

/** What Arc's sidebar file holds; the profile adds the cookies and extensions (`arc-import.ts`). */
export type ArcSidebar = Pick<ArcLibrary, "favorites" | "spaces">
import { Option, Schema } from "effect"

const Json = Schema.Record(Schema.String, Schema.Unknown)
const decodeJson = Schema.decodeUnknownOption(Json)

const Record = Schema.Struct({
	id: Schema.String,
	title: Schema.optionalKey(Schema.NullOr(Schema.String)),
	childrenIds: Schema.Array(Schema.String),
	data: Json,
})
type Record = typeof Record.Type
const decodeRecord = Schema.decodeUnknownOption(Record)

const decodeTab = Schema.decodeUnknownOption(
	Schema.Struct({
		savedURL: Schema.optionalKey(Schema.String),
		savedTitle: Schema.optionalKey(Schema.String),
	}),
)

const decodeList = Schema.decodeUnknownOption(
	Schema.Struct({ automaticLiveFolderData: Schema.optionalKey(Schema.Unknown) }),
)

const Space = Schema.Struct({
	id: Schema.String,
	title: Schema.optionalKey(Schema.NullOr(Schema.String)),
	containerIDs: Schema.Array(Schema.Unknown),
	customInfo: Schema.optionalKey(Json),
})
type Space = typeof Space.Type
const decodeSpace = Schema.decodeUnknownOption(Space)

const decodeIcon = Schema.decodeUnknownOption(
	Schema.Struct({
		iconType: Schema.Struct({
			emoji_v2: Schema.optionalKey(Schema.String),
			icon: Schema.optionalKey(Schema.String),
		}),
	}),
)

const Color = Schema.Struct({ red: Schema.Finite, green: Schema.Finite, blue: Schema.Finite })
const decodeColor = Schema.decodeUnknownOption(Color)

const decodeSidebar = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({ sidebar: Schema.Struct({ containers: Schema.Array(Schema.Unknown) }) }),
	),
)
const Container = Schema.Struct({
	spaces: Schema.Array(Schema.Unknown),
	items: Schema.Array(Schema.Unknown),
	topAppsContainerIDs: Schema.optionalKey(Schema.Array(Schema.Unknown)),
})
type Container = typeof Container.Type
const decodeContainer = Schema.decodeUnknownOption(Container)
const sizeOf = (container: Container) => container.items.length + container.spaces.length

const strings = (values: ReadonlyArray<unknown>): ReadonlyArray<string> =>
	values.filter((value): value is string => typeof value === "string")

/** The item id after `kind` in a space's alternating `containerIDs`. */
const containerOf = (space: Space, kind: string): string | undefined => {
	const at = space.containerIDs.indexOf(kind)
	const id = at === -1 ? undefined : space.containerIDs[at + 1]
	return typeof id === "string" ? id : undefined
}

const hexOf = ({ red, green, blue }: typeof Color.Type) =>
	`#${[red, green, blue]
		.map((channel) =>
			Math.round(Math.min(1, Math.max(0, channel)) * 255)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`

/**
 * The colors of a space's theme: the first gradient's `baseColors` in its background, else the first
 * color there, else the theme's mid tone. Arc nests these several ways depending on the theme's kind.
 *
 * BOUNDARY: `info` is a space's `customInfo` from Arc's file.
 */
const colorsOf = (info: unknown): ReadonlyArray<string> => {
	const gradients: Array<ReadonlyArray<string>> = []
	const singles: Array<string> = []
	const walk = (node: unknown): void => {
		if (Array.isArray(node)) return node.forEach(walk)
		const object = decodeJson(node)
		if (Option.isNone(object)) return
		const color = decodeColor(object.value)
		if (Option.isSome(color)) return void singles.push(hexOf(color.value))
		const base = object.value["baseColors"]
		if (Array.isArray(base))
			gradients.push(base.flatMap((each) => Option.toArray(decodeColor(each)).map(hexOf)))
		for (const value of Object.values(object.value)) walk(value)
	}
	const theme = decodeJson(info).pipe(Option.flatMap((value) => decodeJson(value["windowTheme"])))
	if (Option.isSome(theme)) walk(theme.value["background"])
	const gradient = gradients.find((colors) => colors.length > 0)
	if (gradient !== undefined) return gradient
	if (singles[0] !== undefined) return [singles[0]]
	const midTone = decodeJson(info).pipe(
		Option.flatMap((value) => decodeJson(value["primaryColorPalette"])),
		Option.flatMap((palette) => decodeColor(palette["midTone"])),
	)
	return Option.toArray(midTone).map(hexOf)
}

/** What a web page can be opened from; Arc also saves notes, easels and its own pages, which Bark cannot. */
const isWebUrl = (url: string) => /^https?:\/\//i.test(url)

/**
 * The library in Arc's sidebar file, or `null` when the text is not one. `faviconFor` gives an item's
 * cached icon by Arc's id for it.
 *
 * BOUNDARY: `text` is Arc's file as read from disk.
 */
export const parseArcSidebar = (
	text: string,
	faviconFor: (id: string) => string | null,
): ArcSidebar | null => {
	const sidebar = decodeSidebar(text)
	if (Option.isNone(sidebar)) return null
	// On a Mac the first container is a `global` one and the second holds the library. Arc for Windows can
	// write another that decodes too, empty, so the library is the one with the most in it.
	const container = sidebar.value.sidebar.containers
		.flatMap((each) => Option.toArray(decodeContainer(each)))
		.reduce<Container | null>(
			(best, each) => (best === null || sizeOf(each) > sizeOf(best) ? each : best),
			null,
		)
	if (container === null) return null
	const { items, spaces, topAppsContainerIDs = [] } = container

	const records = new Map<string, Record>()
	for (const each of items) {
		const record = decodeRecord(each)
		if (Option.isSome(record)) records.set(record.value.id, record.value)
	}

	/** The tabs under `id`, depth first in Arc's order, with the folders they sit in. */
	const tabsUnder = (id: string, folders: ReadonlyArray<ArcFolder>, seen: Set<string>): Array<ArcItem> => {
		const record = records.get(id)
		if (record === undefined || seen.has(id)) return []
		seen.add(id)
		return record.childrenIds.flatMap((childId): Array<ArcItem> => {
			const child = records.get(childId)
			if (child === undefined) return []
			const tab = decodeTab(child.data["tab"])
			if (Option.isSome(tab)) {
				const url = tab.value.savedURL ?? ""
				if (!isWebUrl(url)) return []
				const title = child.title ?? tab.value.savedTitle ?? ""
				return [
					{
						id: child.id,
						url,
						title: title === "" ? url : title,
						favicon: faviconFor(child.id),
						folders,
					},
				]
			}
			const list = decodeList(child.data["list"])
			// A live folder (GitHub pull requests, issues) is filled by Arc from a feed, not saved by the user.
			if (Option.isSome(list) && list.value.automaticLiveFolderData === undefined) {
				const name = child.title ?? "Folder"
				return tabsUnder(child.id, [...folders, { id: child.id, name }], seen)
			}
			return []
		})
	}

	const favorites = strings(topAppsContainerIDs).flatMap((id) => tabsUnder(id, [], new Set()))

	const library: Array<ArcSpace> = spaces.flatMap((each) => {
		const space = decodeSpace(each)
		if (Option.isNone(space)) return []
		const pinnedId = containerOf(space.value, "pinned")
		const icon = Option.getOrUndefined(decodeIcon(space.value.customInfo))?.iconType
		return [
			{
				id: space.value.id,
				title: space.value.title ?? "Space",
				icon: icon?.emoji_v2 ?? (icon?.icon === "triangle" ? "▲" : null),
				colors: colorsOf(space.value.customInfo),
				pinned: pinnedId === undefined ? [] : tabsUnder(pinnedId, [], new Set()),
			},
		]
	})

	return { favorites: dedupe(favorites), spaces: library }
}

const dedupe = (items: ReadonlyArray<ArcItem>): ReadonlyArray<ArcItem> => {
	const seen = new Set<string>()
	return items.filter(({ url }) => !seen.has(url) && (seen.add(url), true))
}

/**
 * Where each chosen space goes in Bark, whose profiles are Arc's spaces: into the profile of the same name
 * (so importing again fills the same ones), else the first such space into the profile on screen
 * (`current`) when no space took it by name, and each other into a new profile (`null`) made after it.
 */
export const spaceHomes = <P extends { readonly name: string }>(
	spaces: ReadonlyArray<ArcSpace>,
	profiles: ReadonlyArray<P>,
	current: P,
): ReadonlyMap<string, P | null> => {
	const byName = (space: ArcSpace) =>
		profiles.find((profile) => profile.name.trim().toLowerCase() === space.title.trim().toLowerCase())
	let currentFree = !spaces.some((space) => byName(space) === current)
	return new Map(
		spaces.map((space) => {
			const named = byName(space)
			if (named !== undefined) return [space.id, named]
			if (currentFree) {
				currentFree = false
				return [space.id, current]
			}
			return [space.id, null]
		}),
	)
}

/**
 * The tabs to open for what the user chose, Favorites first and then each chosen space's pinned tabs, in
 * Arc's order of spaces. A URL comes once to each place it goes, and not at all where Bark has it:
 * `takenIn` gives the URLs already in the place Favorites (`null`) or a space (its id) go to, the same set
 * for two that go to one profile. They keep Arc's titles and icons, which the sidebar shows until each is
 * first visited. `skipped` is how many were left out for being there.
 */
export const importPlan = (
	library: ArcSidebar,
	selection: ArcSelection,
	takenIn: (spaceId: string | null) => Set<string>,
): {
	readonly favorites: ReadonlyArray<ArcItem>
	readonly spaces: ReadonlyArray<{ readonly space: ArcSpace; readonly pinned: ReadonlyArray<ArcItem> }>
	readonly skipped: number
} => {
	let skipped = 0
	const take = (items: ReadonlyArray<ArcItem>, taken: Set<string>) =>
		items.flatMap((item) => {
			if (taken.has(item.url)) {
				skipped += 1
				return []
			}
			taken.add(item.url)
			return [item]
		})
	const favorites = selection.favorites ? take(library.favorites, takenIn(null)) : []
	const chosen = new Set(selection.spaceIds)
	const spaces = library.spaces
		.filter(({ id }) => chosen.has(id))
		.map((space) => ({ space, pinned: take(space.pinned, takenIn(space.id)) }))
	return { favorites, spaces, skipped }
}
