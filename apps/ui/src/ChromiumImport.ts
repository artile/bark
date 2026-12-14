/**
 * The sheet that brings Chrome and its kind over (Edge, Brave, Vivaldi, Chromium, and Arc's history): the
 * user picks one profile of the browsers found here, and its bookmarks, its history or both. It is drawn
 * in the overlay's view while `BrowserState.overlay` is `ChromiumImport`, and `BrowserState.chromiumImport`
 * says how far the import is. The shell looks for the browsers and does the importing, so the sheet only
 * keeps which profile is picked and what was unticked. It is the Arc sheet's sibling (`ArcImport.ts`), in
 * its clothes: the same cards, buttons and exit.
 */
import {
	type BrowserState,
	hasOverlay,
	BrowserState as BrowserStateSchema,
	type ChromiumBrowser,
	ChromiumImport as ChromiumImportStage,
	type ChromiumImportStep,
	type ChromiumProfile,
	type ChromiumSelection,
} from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Layer, Match, Schema, Stream } from "effect"
import {
	CHROMIUM_STEP_LINES,
	CHROMIUM_STEP_PROGRESS,
	type ChromiumDone,
	chromiumDoneLineOf,
	chromiumDoneTitleOf,
	chromiumImportLabelOf,
	chromiumSelectionOf,
	chromiumSkippedLineOf,
	choicesOf,
	contentsOf,
	isNothingPicked,
	pickedOf,
	profileLabelOf,
} from "./chromium-library.ts"
import { plural } from "./arc-library.ts"
import { Icon } from "./Icon.ts"
import {
	Emblem,
	EmptyLayer,
	importFromChromium,
	LIGHT_INK,
	Primary,
	Problems,
	sheetKeys,
	sheetParts,
	Tick,
} from "./import-sheet.ts"
import { closeOverlay, finishExit, SHEET_EXIT_MS, silent, WaitForExit, waitForExit } from "./overlay-exit.ts"
import { SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"

const ChromiumImportMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserStateSchema },
	ClickedProfile: { id: Schema.String },
	ClickedBookmarks: {},
	ClickedHistory: {},
	ClickedImport: {},
	ClickedHide: {},
	ClickedNotNow: {},
	ClickedDone: {},
	PressedEnterOnQuietButton: {},
	PressedEnter: {},
	PressedEscape: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const ChromiumImportModel = Schema.Struct({
	browser: Schema.NullOr(BrowserStateSchema),
	/** What the sheet showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserStateSchema),
	/** The profile picked, or `null` for the first one found. */
	picked: Schema.NullOr(Schema.String),
	/** Everything the profile has comes along unless it is unticked. */
	leftBookmarks: Schema.Boolean,
	leftHistory: Schema.Boolean,
	/** Import was pressed and the shell has not said it started yet. */
	importing: Schema.Boolean,
})
type ChromiumImportModel = typeof ChromiumImportModel.Type

const ChromiumImportDef = Html.component({
	name: "ChromiumImport",
	model: ChromiumImportModel,
	message: ChromiumImportMessage,
})

type H = Component.Helper<typeof ChromiumImportDef>

/** The sheet has the keyboard whenever it shows something new, as the Arc sheet does. */
const Sheet = Html.ref("ChromiumImport.sheet", "div")
const focusSheet = HtmlCommand.focus(Sheet, silent)

const isOpen = (browser: BrowserState | null): browser is BrowserState =>
	hasOverlay(browser, "ChromiumImport")

/** How far the import is. The shell opens the sheet as it starts looking, so no word yet is that. */
const stageOf = (browser: BrowserState): ChromiumImportStage =>
	browser.chromiumImport ?? ChromiumImportStage.cases.Scanning.make({})

const profilesOf = (browser: BrowserState | null): ReadonlyArray<ChromiumProfile> =>
	browser?.chromiumImport?._tag === "Ready" ? browser.chromiumImport.profiles : []

