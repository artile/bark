/**
 * The sheet that brings Arc over: its Favorites, the pinned tabs of the spaces the user picks, its
 * sign-ins (cookies) and its extensions. It is drawn in the overlay's view, over the page (`apps/shell/src/browser.ts`), while
 * `BrowserState.overlay` is `ArcImport`, and `BrowserState.arcImport` says how far the import is. The
 * shell reads Arc and does the importing, so the sheet only keeps what was left unticked.
 *
 * The glow behind its heading is made of the colours of the spaces that are coming along, so unticking a
 * space takes its colour out of the sheet.
 *
 * Closed, it sinks away before it goes, as the other overlays do (`SiteControls.ts`): it keeps drawing
 * what it last showed, with `leaving` on its layer, and then tells the shell the overlay's view can go.
 */
import { tinted } from "./presentation.ts"
import {
	ArcImport as ArcImportStage,
	type ArcExtension,
	type ArcImportStep,
	type ArcItem,
	type ArcLibrary,
	type ArcSelection,
	type ArcSpace,
	arcSpaceHasTabs,
	BrowserState,
	hasOverlay,
	ShellCommand,
} from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Layer, Schema, Stream } from "effect"
import {
	type ArcDone,
	broughtOf,
	doneTitleOf,
	importLabelOf,
	installableOf,
	isEmpty,
	isNothing,
	numeral,
	plural,
	selectionOf,
	signInsOf,
	skippedLineOf,
	STEP_LINES,
} from "./arc-library.ts"
import { Icon } from "./Icon.ts"
import {
	COVER,
	Emblem,
	EmptyLayer,
	importFromArc,
	initialOf,
	LIGHT_INK,
	Primary,
	Problems,
	sheetKeys,
	sheetParts,
	Tick,
	Tiles,
} from "./import-sheet.ts"
import { closeOverlay, finishExit, SHEET_EXIT_MS, silent, WaitForExit, waitForExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"

const ArcImportMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ClickedFavorites: {},
	ClickedSpace: { id: Schema.String },
	ClickedSignIns: {},
	ClickedExtensions: {},
	ClickedExtension: { id: Schema.String },
	ClickedHide: {},
	ClickedImport: {},
	ClickedNotNow: {},
	ClickedTryAgain: {},
	ClickedClose: {},
	ClickedDone: {},
	PressedEnterOnQuietButton: {},
	PressedEnter: {},
	PressedEscape: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const ArcImportModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the sheet showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** Everything comes along unless it is unticked, so the sheet keeps what was: whether the Favorites were, */
	leftFavorites: Schema.Boolean,
	/** and the ids of the spaces that were. */
	leftSpaces: Schema.Array(Schema.String),
	/** whether the sign-ins were, and the ids of the extensions that were. */
	leftCookies: Schema.Boolean,
	leftExtensions: Schema.Array(Schema.String),
	/** Import was pressed and the shell has not said it started yet. */
	importing: Schema.Boolean,
})
type ArcImportModel = typeof ArcImportModel.Type

const ArcImportDef = Html.component({
	name: "ArcImport",
	model: ArcImportModel,
	message: ArcImportMessage,
})

type H = Component.Helper<typeof ArcImportDef>

/**
 * The sheet has the keyboard whenever it shows something new, as a dialog does, rather than one of its
 * buttons: Enter and Escape are heard on the document, and Tab goes on to the first thing in it.
 */
const Sheet = Html.ref("ArcImport.sheet", "div")
const focusSheet = HtmlCommand.focus(Sheet, silent)

const isOpen = (browser: BrowserState | null): browser is BrowserState => hasOverlay(browser, "ArcImport")

/** How far the import is. The shell opens the sheet as it starts reading Arc, so no word yet is that. */
const stageOf = (browser: BrowserState): ArcImportStage =>
	browser.arcImport ?? ArcImportStage.cases.Scanning.make({})

const libraryOf = (browser: BrowserState | null): ArcLibrary | null =>
	browser?.arcImport?._tag === "Ready" ? browser.arcImport.library : null

