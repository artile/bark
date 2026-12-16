/** The full journal stays in the shell. Only one page of the active profile lives in this overlay. */
import {
	BrowserState,
	hasOverlay,
	isRemembered,
	ShellCommand,
	VisitPage,
	VISITS_PER_PAGE,
	type VisitFilter,
} from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { Icon, ProfileMark } from "./Icon.ts"
import { SheetClose } from "./SheetControls.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import {
	closeOverlay,
	finishExit,
	PALETTE_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"

const BrowsingHistoryMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { browser: BrowserState },
	ReceivedPage: { page: VisitPage },
	UpdatedSearch: { text: Schema.String },
	SettledSearch: { request: Schema.Int },
	UpdatedDate: { value: Schema.String, end: Schema.Boolean },
	ToggledHidden: {},
	ClickedReset: {},
	ClickedRetry: {},
	ClickedPage: { offset: Schema.Int },
	ClickedRemove: { id: Schema.Int },
	RequestedOpen: { id: Schema.Int },
	PressedArrow: { index: Schema.Int },
	ClickedClose: {},
	PressedOutside: {},
	PressedEscape: {},
	CompletedWaitForExit: {},
})
const BrowsingHistoryModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	request: Schema.Int,
	page: Schema.NullOr(VisitPage),
	text: Schema.String,
	start: Schema.String,
	end: Schema.String,
	hidden: Schema.Boolean,
	removing: Schema.Boolean,
	typing: Schema.Boolean,
	focusedRow: Schema.Int,
})
type BrowsingHistoryModel = typeof BrowsingHistoryModel.Type
const HistoryDef = Html.component({
	name: "BrowsingHistory",
	message: BrowsingHistoryMessage,
	model: BrowsingHistoryModel,
})
type H = Component.Helper<typeof HistoryDef>
type Visit = VisitPage["rows"][number]
const field = Html.ref("History.filter", "input")
const result = Html.ref("History.result", "button")
const blank = {
	text: "",
	start: "",
	end: "",
	page: null,
	hidden: false,
	removing: false,
	typing: false,
	focusedRow: 0,
}
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "full" })
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "medium", hourCycle: "h23" })

// Date inputs are local calendar dates. Adding one calendar day handles DST boundaries.
function boundary(value: string, next = false) {
	if (!value) return null
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
	const date = new Date(value + "T00:00:00")
	// Rune supplies a text field. Reject dates JS would silently move to the next month.
	if (date.getDate() !== Number(value.slice(-2))) return null
	if (next) date.setDate(date.getDate() + 1)
	return Number.isFinite(date.getTime()) ? date.getTime() : null
}
const invalidDates = ({ start, end }: BrowsingHistoryModel) => {
	const from = boundary(start)
	const to = boundary(end)
	return (
		(start !== "" && from === null) ||
		(end !== "" && to === null) ||
		(from !== null && to !== null && from > to)
	)
}

const load = (
	$: Component.Step<BrowsingHistoryModel, typeof BrowsingHistoryMessage.Type, never>,
	patch: Partial<BrowsingHistoryModel>,
	offset = 0,
	id?: number,
) => {
	// Invalidate outstanding replies even when an invalid range stops us sending another query.
	const next = $.evolve({
		page: id === undefined ? null : $.model.page,
		removing: id !== undefined,
		typing: false,
		focusedRow: 0,
		request: $.model.request + 1,
		...patch,
	})
	const model = next.model
	if (!model.browser || invalidDates(model)) return next
	const filter: VisitFilter = {
		text: model.text,
		from: boundary(model.start),
		until: boundary(model.end, true),
		includeHidden: model.hidden,
		offset,
	}
	const args = { profile: model.browser.activeProfileId, request: model.request, filter }
	return next.run(
		send(
			id === undefined
				? ShellCommand.cases.QueryVisits.make(args)
				: ShellCommand.cases.ForgetVisit.make({ ...args, id }),
		),
	)
}

