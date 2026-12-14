/**
 * A Little Arc's toolbar, after Arc's: a link another app opened in Bark comes up in a small window of
 * its own, and this is drawn across that window, under its page, in the profile's theme. Its toolbar has
 * Back, Forward and Reload, the page's title and site, Copy Link, and Open in Bark, which moves the page
 * into the main window as a Today tab. What a shortcut or Copy Link just did shows in place of the title
 * for a moment, as the main window's toast does, and the two fade across each other. The shell loads the
 * UI's build with `?view=little&id=…` for it (`apps/shell/src/browser.ts`), and it reads its window's page
 * from `BrowserState.littleArcs`.
 */
import {
	BrowserState,
	LITTLE_ARC_TOOLBAR_HEIGHT,
	type LittleArc as LittleArcPage,
	LittleArcId,
	type LittleArcNavigation,
	ShellCommand,
	Toast,
} from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema, Stream } from "effect"
import { ModStrip } from "./app/Widget.ts"
import { Icon } from "./Icon.ts"
import { ariaShortcuts, isMac, primaryKeys } from "./keys.ts"
import { Spark } from "./Spark.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { displayAddress } from "./tabs.ts"
import { shownTheme, themeStyle } from "./theme.ts"
import { wordsOf } from "./Toast.ts"

const LittleArcProps = Schema.Struct({ id: LittleArcId })

const LittleArcMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ClickedMod: { id: Schema.String, command: Schema.String },
	ClickedBack: {},
	ClickedForward: {},
	ClickedReload: {},
	ClickedCopyLink: {},
	ClickedOpenInBark: {},
})

const LittleArcModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** The last thing its toolbar said, which it keeps showing while that fades back to the title. */
	said: Schema.NullOr(Toast),
})

const LittleArcDef = Html.component({
	name: "LittleArc",
	props: LittleArcProps,
	model: LittleArcModel,
	message: LittleArcMessage,
})

type H = Component.Helper<typeof LittleArcDef>

const navigate = (id: LittleArcId, navigation: LittleArcNavigation) =>
	send(ShellCommand.cases.NavigateLittleArc.make({ id, navigation }))

const Favicon = (h: H, page: LittleArcPage) =>
	page.favicon === null
		? h.span.class("favicon placeholder").children((page.title || displayAddress(page.url)).slice(0, 1))
		: h.img.class("favicon").attrs({ src: page.favicon, alt: "" })

const Said = (h: H, toast: Toast) => {
	const { glyph, text } = wordsOf(toast)
	// Keyed by the toast, so the same words again rise again.
	return h.div
		.key(String(toast.id))
		.class("little-arc-toast")
		.children(Icon(h, glyph), h.span.class("toast-text").children(text))
}

/**
 * The page's title and site, and over them what the toolbar says. The two share the place and fade across
 * each other (`.little-arc-site.saying` in `styles.css`); the one out of sight is hidden from readers too.
 */
const Site = (h: H, page: LittleArcPage, said: Toast | null) =>
	h.div.class("little-arc-site", page.toast !== null && "saying").children(
		h.div
			.class("little-arc-page")
			.children(
				Favicon(h, page),
				h.span.class("little-arc-title").children(page.title || displayAddress(page.url)),
				page.title !== "" && h.span.class("little-arc-address").children(displayAddress(page.url)),
			),
		// Always there, so a screen reader hears the words arrive in it.
		h.div
			.class("little-arc-said")
			.attrs({ role: "status", "aria-live": "polite" })
			.children(said !== null && Said(h, said)),
	)

const Toolbar = (h: H, browser: BrowserState, page: LittleArcPage, said: Toast | null, mac: boolean) => {
	const keys = primaryKeys(browser, "OpenInTab")
	return h.div
		.class("little-arc-toolbar", !mac && "windows-caption")
		.style({ height: `${LITTLE_ARC_TOOLBAR_HEIGHT}px` })
		.children(
			mac && h.div.class("traffic-lights"),
			h.button
				.class("icon-button")
				.attrs({ title: "Back", "aria-label": "Back" })
				.disabled(!page.canGoBack)
				.on("click", LittleArcMessage.ClickedBack())
				.children(Icon(h, "back")),
			h.button
				.class("icon-button")
				.attrs({ title: "Forward", "aria-label": "Forward" })
				.disabled(!page.canGoForward)
				.on("click", LittleArcMessage.ClickedForward())
				.children(Icon(h, "forward")),
			h.button
				.class("icon-button", page.loading && "loading")
				.attrs({ title: "Reload", "aria-label": "Reload" })
				.on("click", LittleArcMessage.ClickedReload())
				.children(Icon(h, "reload")),
			Site(h, page, said),
			ModStrip(h, browser, "littleArc", (id, command) => LittleArcMessage.ClickedMod({ id, command })),
			h.button
				.class("icon-button")
				.attrs({ title: "Copy Link", "aria-label": "Copy Link" })
				.on("click", LittleArcMessage.ClickedCopyLink())
				.children(
					Icon(h, page.toast?.kind === "CopiedUrl" ? "check" : "link"),
					page.toast?.kind === "CopiedUrl" && Spark(h),
				),
			h.button
				.class("little-arc-open")
				.attrs({
					title: "Move this page into Bark's window as a tab",
					"aria-keyshortcuts": ariaShortcuts(browser, "OpenInTab"),
				})
				.on("click", LittleArcMessage.ClickedOpenInBark())
				.children(
					h.span.children("Open in Bark"),
					// Its shortcut, as Arc shows its own; making the window big does the same.
					keys.length > 0 &&
						h.span
							.class("little-arc-keys")
							.attr("aria-hidden", "true")
							.children(keys.map((key) => h.kbd.children(key))),
				),
		)
}

export const LittleArc = LittleArcDef.make({
	init: () => ({ browser: null, said: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			const toast = state.littleArcs.find((each) => each.id === $.props.id)?.toast ?? null
			return $.evolve({ browser: state, said: toast ?? $.model.said })
		},
		ClickedMod: ($, { id, command }) =>
			$.model.browser === null
				? $.model
				: $.run(
						send(
							ShellCommand.cases.OpenModCommand.make({
								profile: $.model.browser.activeProfileId,
								id,
								command,
								detach: true,
							}),
						),
					),
		ClickedBack: ($) => $.run(navigate($.props.id, "Back")),
		ClickedForward: ($) => $.run(navigate($.props.id, "Forward")),
		ClickedReload: ($) => $.run(navigate($.props.id, "Reload")),
		ClickedCopyLink: ($) => $.run(send(ShellCommand.cases.CopyLittleArcUrl.make({ id: $.props.id }))),
		ClickedOpenInBark: ($) =>
			$.run(send(ShellCommand.cases.OpenLittleArcInWindow.make({ id: $.props.id }))),
	},
	subscriptions: () => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => LittleArcMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const { browser } = model
		const page = browser?.littleArcs.find((each) => each.id === h.props.id)
		// It wears the theme of the profile it opened in, whichever the main window shows.
		const owner = browser?.profiles.find((each) => each.id === page?.profile)
		const themed =
			browser === null || owner === undefined ? browser : { ...browser, themeId: owner.themeId }
		return h.div
			.class("little-arc")
			.style(themeStyle(shownTheme(themed).backdrop))
			.children(
				h.div.class("backdrop"),
				browser !== null &&
					page !== undefined &&
					Toolbar(h, browser, page, model.said, isMac(browser)),
			)
	},
}).pipe(Component.provide(SendShellCommand.layer))
