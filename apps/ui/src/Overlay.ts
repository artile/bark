/**
 * What the overlay's view shows: the shell lays this page over the window, transparent, while
 * `BrowserState.overlay` is set (`apps/shell/src/browser.ts`): the palette, the site controls, the theme
 * editor, a profile's name and icon editor, the plus menu, the browser's own menus (a tab's, a folder's, the site controls' "…"), the Arc import sheet and the one for Chrome and its kind, the Archive, the keyboard shortcuts, the feedback sheet, Settings, the downloads,
 * the find bar, the intro, Peek's frame, a site's permission prompt or its request to sign in, or the page's edges taking a dragged
 * tab into Split View, and a toast at the page's foot. Each draws itself only while it is the one that is open, so the page under them
 * shows through everywhere else.
 */
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { ArcImport } from "./ArcImport.ts"
import { Archive } from "./Archive.ts"
import { BrowsingHistory } from "./BrowsingHistory.ts"
import { ChromiumImport } from "./ChromiumImport.ts"
import { Downloads } from "./Downloads.ts"
import { Feedback } from "./Feedback.ts"
import { FindBar } from "./FindBar.ts"
import { Intro } from "./Intro.ts"
import { Menu } from "./Menu.ts"
import { NewMenu } from "./NewMenu.ts"
import { Palette } from "./Palette.ts"
import { Peek } from "./Peek.ts"
import { PermissionPrompt } from "./PermissionPrompt.ts"
import { ProfileEditor } from "./ProfileEditor.ts"
import { Settings } from "./Settings.ts"
import { Shortcuts } from "./Shortcuts.ts"
import { SignIn } from "./SignIn.ts"
import { SiteControls } from "./SiteControls.ts"
import { SplitDrop } from "./SplitDrop.ts"
import { TabSwitcher } from "./TabSwitcher.ts"
import { ThemeEditor } from "./ThemeEditor.ts"
import { Toast } from "./Toast.ts"

export const Overlay = Html.component({
	name: "Overlay",
	props: Schema.Struct({ nativeToasts: Schema.optional(Schema.Boolean) }),
	model: Schema.Struct({}),
	message: Schema.Never,
}).make({
	init: () => ({}),
	update: ($) => $.model,
	view: (h) =>
		h.div
			.class("overlay")
			.children(
				Palette(h, {}),
				TabSwitcher(h, {}),
				SiteControls(h, {}),
				ThemeEditor(h, {}),
				ProfileEditor(h, {}),
				NewMenu(h, {}),
				ArcImport(h, {}),
				ChromiumImport(h, {}),
				Archive(h, {}),
				BrowsingHistory(h, {}),
				Shortcuts(h, {}),
				Feedback(h, {}),
				Settings(h, {}),
				Downloads(h, {}),
				FindBar(h, {}),
				Intro(h, {}),
				Peek(h, {}),
				PermissionPrompt(h, {}),
				SignIn(h, {}),
				Menu(h, {}),
				SplitDrop(h, {}),
				!h.props.nativeToasts && Toast(h, {}),
			),
})