/** What Import would send now, or `null` while there is nothing to send or it was sent already. */
const pendingSelectionOf = (model: ChromiumImportModel): ChromiumSelection | null => {
	const profile = pickedOf(model, profilesOf(model.browser))
	if (profile === null || model.importing) return null
	const selection = chromiumSelectionOf(model, profile)
	return isNothingPicked(selection) ? null : selection
}

/** The sheet's glow: Chrome's blue and green, then Bark's cedar and amber. */
const CHROME_GLOW = ["#4285f4", "#34a853", "var(--cedar)", "var(--amber)"]

/** Each browser's colours, as its icon has them, for its card's swatch. */
const colorsOf = (browser: ChromiumBrowser) =>
	Match.value(browser).pipe(
		Match.when("Chrome", () => ({ from: "#4285f4", to: "#34a853" })),
		Match.when("Edge", () => ({ from: "#0c59a4", to: "#2bc4e2" })),
		Match.when("Brave", () => ({ from: "#fb542b", to: "#ff8a3d" })),
		Match.when("Vivaldi", () => ({ from: "#ef3939", to: "#ff7a6b" })),
		Match.when("Chromium", () => ({ from: "#5b8def", to: "#a3c2ff" })),
		Match.when("Arc", () => ({ from: "#ff5060", to: "#5b5bd6" })),
		Match.exhaustive,
	)

const ProfileCard = (
	h: H,
	profile: ChromiumProfile,
	profiles: ReadonlyArray<ChromiumProfile>,
	picked: boolean,
	index: number,
) => {
	const { from, to } = colorsOf(profile.browser)
	return h.button
		.key(profile.id)
		.class("arc-card arc-space")
		.attrs({
			type: "button",
			role: "radio",
			"aria-checked": String(picked),
			"aria-pressed": String(picked),
		})
		.style({
			"--arc-from": from,
			"--arc-to": to,
			"--arc-ink": LIGHT_INK,
			"--arc-index": String(Math.min(index, 10)),
		})
		.on("click", ChromiumImportMessage.ClickedProfile({ id: profile.id }))
		.children(
			h.span
				.class("arc-swatch monogram")
				.attr("aria-hidden", "true")
				.children(profile.browser.slice(0, 1)),
			h.span
				.class("arc-card-text")
				.children(
					h.span.class("arc-card-title").children(profileLabelOf(profile, profiles)),
					h.span.class("arc-card-meta").children(contentsOf(profile)),
				),
			Tick(h),
		)
}

/** One of the two things a profile brings: its tick, what it is, and where it goes in Bark. */
const PartCard = (
	h: H,
	options: {
		readonly key: string
		readonly glyph: "pin" | "reopen"
		readonly title: string
		readonly meta: string
		readonly on: boolean
		readonly message: typeof ChromiumImportMessage.Type
		readonly colors: { readonly from: string; readonly to: string }
		/** There, but with nothing it can bring: shown unticked, and pressing it does nothing. */
		readonly disabled?: boolean
	},
) =>
	h.button
		.key(options.key)
		.class("arc-card")
		.attrs({ type: "button", "aria-pressed": String(options.on) })
		.disabled(options.disabled ?? false)
		.style({ "--arc-from": options.colors.from, "--arc-to": options.colors.to, "--arc-ink": LIGHT_INK })
		.on("click", options.message)
		.children(
			h.span.class("arc-swatch").children(Icon(h, options.glyph)),
			h.span
				.class("arc-card-text")
				.children(
					h.span.class("arc-card-title").children(options.title),
					h.span.class("arc-card-meta").children(options.meta),
				),
			Tick(h),
		)

const {
	Title,
	Heading,
	Quiet,
	Scanning,
	Sheet: SheetView,
} = sheetParts<typeof ChromiumImportMessage.Type>(
	"chromium-title",
	ChromiumImportMessage.PressedEnterOnQuietButton(),
)

const NoneFound = (h: H) => [
	h.header
		.class("arc-header")
		.children(
			Emblem(h, false),
			Heading(
				h,
				"No other browser here",
				"Bark looked for Chrome, Edge, Brave, Vivaldi and Chromium on this computer and found no bookmarks or history to bring over.",
			),
		),
	h.footer
		.class("arc-footer")
		.children(
			h.span.class("arc-note"),
			Primary(h, "Close").on("click", ChromiumImportMessage.ClickedDone()),
		),
]