/** The folders a space's pinned tabs sit in, nested ones included. */
const folderCountOf = (space: ArcSpace) => {
	const ids = new Set<string>()
	for (const item of space.pinned) for (const folder of item.folders) ids.add(folder.id)
	return ids.size
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i
/** Bark's own cedar and amber, which fill in wherever Arc gives no colour. */
const BARK_COLORS = ["#c2542d", "#f2a541", "#e9895f", "#f6c98a"]
const DARK_INK = "#2c1a11"

/** How light a `#rrggbb` reads, from 0 to 1. */
const lightnessOf = (hex: string) => {
	const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16) / 255
	return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

const hashOf = (text: string) =>
	Array.from(text).reduce((hash, char) => (hash * 31 + (char.codePointAt(0) ?? 0)) % 360, 7)

interface SpaceColors {
	/** The gradient's two ends. */
	readonly from: string
	readonly to: string
	/** What reads on that gradient: the monogram and the tick. */
	readonly ink: string
}

/**
 * The space's own theme, as Arc's space switcher shows it. A space Arc gives no colour for gets one
 * made from its name, so two unthemed spaces are still told apart.
 */
const colorsOf = (space: ArcSpace): SpaceColors => {
	const colors = space.colors.filter((color) => HEX_COLOR.test(color))
	const from = colors[0]
	if (from === undefined) {
		const hue = hashOf(space.title)
		return { from: `hsl(${hue} 58% 56%)`, to: `hsl(${(hue + 42) % 360} 68% 66%)`, ink: LIGHT_INK }
	}
	const to = colors.at(-1) ?? from
	return { from, to, ink: (lightnessOf(from) + lightnessOf(to)) / 2 > 0.62 ? DARK_INK : LIGHT_INK }
}

/** The four colours of the glow: those of the spaces coming along, then Bark's own. */
const glowOf = (model: ArcImportModel, library: ArcLibrary | null) => {
	const chosen =
		library === null
			? []
			: library.spaces
					.filter(
						(space) =>
							arcSpaceHasTabs(space, !model.leftFavorites) &&
							!model.leftSpaces.includes(space.id),
					)
					.flatMap((space) => space.colors.filter((color) => HEX_COLOR.test(color)).slice(0, 2))
	return [...new Set(chosen), ...BARK_COLORS].slice(0, 4)
}

const SIGN_IN_COLORS = ["#2f8f7b", "#8fd0a2"] as const
const EXTENSION_COLORS = ["#5867d8", "#a48df0"] as const

const FAVORITE_TILES = 12
const SPACE_TILES = 5

const FavoritesCard = (h: H, model: ArcImportModel, favorites: ReadonlyArray<ArcItem>) =>
	tinted(
		h.button
			.key("favorites")
			.class("arc-card arc-favorites")
			.attrs({ type: "button", "aria-pressed": String(!model.leftFavorites) }),
		COVER,
	)
		.on("click", ArcImportMessage.ClickedFavorites())
		.children(
			h.span.class("arc-swatch").children(Icon(h, "star")),
			h.span
				.class("arc-card-text")
				.children(
					h.span.class("arc-card-title").children("Favorites"),
					h.span.class("arc-card-meta").children(plural(favorites.length, "tab", "tabs")),
				),
			Tick(h),
			Tiles(h, favorites, FAVORITE_TILES, "arc"),
		)

const SpaceCard = (h: H, model: ArcImportModel, space: ArcSpace) => {
	const empty = !arcSpaceHasTabs(space, !model.leftFavorites)
	const favorites = model.leftFavorites ? 0 : (space.favoriteIds?.length ?? 0)
	const colors = colorsOf(space)
	const folders = folderCountOf(space)
	const paper = colors.ink === DARK_INK ? "white" : "black"
	return tinted(
		h.button
			.key(space.id)
			.class("arc-card arc-space")
			.attrs({
				type: "button",
				"aria-pressed": String(!empty && !model.leftSpaces.includes(space.id)),
				title: space.title,
			})
			.disabled(empty),
		[colors.from, colors.to, colors.ink, paper],
	)
		.on("click", ArcImportMessage.ClickedSpace({ id: space.id }))
		.children(
			h.span
				.class("arc-swatch", space.icon === null && "monogram")
				.attr("aria-hidden", "true")
				.children(space.icon ?? initialOf(space.title) ?? "·"),
			h.span
				.class("arc-card-text")
				.children(
					h.span.class("arc-card-title").children(space.title),
					h.span
						.class("arc-card-meta")
						.children(
							empty
								? "Nothing pinned"
								: [
										space.pinned.length > 0
											? plural(space.pinned.length, "pinned tab", "pinned tabs")
											: "",
										folders > 0 ? plural(folders, "folder", "folders") : "",
										favorites > 0 ? plural(favorites, "favorite", "favorites") : "",
									]
										.filter(Boolean)
										.join(" · "),
						),
				),
			Tiles(h, space.pinned, SPACE_TILES, "arc"),
			Tick(h),
		)
}

const SignInsCard = (h: H, model: ArcImportModel, sites: number) =>
	tinted(
		h.button
			.key("sign-ins")
			.class("arc-card arc-signins")
			.attrs({ type: "button", "aria-pressed": String(!model.leftCookies) }),
		SIGN_IN_COLORS,
	)
		.on("click", ArcImportMessage.ClickedSignIns())
		.children(
			h.span.class("arc-swatch").children(Icon(h, "key")),
			h.span
				.class("arc-card-text")
				.children(
					h.span.class("arc-card-title").children("Sign-ins"),
					h.span
						.class("arc-card-meta")
						.children(`Stay signed in to ${plural(sites, "site", "sites")}`),
				),
			Tick(h),
			h.span
				.class("arc-privacy")
				.children(Icon(h, "lock"), "Cookies are decrypted on this Mac and never leave it."),
		)

/** One extension: its icon on a tile and its name. One Bark already has is shown as done. */
const ExtensionChip = (h: H, model: ArcImportModel, extension: ArcExtension) => {
	const on = !extension.installed && !model.leftExtensions.includes(extension.id)
	return h.button
		.key(extension.id)
		.class("arc-chip", extension.installed && "installed", !extension.installed && !on && "off")
		.attrs({
			type: "button",
			"aria-pressed": extension.installed ? undefined : String(on),
			"aria-label": extension.installed ? `${extension.name}, already in Bark` : extension.name,
			title: extension.installed ? `${extension.name} is already in Bark` : extension.name,
		})
		.disabled(extension.installed)
		.on("click", ArcImportMessage.ClickedExtension({ id: extension.id }))
		.children(
			h.span.class("arc-tile").children(
				extension.icon === null
					? h.span
							.class("arc-tile-letter")
							.attr("aria-hidden", "true")
							.children(initialOf(extension.name) ?? "·")
					: h.img.attrs({ src: extension.icon, alt: "", draggable: "false" }),
			),
			h.span.class("arc-chip-name").children(extension.name),
			h.span.class("arc-chip-mark").attr("aria-hidden", "true").children(Icon(h, "check")),
		)
}

/**
 * The extensions: the card's head ticks them all or none, and each has a tick of its own under it. A
 * button cannot hold buttons, so this card is a box around its head rather than one button.
 */
const ExtensionsCard = (h: H, model: ArcImportModel, extensions: ReadonlyArray<ArcExtension>) => {
	const open = extensions.filter((extension) => !extension.installed)
	const chosen = open.filter((extension) => !model.leftExtensions.includes(extension.id))
	const installed = extensions.length - open.length
	const pressed = chosen.length === 0 ? "false" : chosen.length === open.length ? "true" : "mixed"
	return tinted(
		h.div
			.key("extensions")
			.class("arc-card arc-extensions", pressed === "false" && open.length > 0 && "off"),
		EXTENSION_COLORS,
	).children(
		h.button
			.class("arc-card-head")
			.attrs({ type: "button", "aria-pressed": open.length === 0 ? undefined : pressed })
			.disabled(open.length === 0)
			.on("click", ArcImportMessage.ClickedExtensions())
			.children(
				h.span.class("arc-swatch").children(Icon(h, "puzzle")),
				h.span
					.class("arc-card-text")
					.children(
						h.span.class("arc-card-title").children("Extensions"),
						h.span
							.class("arc-card-meta")
							.children(
								open.length === 0
									? "All already in Bark"
									: [
											pressed === "mixed"
												? `${chosen.length} of ${plural(open.length, "extension", "extensions")}`
												: `${plural(open.length, "extension", "extensions")} from the Chrome Web Store`,
											installed > 0 &&
												pressed === "mixed" &&
												` · ${installed} already in Bark`,
										],
							),
					),
				Tick(h, pressed === "mixed"),
			),
		h.div
			.class("arc-chips")
			.attrs({ role: "group", "aria-label": "Extensions" })
			.children(extensions.map((extension) => ExtensionChip(h, model, extension))),
	)
}

const {
	Title,
	Heading,
	Quiet,
	Scanning,
	Sheet: SheetView,
} = sheetParts<typeof ArcImportMessage.Type>("arc-title", ArcImportMessage.PressedEnterOnQuietButton())

const Ready = (h: H, model: ArcImportModel, library: ArcLibrary) => {
	const selection = selectionOf(model, library)
	const nothing = isEmpty(library)
	const signIns = signInsOf(library)
	return [
		h.header
			.class("arc-header")
			.children(
				Emblem(h, false),
				nothing
					? Heading(
							h,
							"Arc has nothing to bring",
							"There is nothing in Arc that Bark doesn’t have already.",
						)
					: Heading(h, "Bring Arc with you", "Pick what comes along. Arc stays exactly as it is."),
			),
		h.div
			.class("arc-list")
			.attrs({ role: "group", "aria-label": "What to bring over" })
			.children(
				library.favorites.length > 0 && FavoritesCard(h, model, library.favorites),
				library.spaces.length > 0 && h.h2.key("spaces").class("arc-label").children("Spaces"),
				library.spaces.map((space) => SpaceCard(h, model, space)),
				(signIns !== null || library.extensions.length > 0) &&
					h.h2.key("profile").class("arc-label").children("Also from Arc"),
				signIns !== null && SignInsCard(h, model, signIns.sites),
				library.extensions.length > 0 && ExtensionsCard(h, model, library.extensions),
			),
		h.footer.class("arc-footer").children(
			h.span.class("arc-note"),
			Quiet(h, nothing ? "Close" : "Not Now").on("click", ArcImportMessage.ClickedNotNow()),
			!nothing &&
				Primary(h, model.importing ? "Importing…" : importLabelOf(selection, library))
					.attr("aria-disabled", String(isNothing(selection, library) || model.importing))
					.on("click", ArcImportMessage.ClickedImport()),
		),
	]
}

/** The import under way: the shell does it, and keeps at it if the sheet is hidden meanwhile. */
const Importing = (h: H, step: ArcImportStep, finished: number, total: number) => {
	const fraction = total > 0 ? Math.min(1, Math.max(0, finished / total)) : 0
	return [
		h.header
			.class("arc-header")
			.children(
				Emblem(h, false),
				Heading(h, "Moving you in…", "Bringing everything over. This can take a little while."),
			),
		h.div.class("arc-progress").children(
			h.div
				.class("arc-bar")
				.attrs({
					role: "progressbar",
					"aria-label": "Import progress",
					"aria-valuemin": "0",
					"aria-valuemax": String(total),
					"aria-valuenow": String(finished),
				})
				.children(
					// A sliver from the start, so the bar reads as one before the first step is done.
					h.span.class("arc-bar-fill").attr("data-fraction", String(Math.max(fraction, 0.04))),
				),
			h.p
				.class("arc-step")
				.attr("aria-live", "polite")
				.children(
					h.span.children(STEP_LINES[step]),
					total > 0 &&
						h.span
							.class("arc-step-count")
							.children(`${Math.min(finished + 1, total)} of ${total}`),
				),
			step === "Cookies" &&
				h.p
					.class("arc-keychain")
					.children(
						Icon(h, "lock"),
						h.span.children(
							"macOS may ask to let Bark use ",
							h.strong.children("“Arc Safe Storage”"),
							" from your Keychain. It’s fine to allow it: that is the key to Arc’s sign-ins, and they stay on this Mac.",
						),
					),
		),
		h.footer
			.class("arc-footer")
			.children(
				h.span.class("arc-note").children("Hide this if you like. The import keeps going."),
				Quiet(h, "Hide").on("click", ArcImportMessage.ClickedHide()),
			),
	]
}

const NotFound = (h: H) => [
	h.header
		.class("arc-header")
		.children(
			Emblem(h, false),
			Heading(
				h,
				"Arc isn’t on this computer",
				"Bark looked for Arc’s sidebar and didn’t find one. If you use Arc on another computer, open Bark there to bring it over.",
			),
		),
	h.footer
		.class("arc-footer")
		.children(h.span.class("arc-note"), Primary(h, "Close").on("click", ArcImportMessage.ClickedClose())),
]

const Failed = (h: H, reason: string) => [
	h.header
		.class("arc-header")
		.children(
			Emblem(h, false),
			Heading(
				h,
				"Couldn’t read Arc’s sidebar",
				"Nothing was brought over, and nothing changed in Arc.",
			),
			h.p.class("arc-reason").children(reason),
		),
	h.footer
		.class("arc-footer")
		.children(
			h.span.class("arc-note"),
			Quiet(h, "Close").on("click", ArcImportMessage.ClickedClose()),
			Primary(h, "Try Again").on("click", ArcImportMessage.ClickedTryAgain()),
		),
]

const Done = (h: H, done: ArcDone) => {
	const { problems } = done
	const parts = broughtOf(done).map(({ count, noun }) =>
		h.span.children(h.strong.children(numeral(count)), ` ${noun}`),
	)
	const brought = parts.length > 0
	const troubled = problems.length > 0
	const skipped = skippedLineOf(done)
	return [
		h.header
			.class("arc-header")
			.children(
				Emblem(h, brought),
				Title(h, doneTitleOf(done)),
				h.p
					.class("arc-detail arc-summary")
					.children(
						brought
							? [
									"Brought over ",
									...parts.flatMap((part, index) =>
										index === 0
											? [part]
											: [index === parts.length - 1 ? " and " : ", ", part],
									),
									".",
								]
							: troubled
								? "Nothing was added to Bark."
								: "Everything you picked was already in Bark, so nothing was added.",
					),
				skipped !== null && h.p.class("arc-skipped").children(skipped),
				troubled && Problems(h, problems),
			),
		h.footer
			.class("arc-footer")
			.children(
				h.span.class("arc-note"),
				Primary(h, "Done").on("click", ArcImportMessage.ClickedDone()),
			),
	]
}

const changedBrowserState = ArcImportDef.update("ChangedBrowserState", ($, { state }) => {
	const before = $.model.browser
	if (!isOpen(state)) {
		return isOpen(before)
			? $.evolve({ browser: state, leaving: before }).run(
					waitForExit(SHEET_EXIT_MS, ArcImportMessage.CompletedWaitForExit()),
				)
			: $.evolve({ browser: state })
	}
	// Opened, or opened again mid-exit, which turns the exit around: everything is ticked again.
	if (!isOpen(before)) {
		return $.evolve({
			browser: state,
			leaving: null,
			leftFavorites: false,
			leftSpaces: [],
			leftCookies: false,
			leftExtensions: [],
			importing: false,
		}).run(focusSheet)
	}
	const stage = stageOf(state)
	const shown = stageOf(before)
	if (stage._tag === shown._tag) {
		// The Keychain's note goes with the cookies' step, and the sheet closes up over it rather than jumping.
		return stage._tag === "Importing" && shown._tag === "Importing" && stage.step !== shown.step
			? $.evolve({ browser: state }).viewTransition(["arc"])
			: $.evolve({ browser: state })
	}
	// The sheet grows or shrinks to what it shows next rather than jumping (`arc` in `styles.css`).
	return $.evolve({ browser: state, importing: false }).viewTransition(["arc"]).run(focusSheet)
})

/** What Import would send now, or `null` while there is nothing to send or it was sent already. */
const pendingSelectionOf = (model: ArcImportModel): ArcSelection | null => {
	const library = libraryOf(model.browser)
	if (library === null || model.importing) return null
	const selection = selectionOf(model, library)
	return isNothing(selection, library) ? null : selection
}

const ArcImportNoDeps = ArcImportDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		leftFavorites: false,
		leftSpaces: [],
		leftCookies: false,
		leftExtensions: [],
		importing: false,
	}),
	update: {
		ChangedBrowserState: changedBrowserState,
		ClickedFavorites: ($) => ($.model.importing ? $.model : $.evolve({ leftFavorites: (left) => !left })),
		ClickedSpace: ($, { id }) =>
			$.model.importing
				? $.model
				: $.evolve({
						leftSpaces: (left) =>
							left.includes(id) ? left.filter((each) => each !== id) : [...left, id],
					}),
		ClickedSignIns: ($) => ($.model.importing ? $.model : $.evolve({ leftCookies: (left) => !left })),
		ClickedExtensions: ($) => {
			const library = libraryOf($.model.browser)
			if (library === null || $.model.importing) return $.model
			const ids = installableOf(library).map((extension) => extension.id)
			// All of them ticked, the head unticks them all; with any unticked, it ticks them all.
			return $.evolve({
				leftExtensions: (left) => (ids.some((id) => left.includes(id)) ? [] : ids),
			})
		},
		ClickedExtension: ($, { id }) =>
			$.model.importing
				? $.model
				: $.evolve({
						leftExtensions: (left) =>
							left.includes(id) ? left.filter((each) => each !== id) : [...left, id],
					}),
		// The shell goes on importing with the sheet closed, and shows where it got to when it is opened again.
		ClickedHide: ($) => $.run(closeOverlay),
		ClickedImport: ($) => {
			const selection = pendingSelectionOf($.model)
			return selection === null ? $.model : $.evolve({ importing: true }).run(importFromArc(selection))
		},
		ClickedNotNow: ($) => $.run(closeOverlay),
		PressedEnterOnQuietButton: ($) => $.run(closeOverlay),
		ClickedTryAgain: ($) => $.run(send(ShellCommand.cases.OpenArcImport.make({}))),
		ClickedClose: ($) => $.run(closeOverlay),
		ClickedDone: ($) => $.run(closeOverlay),
		PressedEnter: ($) => {
			if (!isOpen($.model.browser)) return $.model
			const selection = pendingSelectionOf($.model)
			return ArcImportStage.match(stageOf($.model.browser), {
				Scanning: () => $.model,
				Ready: ({ library }) =>
					isEmpty(library)
						? $.run(closeOverlay)
						: selection === null
							? $.model
							: $.evolve({ importing: true }).run(importFromArc(selection)),
				Importing: () => $.model,
				NotFound: () => $.run(closeOverlay),
				Failed: () => $.run(send(ShellCommand.cases.OpenArcImport.make({}))),
				Done: () => $.run(closeOverlay),
			})
		},
		PressedEscape: ($) => $.run(closeOverlay),
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(closeOverlay)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => ArcImportMessage.ChangedBrowserState({ state })),
			),
		),
		isOpen(model.browser) && sheetKeys(ArcImportMessage.PressedEscape(), ArcImportMessage.PressedEnter()),
	],
	view: (h, model) => {
		const leaving = !isOpen(model.browser)
		const browser = leaving ? model.leaving : model.browser
		if (!isOpen(browser)) return EmptyLayer(h)
		const stage = stageOf(browser)
		return SheetView(h, {
			ref: Sheet,
			stage: stage._tag,
			leaving,
			importing: model.importing,
			glow: glowOf(model, libraryOf(browser)),
			pressedOutside: ArcImportMessage.PressedOutside(),
		}).children(
			ArcImportStage.match(stage, {
				Scanning: () =>
					Scanning(
						h,
						"Looking through Arc…",
						"Finding your Favorites, pinned tabs, sign-ins and extensions.",
						true,
						ArcImportMessage.ClickedNotNow(),
					),
				Ready: ({ library }) => Ready(h, model, library),
				Importing: ({ step, finished, total }) => Importing(h, step, finished, total),
				NotFound: () => NotFound(h),
				Failed: ({ reason }) => Failed(h, reason),
				Done: (done) => Done(h, done),
			}),
		)
	},
})

export const ArcImport = ArcImportNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