const activeProfile = (browser: BrowserState) =>
	browser.profiles.find((profile) => profile.id === browser.activeProfileId)

const currentVisit = (model: BrowsingHistoryModel, id: number) =>
	model.page?.request === model.request ? model.page.rows.find((row) => row.id === id) : undefined

// Never fetch favicons for history. A site's local monogram is stable across its visits.
const VisitRow = (h: H, row: Visit, index: number, focusedRow: number, heading: string | undefined) => {
	const url = URL.parse(row.url)
	const link = url !== null && isRemembered(row.url)
	const embedded = url?.protocol === "data:"
	if (url) {
		url.username = ""
		url.password = ""
	}
	const address = embedded ? "Embedded page" : (url?.href ?? row.url)
	const host = link ? url.hostname.replace(/^www\./, "") : ""
	const title = embedded || !row.title || row.title === row.url ? host || address : row.title
	const tabIndex = index === focusedRow ? "0" : "-1"
	const arrow = ({ key }: { key: string }) =>
		key === "ArrowUp" || key === "ArrowDown"
			? BrowsingHistoryMessage.PressedArrow({ index: index + (key === "ArrowUp" ? -1 : 1) })
			: undefined
	return h.li.key(String(row.id)).children(
		heading && h.h3.class("visit-day").children(heading),
		h.div.class("visit-row").children(
			h.button
				.class("visit-open")
				.ref(result.at(String(index)))
				.attrs({
					tabindex: tabIndex,
					"aria-disabled": String(!link),
					title: link ? address : address + " · Cannot open this type of page",
				})
				.on("keydown", arrow, { preventDefault: true })
				.on("click", BrowsingHistoryMessage.RequestedOpen({ id: row.id }))
				.children(
					h.span.class("visit-time").children(time.format(row.at)),
					h.span
						.class("visit-mark")
						.attr("aria-hidden", "true")
						.children(host ? host[0]?.toUpperCase() : Icon(h, "folder")),
					h.span
						.class("visit-page")
						.children(
							h.span.class("visit-title").attr("dir", "auto").children(title),
							h.span
								.class("visit-url")
								.children(link ? address.replace(/^https?:\/\//i, "") : address),
						),
					h.span
						.class("visit-source")
						.children(row.hidden && h.span.children("Hidden"), row.source),
				),
			h.button
				.class("visit-remove")
				.attrs({
					title: "Remove this visit",
					"aria-label": "Remove visit to " + title,
					tabindex: tabIndex,
				})
				.on("keydown", arrow, { preventDefault: true })
				.on("click", BrowsingHistoryMessage.ClickedRemove({ id: row.id }))
				.children(Icon(h, "close")),
		),
	)
}

const visitCount = (page: VisitPage | null) => {
	if (!page || page.failed) return ""
	const { total, offset, rows } = page
	if (total < 2) return total === 1 ? "1 visit" : "0 visits"
	const start = (offset + 1).toLocaleString()
	const end = (offset + rows.length).toLocaleString()
	return `${start}–${end} of ${total.toLocaleString()} visits`
}

const Empty = (h: H, model: BrowsingHistoryModel) => {
	if (invalidDates(model))
		return h.div
			.class("visit-empty")
			.attr("role", "alert")
			.children(
				(model.start !== "" && boundary(model.start) === null) ||
					(model.end !== "" && boundary(model.end) === null)
					? "Enter a valid date as YYYY-MM-DD."
					: "Choose an end date on or after the start date.",
			)
	if (model.page?.failed)
		return h.div
			.class("visit-empty")
			.attr("role", "alert")
			.children(
				model.removing ? "Could not confirm removal of this visit." : "Could not load history.",
				h.button.on("click", BrowsingHistoryMessage.ClickedRetry()).children("Reload history"),
			)
	return h.div
		.class("visit-empty")
		.attr("role", "status")
		.children(
			!model.page
				? "Loading history…"
				: model.text || model.start || model.end
					? "No matching visits. Try another search or date range."
					: "No visits in this profile yet.",
		)
}

export const BrowsingHistory = HistoryDef.make({
	init: () => ({ ...blank, browser: null, request: 0 }),
	update: {
		ChangedBrowserState: ($, { browser }) => {
			if (!hasOverlay(browser, "History") || activeProfile(browser)?.private !== false) {
				return $.model.browser === null
					? $.model
					: $.evolve({ ...blank, browser: null }).run(
							waitForExit(PALETTE_EXIT_MS, BrowsingHistoryMessage.CompletedWaitForExit()),
						)
			}
			if (browser.activeProfileId === $.model.browser?.activeProfileId) return $.evolve({ browser })
			return load($, { ...blank, browser }).run(HtmlCommand.focus(field, silent))
		},
		ReceivedPage: ($, { page }) =>
			page.profile === $.model.browser?.activeProfileId && page.request === $.model.request
				? $.evolve({ page })
				: $.model,
		UpdatedSearch: ($, { text }) =>
			$.evolve({ text, typing: true, request: $.model.request + 1, page: null }),
		SettledSearch: ($, { request }) =>
			$.model.typing && request === $.model.request ? load($, { request }) : $.model,
		UpdatedDate: ($, { value, end }) => load($, end ? { end: value } : { start: value }),
		ToggledHidden: ($) => load($, { hidden: !$.model.hidden }),
		ClickedReset: ($) => load($, blank).run(HtmlCommand.focus(field, silent)),
		ClickedRetry: ($) => load($, {}).run(HtmlCommand.focus(field, silent)),
		ClickedPage: ($, { offset }) => load($, {}, offset).run(HtmlCommand.focus(field, silent)),
		ClickedRemove: ($, { id }) =>
			currentVisit($.model, id)
				? load($, {}, $.model.page?.offset, id).run(HtmlCommand.focus(field, silent))
				: $.model,
		RequestedOpen: ($, { id }) => {
			const row = currentVisit($.model, id)
			return row && isRemembered(row.url) && URL.canParse(row.url)
				? $.run(send(ShellCommand.cases.OpenTab.make({ input: row.url })))
				: $.model
		},
		PressedArrow: ($, { index }) => {
			if (index < 0) return $.run(HtmlCommand.focus(field, silent))
			return $.model.page?.rows[index]
				? $.evolve({ focusedRow: index })
						.run(HtmlCommand.focus(result.at(String(index)), silent))
						.run(
							HtmlCommand.scrollIntoView(result.at(String(index)), silent, {
								block: "nearest",
							}),
						)
				: $.model
		},
		ClickedClose: ($) => $.run(closeOverlay),
		PressedOutside: ($) => $.run(closeOverlay),
		PressedEscape: ($) => $.run(closeOverlay),
		CompletedWaitForExit: ($) => ($.model.browser === null ? $.run(finishExit) : $.model),
	},
	subscriptions: ({ model }) => [
		// A full-text scan happens in the shell. Only ask once after a burst of keystrokes.
		model.typing &&
			Subscription.make("search", model.request, (request) =>
				Stream.fromEffect(
					Effect.sleep("120 millis").pipe(
						Effect.as(BrowsingHistoryMessage.SettledSearch({ request })),
					),
				),
			),
		Subscription.make(
			"browser",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((browser) => BrowsingHistoryMessage.ChangedBrowserState({ browser })),
			),
		),
		Subscription.make(
			"page",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.visitPages)).pipe(
				Stream.map((page) => BrowsingHistoryMessage.ReceivedPage({ page })),
			),
		),
		model.browser !== null &&
			HtmlSubscription.onDocument("keydown", ({ key, composing }) =>
				key === "Escape" && !composing ? BrowsingHistoryMessage.PressedEscape() : undefined,
			),
	],
	view: (h, m) => {
		const { browser, page } = m
		if (!browser) return h.div
		const active = activeProfile(browser)
		const dateInput = (label: string, end: boolean) =>
			h.label.class("visit-date").children(
				label,
				h.input
					.attrs({ type: "text", placeholder: "YYYY-MM-DD", "aria-label": label, maxlength: "10" })
					.attr("aria-invalid", invalidDates(m) ? "true" : undefined)
					.value(end ? m.end : m.start)
					.on("input", ({ value }) => BrowsingHistoryMessage.UpdatedDate({ value, end })),
			)
		const total = page?.total ?? 0
		const offset = page?.offset ?? 0
		const rows = page?.rows ?? []
		const first = rows[0]
		return h.div.class("palette-layer", "open", "history-layer").children(
			h.div.class("palette-backdrop").on("pointerdown", BrowsingHistoryMessage.PressedOutside()),
			h.div
				.class("palette", "history-panel")
				.attrs({ role: "dialog", "aria-label": "Browsing History", "aria-modal": "true" })
				.children(
					h.header
						.class("visit-header")
						.children(
							Icon(h, "reopen"),
							h.h2.class("visit-heading").children("History"),
							h.span.class("spacer"),
							active &&
								h.span
									.class("visit-profile")
									.children(ProfileMark(h, active), h.span.children(active.name)),
							SheetClose(h, BrowsingHistoryMessage.ClickedClose()),
						),
					h.label.class("visit-search").children(
						Icon(h, "search"),
						h.input
							.ref(field)
							.attrs({
								type: "text",
								placeholder: "Search titles, sites and URLs…",
								"aria-label": "Search history",
								spellcheck: "false",
								autocomplete: "off",
							})
							.value(m.text)
							.on("input", ({ value }) => BrowsingHistoryMessage.UpdatedSearch({ text: value }))
							.on(
								"keydown",
								({ key, composing }) => {
									if (!first || composing) return undefined
									if (key === "ArrowDown")
										return BrowsingHistoryMessage.PressedArrow({ index: 0 })
									return key === "Enter"
										? BrowsingHistoryMessage.RequestedOpen({ id: first.id })
										: undefined
								},
								{ preventDefault: true },
							),
					),
					h.div.class("visit-filters").children(
						dateInput("From", false),
						dateInput("To", true),
						h.button
							.attr("aria-pressed", String(m.hidden))
							.attr("title", "Show visits marked as hidden by the source browser")
							.on("click", BrowsingHistoryMessage.ToggledHidden())
							.children(m.hidden && Icon(h, "check"), "Include hidden"),
						h.button
							.disabled(!m.text && !m.start && !m.end && !m.hidden)
							.on("click", BrowsingHistoryMessage.ClickedReset())
							.children("Reset"),
					),
					rows.length === 0
						? Empty(h, m)
						: h.ul
								.class("visit-list")
								.key(String(offset))
								.attr("aria-label", "Visits")
								.children(
									rows.map((row, index) => {
										const prev = rows[index - 1]
										const date = day.format(row.at)
										return VisitRow(
											h,
											row,
											index,
											m.focusedRow,
											!prev || day.format(prev.at) !== date ? date : undefined,
										)
									}),
								),
					h.footer.class("visit-footer").children(
						h.span.class("visit-count").attr("aria-live", "polite").children(visitCount(page)),
						h.button
							.disabled(offset === 0)
							.on(
								"click",
								BrowsingHistoryMessage.ClickedPage({ offset: offset - VISITS_PER_PAGE }),
							)
							.children(Icon(h, "chevron-left"), "Newer"),
						h.button
							.disabled(offset + rows.length >= total)
							.on(
								"click",
								BrowsingHistoryMessage.ClickedPage({ offset: offset + VISITS_PER_PAGE }),
							)
							.children("Older", Icon(h, "chevron-right")),
					),
				),
		)
	},
}).pipe(Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)))