const Ready = (h: H, model: ChromiumImportModel, profiles: ReadonlyArray<ChromiumProfile>) => {
	const choices = choicesOf(profiles)
	const picked = pickedOf(model, profiles)
	if (picked === null) return NoneFound(h)
	const selection = chromiumSelectionOf(model, picked)
	const { from, to } = colorsOf(picked.browser)
	return [
		h.header
			.class("arc-header")
			.children(
				Emblem(h, false),
				Heading(
					h,
					"Bring your bookmarks along",
					"Pick a browser. It stays exactly as it is, and importing again only adds what’s new.",
				),
			),
		h.div.class("arc-list").children(
			choices.length > 1 && h.h2.key("from").class("arc-label").children("From"),
			choices.length > 1 &&
				h.div
					.key("profiles")
					.class("arc-list")
					.attrs({ role: "radiogroup", "aria-label": "Browser" })
					.children(
						choices.map((profile, index) =>
							ProfileCard(h, profile, profiles, profile.id === picked.id, index),
						),
					),
			h.h2
				.key("what")
				.class("arc-label")
				.children(`From ${profileLabelOf(picked, profiles)}`),
			picked.bookmarks > 0 &&
				PartCard(h, {
					key: "bookmarks",
					glyph: "pin",
					title: "Bookmarks",
					meta: `${plural(picked.bookmarks, "bookmark", "bookmarks")} as Pinned tabs, in one folder`,
					on: selection.bookmarks,
					message: ChromiumImportMessage.ClickedBookmarks(),
					colors: { from, to },
				}),
			// Its bookmarks are there but could not be read: said here, rather than left out without a word.
			picked.bookmarks === 0 &&
				picked.bookmarksProblem !== null &&
				PartCard(h, {
					key: "bookmarks",
					glyph: "pin",
					title: "Bookmarks",
					meta: picked.bookmarksProblem,
					on: false,
					message: ChromiumImportMessage.ClickedBookmarks(),
					colors: { from, to },
					disabled: true,
				}),
			picked.history &&
				PartCard(h, {
					key: "history",
					glyph: "reopen",
					title: "History",
					meta: "All recorded visits, including repeat visits",
					on: selection.history,
					message: ChromiumImportMessage.ClickedHistory(),
					colors: { from: "#2f8f7b", to: "#8fd0a2" },
				}),
		),
		h.footer.class("arc-footer").children(
			h.span.class("arc-note").children("Passwords and sign-ins stay where they are."),
			Quiet(h, "Not Now").on("click", ChromiumImportMessage.ClickedNotNow()),
			Primary(h, model.importing ? "Importing…" : chromiumImportLabelOf(selection, picked))
				.attr("aria-disabled", String(isNothingPicked(selection) || model.importing))
				.on("click", ChromiumImportMessage.ClickedImport()),
		),
	]
}

const Importing = (h: H, step: ChromiumImportStep) => {
	const fraction = CHROMIUM_STEP_PROGRESS[step]
	return [
		h.header
			.class("arc-header")
			.children(Emblem(h, false), Heading(h, "Moving you in…", "This only takes a moment.")),
		h.div.class("arc-progress").children(
			h.div
				.class("arc-bar")
				.attrs({ role: "progressbar", "aria-label": "Import progress" })
				.children(
					h.span.class("arc-bar-fill").style({ transform: `translateX(${(fraction - 1) * 100}%)` }),
				),
			h.p
				.class("arc-step")
				.attr("aria-live", "polite")
				.children(h.span.children(CHROMIUM_STEP_LINES[step])),
		),
		h.footer
			.class("arc-footer")
			.children(
				h.span.class("arc-note").children("Hide this if you like. The import keeps going."),
				Quiet(h, "Hide").on("click", ChromiumImportMessage.ClickedHide()),
			),
	]
}

