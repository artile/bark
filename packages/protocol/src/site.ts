/**
 * The site controls: what the popover on the address bar's sliders button shows and changes for the
 * active tab's site, and the overlay (that popover or the command palette) the shell lays over the page.
 */
import { Schema } from "effect"
import { Boost } from "./boost.ts"
import { ProfileId } from "./profile.ts"
import { TabId } from "./tab-id.ts"

/** A box in the window, in CSS pixels. */
export const Rect = Schema.Struct({
	x: Schema.Finite,
	y: Schema.Finite,
	width: Schema.Finite,
	height: Schema.Finite,
})
export type Rect = typeof Rect.Type

/**
 * What Enter does with the text typed in the command palette: `NewTab` (Cmd+T) opens it in a new tab,
 * `CurrentTab` (Cmd+L) starts from the active tab's URL and navigates that tab, and `Split` (Ctrl+Shift+=)
 * opens it in a new tab in Split View beside the active one, or puts the open tab picked there.
 */
export const PaletteMode = Schema.Literals(["NewTab", "CurrentTab", "Split"])
export type PaletteMode = typeof PaletteMode.Type

/** Settings' sections, in the order they are listed down its side. */
export const SettingsSection = Schema.Literals([
	"General",
	"Appearance",
	"Profiles",
	"Extensions",
	"Privacy",
	"Agents",
	"About",
])
export type SettingsSection = typeof SettingsSection.Type

