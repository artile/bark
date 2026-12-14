/**
 * What the overlays share for closing. An overlay asked to close (`closeOverlay`) keeps drawing what it
 * showed while its `.leaving` styles animate it away, waits as long as that takes (`waitForExit`), then
 * tells the shell its view can go (`finishExit`). Each overlay keeps its own `CompletedWaitForExit`
 * message, which the wait ends in.
 *
 * Each `*_EXIT_MS` is how long an overlay's exit takes, in milliseconds: the `.leaving` styles it names in
 * `styles.css` are done a frame before it ends, so a change to one is a change to both.
 */
import { ShellCommand } from "@bark/protocol"
import { Command, Component } from "@effect/ui"
import { Effect, Schema } from "effect"
import { send } from "./SendShellCommand.ts"

/** `.palette-layer.leaving`: the palette's, which the archive, feedback, settings and shortcuts borrow. */
export const PALETTE_EXIT_MS = 120
/** `.tab-switcher-layer.leaving`. */
export const TAB_SWITCHER_EXIT_MS = 100
/** `.find-layer.leaving`. */
export const FIND_EXIT_MS = 130
/** `.bark-menu-layer.leaving`. */
export const MENU_EXIT_MS = 150
/** `.new-menu-layer.leaving`. */
export const NEW_MENU_EXIT_MS = 150
/** `.peek-layer.leaving`. */
export const PEEK_EXIT_MS = 150
/** `.site-layer.leaving`: the site controls', which the permission prompt and sign-in borrow. */
export const SITE_EXIT_MS = 150
/** `.icon-picker-layer.leaving`: the profile editor's. */
export const ICON_PICKER_EXIT_MS = 150
/** `.te-layer.leaving`: the theme editor's. */
export const THEME_EDITOR_EXIT_MS = 150
/** `.dl-layer.leaving`: the downloads card's. */
export const DOWNLOADS_EXIT_MS = 160
/** `.toast-layer.leaving`. */
export const TOAST_EXIT_MS = 160
/** `.arc-layer.leaving`: the Arc import sheet's, which the Chromium import sheet borrows. */
export const SHEET_EXIT_MS = 170

/** Waits out an overlay's exit. Closed, opened and closed again within one exit, the last close's wait ends it. */
export class WaitForExit extends Command.Service<WaitForExit>()("overlay/WaitForExit", {
	args: { millis: Schema.Int },
	success: Schema.Void,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(Effect.succeed(({ millis }) => Effect.sleep(millis)))
}

/** Waits `millis` for an overlay's exit, then sends `completed`, the overlay's own message for it. */
export const waitForExit = <M>(millis: number, completed: M) =>
	WaitForExit.make({ millis }).pipe(Command.as(completed))

/** Asks the shell to close the overlay, which the next state says it did. */
export const closeOverlay = send(ShellCommand.cases.CloseOverlay.make({}))

/** Tells the shell the overlay's exit is over, so it can take the overlay's view away. */
export const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

/** The result of a Command nothing reads, such as a focus or a scroll. */
export const silent = () => Component.noop