const Done = (h: H, done: ChromiumDone) => {
	const skipped = chromiumSkippedLineOf(done)
	const brought = done.pinned > 0 || done.history > 0
	return [
		h.header
			.class("arc-header")
			.children(
				Emblem(h, brought),
				Title(h, chromiumDoneTitleOf(done)),
				h.p.class("arc-detail arc-summary").children(chromiumDoneLineOf(done)),
				skipped !== null && h.p.class("arc-skipped").children(skipped),
				done.problems.length > 0 && Problems(h, done.problems),
			),
		h.footer
			.class("arc-footer")
			.children(
				h.span.class("arc-note"),
				Primary(h, "Done").on("click", ChromiumImportMessage.ClickedDone()),
			),
	]
}

const changedBrowserState = ChromiumImportDef.update("ChangedBrowserState", ($, { state }) => {
	const before = $.model.browser
	if (!isOpen(state)) {
		return isOpen(before)
			? $.evolve({ browser: state, leaving: before }).run(
					waitForExit(SHEET_EXIT_MS, ChromiumImportMessage.CompletedWaitForExit()),
				)
			: $.evolve({ browser: state })
	}
	// Opened, or opened again mid-exit: everything is ticked again, the first profile picked.
	if (!isOpen(before)) {
		return $.evolve({
			browser: state,
			leaving: null,
			picked: null,
			leftBookmarks: false,
			leftHistory: false,
			importing: false,
		}).run(focusSheet)
	}
	if (stageOf(state)._tag === stageOf(before)._tag) return $.evolve({ browser: state })
	// The sheet grows or shrinks to what it shows next rather than jumping (`arc` in `styles.css`).
	return $.evolve({ browser: state, importing: false }).viewTransition(["arc"]).run(focusSheet)
})

const requestedImport = ChromiumImportDef.update(($) => {
	const selection = pendingSelectionOf($.model)
	return selection === null ? $.model : $.evolve({ importing: true }).run(importFromChromium(selection))
})

const ChromiumImportNoDeps = ChromiumImportDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		picked: null,
		leftBookmarks: false,
		leftHistory: false,
		importing: false,
	}),
	update: {
		ChangedBrowserState: changedBrowserState,
		ClickedProfile: ($, { id }) => ($.model.importing ? $.model : $.evolve({ picked: id })),
		ClickedBookmarks: ($) => ($.model.importing ? $.model : $.evolve({ leftBookmarks: (left) => !left })),
		ClickedHistory: ($) => ($.model.importing ? $.model : $.evolve({ leftHistory: (left) => !left })),
		ClickedImport: requestedImport,
		// The shell goes on importing with the sheet closed, and shows where it got to when it is opened again.
		ClickedHide: ($) => $.run(closeOverlay),
		ClickedNotNow: ($) => $.run(closeOverlay),
		ClickedDone: ($) => $.run(closeOverlay),
		PressedEnterOnQuietButton: ($) => $.run(closeOverlay),
		PressedEnter: ($) => {
			if (!isOpen($.model.browser)) return $.model
			return ChromiumImportStage.match(stageOf($.model.browser), {
				Scanning: () => $.model,
				Ready: ({ profiles }) =>
					choicesOf(profiles).length === 0 ? $.run(closeOverlay) : $.combine(requestedImport),
				Importing: () => $.model,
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
				Stream.map((state) => ChromiumImportMessage.ChangedBrowserState({ state })),
			),
		),
		isOpen(model.browser) &&
			sheetKeys(ChromiumImportMessage.PressedEscape(), ChromiumImportMessage.PressedEnter()),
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
			glow: CHROME_GLOW,
			pressedOutside: ChromiumImportMessage.PressedOutside(),
		}).children(
			ChromiumImportStage.match(stage, {
				Scanning: () =>
					Scanning(
						h,
						"Looking for your browsers…",
						"Chrome, Edge, Brave, Vivaldi and Chromium.",
						false,
						ChromiumImportMessage.ClickedNotNow(),
					),
				Ready: ({ profiles }) => Ready(h, model, profiles),
				Importing: ({ step }) => Importing(h, step),
				Done: (done) => Done(h, done),
			}),
		)
	},
})

export const ChromiumImport = ChromiumImportNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)),
)