/** `bark://extensions`, `chrome://settings/privacy`: the browser's own pages, by host and first path segment. */
const BROWSER_PAGE = /^(?:bark|chrome):\/\/([\w-]+)(?:\/([\w-]*))?\/?(?:[?#].*)?$/i

/** Chrome's settings pages that have a section of their own in Bark's, as Chrome names them. */
const CHROME_SETTINGS: ReadonlyMap<string, SettingsSection> = new Map([
	["appearance", "Appearance"],
	["search", "General"],
	["privacy", "Privacy"],
	["clearbrowserdata", "Privacy"],
	["content", "Privacy"],
	["people", "Profiles"],
	["help", "About"],
])

/**
 * Where an address of the browser's own pages goes in Settings: `bark://extensions` and
 * `chrome://extensions` open Settings ▸ Extensions, `chrome://settings/privacy` Settings ▸ Privacy, and
 * `bark://settings` Settings where it was. `null` for any other address, which is loaded as it is.
 */
export const settingsPageOf = (url: string): { readonly section: SettingsSection | null } | null => {
	if (/^bark:\/\/store\/?$/i.test(url.trim())) return { section: "Extensions" }
	const match = BROWSER_PAGE.exec(url.trim())
	if (match === null) return null
	const host = (match[1] ?? "").toLowerCase()
	const path = (match[2] ?? "").toLowerCase()
	if (host === "extensions") return { section: "Extensions" }
	if (host !== "settings") return null
	const named = SettingsSection.literals.find((section) => section.toLowerCase() === path)
	return { section: named ?? CHROME_SETTINGS.get(path) ?? null }
}

/**
 * What floats over the page, in the one transparent view the shell keeps for it: the command palette,
 * the site controls with their arrow pointing at `anchor`, the button that opened them, the theme
 * editor by the sidebar's foot, a profile's name and icon editor, by its icon or name at `anchor`, the sheet that
 * imports from Arc (`BrowserState.arcImport` says how far it is), the Archive, the downloads above the
 * sidebar's foot, the find bar at the active tab's top right, the intro, which covers the whole window
 * while it plays, or Peek's frame around a page.
 *
 * The downloads open two ways, as Arc's bucket does: hovering its button peeks at the latest few
 * (`expanded: false`), which go again when the pointer leaves, and a click shows them all, large. `anchor`
 * is the button, or `null` when they were opened from the menu.
 */
export const Overlay = Schema.TaggedUnion({
	/** Recent tabs across profiles, keeping private tabs separate. Keep the order fixed until Control is released. */
	TabSwitcher: { tabs: Schema.Array(TabId), selected: Schema.Int },
	Palette: {
		mode: PaletteMode,
		mod: Schema.optionalKey(Schema.Struct({ id: Schema.String, command: Schema.String })),
	},
	SiteControls: { anchor: Rect },
	ThemeEditor: {},
	EditProfile: { id: ProfileId, anchor: Rect },
	/** The bottom bar's plus menu (new tab, new profile, theme, import), above the plus at `anchor`. */
	NewMenu: { anchor: Rect },
	/**
	 * One of the browser's own menus (`BrowserState.menu`), opened over nothing else: a tab's or a
	 * folder's from the sidebar. A menu opened from a popover (the site controls' "…") shows over it
	 * without taking the overlay's place.
	 */
	Menu: {},
	ArcImport: {},
	/** The sheet that imports from Chrome and its kind (`BrowserState.chromiumImport` says how far it is). */
	ChromiumImport: {},
	Downloads: { anchor: Schema.NullOr(Rect), expanded: Schema.Boolean },
	/** The profile's Archive (`archive.ts`): its archived and cleared tabs, to search and restore. */
	Archive: {},
	History: {},
	/** Every keyboard shortcut, by what it acts on (⌘/), searchable as the Archive is. */
	Shortcuts: {},
	/**
	 * The feedback sheet (`feedback.ts`): a bug report or an idea. `sending` while the shell posts it, and
	 * `failed` once a send did not go, so the sheet keeps what was written and offers to try again.
	 */
	Feedback: { sending: Schema.Boolean, failed: Schema.Boolean },
	/**
	 * The browser's settings (⌘,): its preferences, profiles, extensions, agents and updates in one sheet,
	 * opened on `section`, or on the one it last showed for `null`.
	 */
	Settings: { section: Schema.NullOr(SettingsSection) },
	/**
	 * The find bar (⌘F), over the active tab's top right corner. Unlike the others it is not modal: the
	 * shell shrinks the overlay's view to the bar alone, so the page keeps the pointer everywhere else.
	 * `request` goes up with every ⌘F, which puts the keyboard back in its field with the text selected.
	 * `searched` is whether the page has answered a search since the bar opened: until it has, the bar
	 * runs what is in its field again and shows no count. `matches` is how many the page has of what was
	 * last searched for, and `active` which of them is selected, from 1 (0 while there are none, or
	 * before Chromium has picked one). `uncounted` is an engine that only says whether there is a match:
	 * `matches` is then 1 or 0, and the bar shows no numbers.
	 */
	Find: {
		request: Schema.Int,
		searched: Schema.Boolean,
		matches: Schema.Int,
		active: Schema.Int,
		uncounted: Schema.optionalKey(Schema.Boolean),
	},
	/**
	 * The intro, which covers the whole window while it plays. With `onboarding` it goes on, once the mark
	 * is built, into the first launch's few steps (bring Arc over, pick a theme, be the default browser)
	 * before the window opens; `BrowserState.arcImport` then says what Arc has, as it does for the sheet.
	 */
	Intro: { onboarding: Schema.Boolean },
	/** A page floating over the tab a link opened it from (`BrowserState.peek`). */
	Peek: {},
	/** A site's permission request, under the address bar; `BrowserState.prompt` says what it asks. */
	PermissionPrompt: {},
	/** A site's or a proxy's request to sign in, under the address bar; `BrowserState.signIn` says who asks. */
	SignIn: {},
	/**
	 * A tab is being dragged from the sidebar, and the page's edges take it into Split View. Unlike the
	 * others it covers only the page, not the sidebar where the drag may still land, and it never has the
	 * keyboard. It goes at once when the drag ends.
	 */
	SplitDrop: { tab: TabId },
})
export type Overlay = typeof Overlay.Type

/**
 * What a site may be allowed or refused; the shell maps Chromium's permissions onto these. `Apps` is
 * opening a link in another app on the computer (`zoommtg:`, `vscode:`): any link that is not the web's.
 */
export const SitePermission = Schema.Literals(["Camera", "Microphone", "Location", "Notifications", "Apps"])
export type SitePermission = typeof SitePermission.Type

export const SITE_PERMISSIONS: ReadonlyArray<SitePermission> = SitePermission.literals

/** `Ask` is a site nobody decided about, which gets the browser's default. */
export const PermissionSetting = Schema.Literals(["Ask", "Allow", "Block"])
export type PermissionSetting = typeof PermissionSetting.Type

/** The setting a click on a permission's row moves it to: Ask, Allow, Block, and round again. */
export const nextPermissionSetting = (setting: PermissionSetting): PermissionSetting =>
	setting === "Ask" ? "Allow" : setting === "Allow" ? "Block" : "Ask"

export const PromptId = Schema.String.pipe(Schema.brand("PromptId"))
export type PromptId = typeof PromptId.Type

/** A link a site asks to open in another app (`Apps`): its scheme, and the app, when the system names one. */
export const AppLink = Schema.Struct({
	/** Without its colon: `zoommtg`. */
	scheme: Schema.String,
	app: Schema.NullOr(Schema.String),
})
export type AppLink = typeof AppLink.Type

/**
 * A request the shell holds until the person answers it: the active tab's site, or a frame in it, asks
 * for permissions that are still `Ask` for it.
 */
export const PermissionPrompt = Schema.Struct({
	id: PromptId,
	/** Who asks: the page's origin, or the frame's when a frame asks. */
	origin: Schema.String,
	/** The page's origin when a frame of another origin asks, which the prompt names too. */
	embedder: Schema.NullOr(Schema.String),
	permissions: Schema.Array(SitePermission),
	/** The link to open, when the site asks to open one in another app (`Apps`). */
	link: Schema.NullOr(AppLink),
})
export type PermissionPrompt = typeof PermissionPrompt.Type

/**
 * How the person answered a prompt. `Allow` and `Block` are remembered for the origin, `AllowOnce` grants
 * this page until it navigates or closes, and `Dismiss` (Escape, a press outside) refuses this request only.
 */
export const PromptAnswer = Schema.Literals(["Allow", "AllowOnce", "Block", "Dismiss"])
export type PromptAnswer = typeof PromptAnswer.Type

export const SignInId = Schema.String.pipe(Schema.brand("SignInId"))
export type SignInId = typeof SignInId.Type

/**
 * A server, or the proxy on the way to it, asks the shown tab to sign in (HTTP authentication). The page
 * loads nothing until the request is answered, so the shell holds it, as Chrome's sign-in dialog does.
 */
export const SignInPrompt = Schema.Struct({
	id: SignInId,
	/** The host asking, with its port when it is not the scheme's own. */
	host: Schema.String,
	/** What the server calls the place being signed in to, as it sent it; often empty. */
	realm: Schema.String,
	/** Whether a proxy asks rather than the site. */
	proxy: Schema.Boolean,
})
export type SignInPrompt = typeof SignInPrompt.Type

export const Credentials = Schema.Struct({ username: Schema.String, password: Schema.String })
export type Credentials = typeof Credentials.Type

const PERMISSION_WISHES = {
	Camera: "use your camera",
	Microphone: "use your microphone",
	Location: "know your location",
	Notifications: "show notifications",
	Apps: "open a link in another app",
} satisfies Record<SitePermission, string>

/** Opening `link`, as the prompt says it: by the app's name, else by the kind of link it is. */
const appWish = (link: AppLink | null) =>
	link === null
		? PERMISSION_WISHES.Apps
		: link.app === null
			? `open a ${link.scheme}: link in another app`
			: `open ${link.app}`

/**
 * What the site asks, as the prompt says it: "use your camera and use your microphone" reads as one, and
 * opening a link names the app it opens in.
 */
export const promptWish = (
	permissions: ReadonlyArray<SitePermission>,
	link: AppLink | null = null,
): string => {
	const media = permissions.includes("Camera") && permissions.includes("Microphone")
	const wishes = [
		...(media ? ["use your camera and microphone"] : []),
		...permissions
			.filter((each) => !media || (each !== "Camera" && each !== "Microphone"))
			.map((each) => (each === "Apps" ? appWish(link) : PERMISSION_WISHES[each])),
	]
	return wishes.length <= 1
		? (wishes[0] ?? "")
		: `${wishes.slice(0, -1).join(", ")} and ${wishes.at(-1) ?? ""}`
}

export const SitePermissions = Schema.Struct({
	Camera: PermissionSetting,
	Microphone: PermissionSetting,
	Location: PermissionSetting,
	Notifications: PermissionSetting,
	Apps: PermissionSetting,
})
export type SitePermissions = typeof SitePermissions.Type

/** The active tab's site, as the site controls show it. */
export const Site = Schema.Struct({
	/** The origin permissions are kept for, or `null` for a page that has none (`about:blank`, a file). */
	origin: Schema.NullOr(Schema.String),
	permissions: SitePermissions,
	muted: Schema.Boolean,
	/** The page's zoom in percent. */
	zoom: Schema.Int,
	/** The site a new boost would be for (`boostHostOf`), or `null` for a page that cannot be boosted. */
	boostHost: Schema.NullOr(Schema.String),
	/** The boost the page has, on or off, or `null` for none. */
	boost: Schema.NullOr(Boost),
})
export type Site = typeof Site.Type

export const ZoomDirection = Schema.Literals(["In", "Out", "Reset"])
export type ZoomDirection = typeof ZoomDirection.Type

const ZOOM_STEP = 10
export const ZOOM_MIN = 30
export const ZOOM_MAX = 300

/** The zoom, in percent, one step from `zoom` in `direction`, kept within what the page can take. */
export const zoomed = (zoom: number, direction: ZoomDirection): number =>
	direction === "Reset"
		? 100
		: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom + (direction === "In" ? ZOOM_STEP : -ZOOM_STEP)))

/**
 * What the footer's chip and the address bar say of the page's connection: `Secure` over https with a
 * certificate the engine trusts, `CertificateError` over https with one the user let in anyway (Visit
 * Anyway), and `NotSecure` otherwise.
 */
export const SiteSecurity = Schema.Literals(["Secure", "NotSecure", "CertificateError"])
export type SiteSecurity = typeof SiteSecurity.Type

export const securityOf = (tab: { readonly url: string; readonly certificateError: boolean }): SiteSecurity =>
	!tab.url.startsWith("https://") ? "NotSecure" : tab.certificateError ? "CertificateError" : "Secure"
