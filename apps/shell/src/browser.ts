/**
 * The browser: one window holding the UI's view (full size, under everything), the active tab's view
 * (right of the sidebar), or the panes of its split side by side there (Split View), and, while one is
 * open, the overlay's view over both: the command palette, the site controls, or only around the find bar.
 * Each profile has a persistent session of its own, where its tabs live and Chrome extensions and the
 * Chrome Web Store are installed, and its own tabs, which stay open while another profile is on screen.
 * The UI's two views get versioned changes to `BrowserState`, at most once a frame, and send back `ShellCommand`s.
 *
 * A tab has a page (a view of the engine's, `@bark/engine`) only once it is needed, as in Arc: the saved Favorites and Pinned
 * tabs come back asleep, as their URL, title and icon, and each wakes when it is first selected. A tab
 * can go back to sleep as memory gets tight, keeping its history, and a Today tab left unseen for longer
 * (12 hours by default, per profile) goes to the profile's Archive (`archive.ts`).
 */
import { appDirectory } from "./app-directory.ts"
import { makeBrowserStore, shownIdsOf } from "@bark/browser-state"
import { switchedHistory, webAddress } from "./web-address.ts"
import {
	bothEngines,
	engineOf,
	savedSiteEngines,
	type SiteEngineChoices,
	toggledEngine,
} from "./site-engines.ts"
import {
	actionSupported,
	actionAvailable,
	updateBusy,
	modCommand,
	type ArchiveAfter,
	type ArchivedTabId,
	type ArchiveReason,
	ArcImport,
	arcSpaceHasTabs,
	type Boost,
	boostFor,
	boostHostOf,
	BoostId,
	type ArcItem,
	type ArcLibrary,
	type ArcImportStep,
	type ArcSelection,
	ChromiumImport,
	type ChromiumImportStep,
	type ChromiumSelection,
	type ActionId,
	type AgentState,
	FolderId,
	type GroupColor,
	GroupId,
	FOLDER_NAME_MAX,
	TAB_NAME_MAX,
	NEW_FOLDER_NAME,
	type MediaAction,
	MediaReport,
	type NowPlaying,
	type LittleArc,
	LITTLE_ARC_TOOLBAR_HEIGHT,
	LittleArcId,
	type LittleArcNavigation,
	type Peek,
	type SidePanel,
	type TabGroup,
	type BrowserState,
	SyncRequest,
	type SyncStatus,
	Channel,
	ExtensionInstall,
	MenuId,
	type OpenMenu,
	Overlay,
	type PaletteMode,
	type PermissionPrompt,
	PageProblem,
	type PromptAnswer,
	PRIVACY_URL,
	type PromptId,
	type SignInPrompt,
	nextProfileIcon,
	nextProfileName,
	nextProfileTheme,
	type PermissionSetting,
	ProfileIcon,
	ProfileId,
	profileStep,
	type Rect,
	resolveInput,
	settingsPageOf,
	type BrowsingData,
	clearedSince,
	type Site,
	type SitePermission,
	type ZoomDirection,
	zoomed,
	describeVisit,
	History as HistorySchema,
	type HistoryEntry,
	type HostFeature,
	VisitPage,
	recordVisit,
	MAX_SPLIT_TABS,
	SplitId,
	type SplitSide,
	ShellCommand,
	type Tab,
	TabId,
	TabZone,
	type AddressBarPlace,
	CONTENT_INSET,
	clearedToday,
	clampSidebarWidth,
	clampWindowOpacity,
	DEFAULT_PROFILE_ID,
	DEFAULT_THEME_ID,
	nextAddressBar,
	normalizeAddressBar,
	pageTopOf,
	SIDEBAR_ANIMATION_MS,
	SIDEBAR_WIDTH,
	type Scheme,
	type ThemeColor,
	type ThemeId,
	type FeedbackDiagnostics,
	type FeedbackKind,
	MAX_FEEDBACK_DETAILS,
	MAX_FEEDBACK_TITLE,
	MAX_RUNTIME_VERSIONS,
	type Toast,
	type ToastKind,
	ThemeId as ThemeIdSchema,
} from "@bark/protocol"
import {
	Clock,
	Context,
	Effect,
	Exit,
	type Fiber,
	FiberSet,
	Layer,
	Match,
	Option,
	Predicate,
	Schedule,
	Schema,
	Scope,
	Semaphore,
	Stream,
} from "effect"
import { constVoid } from "effect/Function"
import { randomUUID } from "node:crypto"
import { homedir, release } from "node:os"
import { join } from "node:path"
import { openVisitStore, type VisitStore } from "./visit-store.ts"
import { arcThemeId, arcThemes } from "./arc-themes.ts"
import { CommandLineTool, MCP_ADD_COMMAND } from "./cli-install.ts"
import { clickExtensionButton } from "./extension-button.ts"
import { popupBounds } from "./extension-popup.ts"
import { providerTarget, withProviderState } from "./mod-provider.ts"
import { makeModHost, savedMods } from "./mods.ts"
import { pageMods, savedBoosts } from "./boosts.ts"
import { importPlan, spaceHomes } from "./arc.ts"
import { Arc } from "./arc-import.ts"
import { bookmarksPlan, placeBookmarks } from "./chromium.ts"
import { Chromium } from "./chromium-import.ts"
import { ElectronSignIns } from "./electron-sign-ins.ts"
import { DOCK_ICONS_DIR, dockIconFile } from "./app-icon.ts"
import { ARCHIVE_CHECK_MS, archivable, ArchiveStore, type ArchivingTab } from "./archive.ts"
import { buildMenu } from "./bark-menus.ts"
import {
	extensionsPathOf,
	historyOf,
	type LittleArcWindow,
	live,
	nameOf,
	NOTHING_SAVED,
	type OpenSidePanel,
	type OpenTab,
	type PeekPage,
	pinnedExtensionsFile,
	privateExtensionsRoot,
	type Profile,
	type SavedProfile,
	sitePermissionsFile,
	type SleepingTab,
	titleOf,
	urlOf,
} from "./browser-model.ts"
import { makeDownloads } from "./downloads.ts"
import { installWarnings } from "@bark/engine/extension-manifest"
import { makeImportSheet } from "./imports.ts"
import { agentControlOf, windowModeOf } from "./env.ts"
import { Feedback } from "./feedback.ts"
import { changedLayout, keptSearchEngine, type LayoutPrefs } from "@bark/browser-state/layout-prefs"
import { Haptics } from "./haptics.ts"
import { LIVE_FOLDER_REFRESH } from "./live-folders.ts"
import {
	autoPictureInPicture,
	exitPageFullScreen,
	exitPictureInPicture,
	pauseMedia,
	playMedia,
	togglePictureInPicture,
} from "./media.ts"
import { nowPlayingOf, playingTabs } from "./now-playing.ts"
import { tintOfIcon } from "./favicon-tint.ts"
import { ICON_SCHEME, makeIcons } from "./favicons.ts"
import {
	keepsSnapshot,
	makeSnapshots,
	SNAPSHOT_DIR,
	SNAPSHOT_MAX_WIDTH,
	SNAPSHOT_SCHEME,
	snapshotName,
} from "./snapshots.ts"
import { littleArcGrowth, littleArcPageBounds, peekBounds, sidebarEasing, windowButtonsOf } from "./layout.ts"
import { makeBoostPages } from "./boost-pages.ts"
import { makeLiveFolderSync } from "./live-folder-sync.ts"
import { markdownLink } from "./markdown.ts"
import { makeQuit } from "./quit.ts"
import { edgeColorOf, PAGE_EDGE_HEIGHT } from "./page-color.ts"
import { isWebLink, opensFromPage, sameSite } from "./link-sites.ts"
import { IncomingLinks } from "./links.ts"
import {
	appNameOf,
	appSchemeOf,
	type Decision,
	decodeDecisions,
	decisionsReadable,
	encodeDecisions,
	originOf,
	permissionsFor,
	undecided,
	verdictFor,
	withAnswer,
	withoutOrigin,
	withSetting,
} from "./permissions.ts"
import { makePrompts } from "./prompts.ts"
import { readShortcuts, shortcutActions, switchDirection } from "./shortcuts.ts"
import { appShortcuts, planShortcutImport } from "./arc-shortcut-file.ts"
import { makeSignIns } from "./sign-ins.ts"
import { loadSiteSearches } from "./site-searches.ts"
import { agentView, privateProfileId, privateProfileMeta, savedProfilesOf } from "./private.ts"
import {
	encodeSavedProfiles,
	profileDir,
	type ProfileMeta,
	readableProfiles,
	readProfiles,
} from "./profiles.ts"
import {
	savedAgent,
	savedHistory,
	savedIntro,
	savedLayout,
	savedLiveFolders,
	savedPinnedExtensions,
	savedThemes,
} from "./saved.ts"
import { makeSync } from "./sync/controller.ts"
import { applySidebar } from "./sync/model.ts"
import { Storage } from "./storage.ts"
import {
	describe as describePinned,
	dissolveFolder,
	findFolder,
	folderNode,
	foldersOf,
	insertNode,
	mapFolder,
	moveNode,
	parentOf,
	type PinnedTree,
	placeInPath,
	removeNode,
	tabNode,
	tabsOf as pinnedTabsOf,
} from "@bark/browser-state/pinned"
import { type Placed, placeInZone } from "@bark/browser-state/tabs"
import {
	activeTheme,
	addThemes,
	allThemes,
	deleteTheme,
	editActiveTheme,
	normalize,
	type SavedThemes,
	selectTheme,
	setActiveThemeMode,
} from "./themes.ts"
import { type LifecycleTab, planTabLifecycle } from "./tab-lifecycle.ts"
import { makeViewReconciler } from "./view-reconciler.ts"
import { makeUiUpdates } from "./ui-updates.ts"
import { makeTabPersistence } from "./tab-persistence.ts"
import { makeTimer } from "./timers.ts"
import { Updater } from "./updater.ts"
import { Telemetry } from "./telemetry.ts"
import { type ActionSource, actionUsage, commandUsage, launchUsage, processGoneUsage } from "./usage.ts"
import type { Credentials } from "@bark/protocol"
import { Desktop, MenuItem } from "@bark/engine/desktop"
import {
	type ContextMenuRequest,
	type DeviceRequest,
	type DisplayRequest,
	Engine,
	WindowHost,
	type WindowOptions,
	type EngineName,
	EngineTrial,
	UiHost,
	type ExtensionAction,
	type ExtensionPopup,
	type ExtensionInstallRequest,
	forEachEvent,
	type PermissionRequest,
	type HostWindow,
	type Page,
	type PageMenu,
	type PageMenuContext,
	PageEvent,
	type PageId,
	type PageMessage,
	type SignInRequest,
	type Session,
	type SessionFailed,
	type SidePanelRequest,
	type View,
	WindowEvent,
} from "@bark/engine"

export const StartUrl = Context.Reference<string>("bark/StartUrl", {
	defaultValue: () => "https://www.google.com",
})
/** The submenu of a page's menu that holds the mods' commands. */
const MOD_MENU = "Bark mods"

/** Whether an item of a page's menu for `context` shows in the menu asked for with `params`. */
const shownAt = (context: PageMenuContext, params: ContextMenuRequest) =>
	Match.value(context).pipe(
		Match.when("page", () => true),
		Match.when("link", () => params.linkUrl !== ""),
		Match.when("selection", () => params.selection !== ""),
		Match.when("image", () => params.image),
		Match.exhaustive,
	)

/** The UI's build draws the overlays instead of the sidebar when it is loaded with this. */
const OVERLAY_QUERY = { view: "overlay" }
/**
 * How long a closed overlay's view may stay over the page waiting for the UI to say its exit is over
 * (`FinishedOverlayExit`, some 150ms in). Past it the view goes anyway, so a UI that never answers
 * cannot keep the page from being clicked.
 */
const OVERLAY_EXIT_DEADLINE_MS = 500
/** How long a closing page's `beforeunload` may take before the tab closes anyway. */
const UNLOAD_DEADLINE_MS = 1_000

/**
 * A woken tab's page is drawn over its snapshot with a clear background, so the snapshot shows until the
 * page paints its own. It turns opaque (a page that paints no background of its own is white) once the
 * page has had a moment to draw what it parsed, when it stops loading, or at the latest this long after
 * its document commits. Until it commits there is nothing of the new page to draw, however slow the
 * server, so the snapshot stays.
 */
const WAKING_DEADLINE_MS = 4_000
const WAKING_AFTER_DOM_READY_MS = 250
/** How long a tab left on screen waits after it loads to have its snapshot taken (`snapshots.ts`). */
const SNAPSHOT_AFTER_LOAD_MS = 1_500
/** How long after a page loads or moves within itself its top edge is looked at, so what changed has drawn. */
const EDGE_SAMPLE_DELAY_MS = 120
/** How often the top edge of the pages on screen is looked at again, for changes no event tells of. */
const EDGE_CHECK_MS = 1_000
/** How long a tab taken off the screen stays drawn, under the UI, for its snapshot. */
const SNAPSHOT_DEADLINE_MS = 1_000
/** The page's background once it has drawn, as Chromium's own. */
const PAGE_BACKGROUND = "#ffffff"
const CLEAR_BACKGROUND = "#00000000"

/** How long a toast shows, and how long its exit (`.toast-layer.leaving`) has before its view goes. */
const TOAST_MS = 2000
const TOAST_EXIT_MS = 200
/** How wide a bug report's picture of the tab is at most: enough to read, small enough to send. */
const FEEDBACK_SCREENSHOT_WIDTH = 1600
/**
 * The intro's opening is longer than the other overlays' exits (`INTRO_BEATS` in the UI's
 * `introBeats.ts`), so its view may stay that much longer before it goes unasked.
 */
const INTRO_EXIT_DEADLINE_MS = 1500
/**
 * At launch the window waits for the intro's cover to be drawn before it shows. A UI that never says so
 * (`StartedIntro`) must not leave the browser without a window: past this it shows anyway.
 */
const INTRO_START_DEADLINE_MS = 2000
/** The UI's build draws a Little Arc's toolbar when it is loaded with this and the window's id. */
const littleArcQuery = (id: LittleArcId) => ({ view: "little", id })
/** A Little Arc opens small, as Arc's does: a glance at a link, not a second browser. */
const LITTLE_ARC_WIDTH = 960
const LITTLE_ARC_HEIGHT = 700
/**
 * How long a Little Arc takes to grow into the main window on Open in Bark, its page live all the way, so
 * the page arrives at the size it has as a tab rather than being laid out again once it is there.
 */
const LITTLE_ARC_GROW_MS = 300
/**
 * What a shortcut does to the page the user is looking at when that is not a tab's: a Little Arc's, or
 * Peek's. Every other action runs on the main window (a Little Arc brings it forward first).
 */
const PageAction = Schema.Literals([
	"CloseTab",
	"CopyUrl",
	"CopyMarkdownUrl",
	"Reload",
	"ReloadWithoutCache",
	"ClearCacheAndReload",
	"GoBack",
	"GoForward",
	"ZoomIn",
	"ZoomOut",
	"ActualSize",
	"Print",
	"OpenDevTools",
])
type PageAction = typeof PageAction.Type
const isPageAction = Schema.is(PageAction)
// Menu actions may target a Little Arc even when its page keeps the corresponding keystroke.
const littleArcShortcuts: ReadonlySet<ActionId> = new Set([
	"OpenInTab",
	"CloseTab",
	"Reload",
	"CopyUrl",
	"GoBack",
	"GoForward",
	"ZoomIn",
	"ZoomOut",
	"ActualSize",
])
/** Chrome Web Store ids to install at startup if missing, comma separated: a dev and test convenience. */
/** Where Add Extension… goes: the Chrome Web Store's extensions, which install into the profile on screen. */
const WEB_STORE_URL = "https://chromewebstore.google.com/category/extensions"

const PREINSTALL = (process.env.BARK_EXTENSIONS ?? "").split(",").filter((id) => id !== "")

const encodeVisitPage = Schema.encodeSync(VisitPage)
const encodeHistory = Schema.encodeSync(HistorySchema)
const decodeCommand = Schema.decodeUnknownOption(ShellCommand)
const showsArchive = Overlay.isAnyOf(["Archive", "Palette"])
const leavesPageFocused = Overlay.isAnyOf(["PermissionPrompt", "SplitDrop"])
const modCommandFromUi = ShellCommand.isAnyOf(["SetModState", "OpenModCommand"])
const keepsPaletteOpen = ShellCommand.isAnyOf([
	"FinishedOverlayExit",
	"OpenModCommand",
	"BackModCommand",
	"SetModState",
])
const decodeMediaReport = Schema.decodeUnknownOption(MediaReport)

/** Where the rendered Dock icons are: beside the shell's bundle (`dist/`), or in the packed app's Resources. */
const dockIconsIn = (packaged: boolean, resourcesPath: string) =>
	packaged ? join(resourcesPath, DOCK_ICONS_DIR) : join(appDirectory, DOCK_ICONS_DIR)

/** Dragging on the theme editor edits the theme many times a second; it is written once it rests. */
const THEME_SAVE_DELAY_MS = 300
/**
 * The UI is sent the state at most once in this long. A burst of changes (pages loading at launch, an
 * import adding a hundred tabs) goes as one state, and a lone change still goes at once.
 */
const PUBLISH_INTERVAL_MS = 16
/** The longest a page waits for its site's cookies from the other engine before it loads without them. */
const CARRY_COOKIES_TIMEOUT = "2 seconds"
/** How often to resample memory and reconsider background pages. */
const LIFECYCLE_CHECK_MS = 60 * 1000

/** The longest name a profile can have: past it the bottom bar's tooltips and menus get unwieldy. */
const PROFILE_NAME_MAX = 40

export class Browser extends Context.Service<Browser>()("bark/Browser", {
	make: Effect.gen(function* () {
		const engine = yield* Engine
		const trial = yield* EngineTrial
		const { hybrid, handoff } = Match.value(trial).pipe(
			Match.when({ current: "Hybrid" }, (hybrid) => ({ hybrid, handoff: undefined })),
			Match.orElse((handoff) => ({ hybrid: undefined, handoff })),
		)
		/** The standalone WebKit trial's origins to hand to Chromium, until the window closes. */
		const chromiumSites = new Set<string>()
		/** In one window with both engines, the tabs whose page is WebKit's; the rest are Chromium's. */
		const webKitTabs = new WeakSet<OpenTab>()
		const pendingSwitches = new WeakMap<OpenTab, () => void>()
		/** Tabs switching engine: their next page takes the site's cookies from the engine they leave. */
		const switchingCookies = new WeakSet<OpenTab>()
		const usesChromium = (open: OpenTab) => !webKitTabs.has(open)
		const windowHost = yield* WindowHost
		const uiHost = yield* UiHost
		const desktop = yield* Desktop
		const clock = yield* Clock.Clock
		const feedback = yield* Feedback
		const commandLineTool = yield* CommandLineTool
		const storage = yield* Storage
		const arc = yield* Arc
		const chromium = yield* Chromium
		const electronSignIns = yield* ElectronSignIns
		const archiveStore = yield* ArchiveStore
		const haptics = yield* Haptics
		const incomingLinks = yield* IncomingLinks
		const updater = yield* Updater
		const telemetry = yield* Telemetry
		/** Runs what the engine's callbacks start, which are not Effects, with the layer's services. */
		const runFork = yield* FiberSet.makeRuntime()
		/** The layer's scope: what listens for as long as the browser runs. */
		const browserScope = yield* Effect.scope
		// Let pending profile writes finish before shutdown interrupts the browser's fibers.
		// Otherwise a profile deleted just before quitting can return on the next launch.
		const pendingWrites = yield* FiberSet.make<boolean, never>()
		const save = yield* FiberSet.runtime(pendingWrites)()
		desktop.holdQuit(FiberSet.awaitEmpty(pendingWrites))
		const write = (file: string, text: string) => void save(storage.save(file, text))
		const userData = desktop.path("userData")
		const siteSearches = loadSiteSearches(userData)
		/** What this host cannot do of what the UI offers. It does not change while Bark runs. */
		const unsupported: ReadonlyArray<HostFeature> = [
			...new Set<HostFeature>([
				...(engine.capabilities.unsupported ?? []),
				...(engine.capabilities.pictureInPicture ? [] : ["PictureInPicture" as const]),
				...(engine.capabilities.extensions ? [] : ["Extensions" as const]),
				...(desktop.unsupported ?? []),
			]),
		]
		const loadShortcuts =
			desktop.platform === "darwin"
				? storage.read(join(userData, "shortcuts.json")).pipe(Effect.map(readShortcuts))
				: Effect.undefined
		let shortcuts = yield* loadShortcuts
		const windowMode = yield* windowModeOf(process.env)
		/** Shows a window as `BARK_WINDOW` says: in front, behind the current app, or not at all. */
		const showIn = (target: HostWindow) =>
			Match.value(windowMode).pipe(
				Match.when("shown", () => target.show()),
				Match.when("background", () => target.showInactive()),
				Match.when("hidden", () => undefined),
				Match.exhaustive,
			)
		const layoutFile = join(userData, savedLayout.name)
		const introFile = join(userData, savedIntro.name)
		const themesFile = join(userData, savedThemes.name)
		const agentFile = join(userData, savedAgent.name)
		/** The profiles and which is active; each profile's own files are in its directory (`profiles.ts`). */
		const profilesFile = join(userData, "profiles.json")
		const siteEnginesFile = join(userData, savedSiteEngines.name)
		/** Where each site opens when both engines share the window (`site-engines.ts`). */
		let siteEngines: SiteEngineChoices = hybrid
			? savedSiteEngines.read(yield* storage.load(siteEnginesFile, savedSiteEngines.readable))
			: new Map()

		const layoutText = yield* storage.load(layoutFile, savedLayout.readable)
		const drawnButtons = desktop.drawsWindowButtons
		const restoredLayout = savedLayout.read(layoutText, drawnButtons ? "Unified" : "Sidebar")
		const allowUnified = drawnButtons
		/**
		 * The window's layout and the settings kept with it (`layout-prefs.ts`). The address bar is where
		 * navigation and the address are: the sidebar's top, a bar over the page, or the unified top bar.
		 */
		let prefs: LayoutPrefs = {
			...restoredLayout,
			addressBar: normalizeAddressBar(restoredLayout.addressBar, allowUnified),
		}
		updater.setBetaUpdates(prefs.betaUpdates)
		/** Whether a picture has been put in the Dock this launch, which stays until another replaces it. */
		let dockIconChanged = false
		const dockIcons = dockIconsIn(desktop.isPackaged, desktop.resourcesPath)
		/** What the user typed or pasted, as the address it opens or the search it makes. */
		const resolve = (input: string) => resolveInput(input, prefs.searchEngine)
		/**
		 * Opens Settings for an address of the browser's own pages (`bark://extensions`,
		 * `chrome://settings`), which no tab can load; whether it was one.
		 */
		const openedSettingsPage = (input: string) => {
			const page = settingsPageOf(resolve(input))
			if (page === null) return false
			openOverlay(Overlay.cases.Settings.make({ section: page.section }))
			return true
		}
		/**
		 * The hosts whose untrusted certificate the user chose to visit anyway, until Bark quits: their pages
		 * are not secure however they look (`Tab.certificateError`).
		 */
		const untrustedHosts = new Set<string>()
		const certificateErrorOf = (url: string) =>
			/^https:\/\//i.test(url) && URL.canParse(url) && untrustedHosts.has(new URL(url).host)
		// Window hosts only match keys. Bark decides what each window can do and handles the action.
		let shortcutsReady = false
		const selectTabAt = (index: number) => {
			const placed = profile.order.at(index)
			if (placed !== undefined) select(placed.id)
		}
		const selectProfileAt = (index: number) => {
			const next = profiles[index]
			if (next !== undefined) selectProfile(next)
		}
		const shortcutsFor = (role: WindowOptions["role"]) => {
			const keys = new Map<string, () => void>()
			const bind = (key: string, run: () => void) =>
				keys.set(key, () => {
					if (shortcutsReady) run()
				})
			const mac = desktop.platform === "darwin"
			for (const [shortcut, id] of shortcutActions(shortcuts)) {
				if (!actionSupported(id, { unsupported })) continue
				if (role === "mod" && id !== "CloseTab") continue
				if (role === "little" && !littleArcShortcuts.has(id)) continue
				const direction = role === "main" && mac ? switchDirection(shortcut, id) : undefined
				if (direction) {
					// AppKit delays the first held step. A tap already released skips the overlay.
					bind(shortcut, () => stepTabSwitcher(direction, true))
					bind("hold:" + shortcut, () => stepTabSwitcher(direction))
				} else bind(shortcut, () => runUserAction(id, "Ui", true))
			}
			if (role === "main" && mac) {
				bind("switch:finish", () => finishTabSwitcher())
				bind("switch:cancel", () => cancelTabSwitcher())
				bind("switch:close", () => closeSwitchTarget())
			}
			if (role === "main") {
				for (let n = 1; n <= 9; n++) {
					bind("⌘" + n, () => selectTabAt(n === 9 ? -1 : n - 1))
					bind("⌃" + n, () => selectProfileAt(n - 1))
				}
				if (!keys.has("⌃⌥⌘N"))
					bind("⌃⌥⌘N", () => {
						const url = active()?.url()
						if (!profile.private && url && /^https?:/.test(url)) openLittleArc(url)
					})
			}
			return keys
		}
		const window = windowHost.createWindow({
			role: "main",
			shortcuts: shortcutsFor("main"),
			size: { width: 1440, height: 900 },
			minimumSize: { width: 720, height: 480 },
			buttons: { x: 18, y: 18 },
			translucent: prefs.windowOpacity < 1,
			drawsButtons: true,
		})
		const ui = uiHost.createUiView("main")
		window.addView(ui)
		/**
		 * The command palette and the site controls float over the page, which the UI's view cannot: it
		 * sits under the tab, and raised above it its background would cover the page. So they share a
		 * transparent view of their own, loaded once and laid over everything only while one is open.
		 *
		 * It never leaves the window: closed, it waits at the bottom of the window's views, under the UI's,
		 * and is raised when one opens (by the view reconciler). A view taken off the window is hidden, and
		 * Chromium drops its surface and tiles; laying it back over the page rebuilt them while the
		 * palette's entrance missed its first frames. Kept, it is still drawn when it is raised.
		 */
		const overlayView = uiHost.createUiView("overlay")
		window.addView(overlayView, 0)

		/** Every profile's tabs. */
		const tabs = new Map<TabId, OpenTab>()
		/** The tab each page is, by its id. */
		const tabOfContents = new Map<PageId, TabId>()
		let lastTabId = 0
		/** The icons that are `data:` URLs, which the UI loads from the shell instead (`favicons.ts`). */
		const icons = makeIcons<Session>()
		uiHost.serveUi(ICON_SCHEME, (request) => {
			const source = icons.source(request.url)
			if (source === undefined) return Effect.succeed(new Response(null, { status: 404 }))
			const { src, owner } = source
			// A web icon is fetched in its tab's session, with its cookies, so a site behind a sign-in gives it.
			const fetched =
				owner === undefined ? Effect.promise(() => fetch(src)) : owner.fetch(src).pipe(Effect.orDie)
			return fetched.pipe(
				Effect.map((response) =>
					response.ok
						? new Response(response.body, {
								headers: {
									"content-type": response.headers.get("content-type") ?? "",
									"cache-control": "private, max-age=86400",
								},
							})
						: new Response(null, { status: 404 }),
				),
				Effect.catchDefect(() => Effect.succeed(new Response(null, { status: 502 }))),
			)
		})
		/** The URL the UI shows an icon with; a web one is fetched in `session`, the profile's it belongs to. */
		const iconUrl = (src: string | null, session: Session) =>
			src === null ? null : icons.url(src, { key: session.profile, value: session })
		/** Each extension's button picture as a `data:` URL, by its id and version, or null for none. */
		const extensionPictures = new Map<string, string | null>()
		/** The URL the UI shows an extension's button with, from the PNG its manifest names. */
		const extensionIcon = (extensions: Session["extensions"], id: string, version: string) => {
			const key = `${id}@${version}`
			let picture = extensionPictures.get(key)
			if (picture === undefined) {
				const png = extensions.icon(id, 32)
				picture =
					png === undefined ? null : `data:image/png;base64,${Buffer.from(png).toString("base64")}`
				extensionPictures.set(key, picture)
			}
			return picture === null ? undefined : icons.url(picture)
		}
		/** What each tab last looked like, which it shows while it wakes (`snapshots.ts`). */
		const snapshots = makeSnapshots()
		uiHost.serveUi(SNAPSHOT_SCHEME, (request) => {
			const file = snapshots.file(request.url)
			return file === undefined
				? Effect.succeed(new Response(null, { status: 404 }))
				: storage.readBytes(join(file.dir, SNAPSHOT_DIR, file.name)).pipe(
						Effect.map((bytes) =>
							bytes === undefined
								? new Response(null, { status: 404 })
								: new Response(new Uint8Array(bytes), {
										headers: {
											"content-type": "image/jpeg",
											"cache-control": "no-store",
										},
									}),
						),
					)
		})
		/** By icon, its main colour (`favicon-tint.ts`), or `undefined` while it is still being worked out. */
		const tints = new Map<string, ThemeColor | null | undefined>()
		/**
		 * Whether the traffic lights show: with the sidebar, and over a top bar, which leaves them room.
		 * With neither, Arc hides them, since they would sit over the page.
		 */
		const buttonsVisible = () => !drawnButtons && (prefs.sidebarVisible || prefs.addressBar !== "Sidebar")
		/**
		 * A profile's first launch opens on the intro, over everything from the window's first frame, and
		 * the intro goes on into the onboarding. It is marked seen as it starts, so one that goes wrong is
		 * not what every launch after it opens on.
		 */
		const introduces = !savedIntro.read(yield* storage.load(introFile, savedIntro.readable))
		if (introduces) write(introFile, savedIntro.write({ played: true }))
		let overlay: Overlay | null = introduces ? Overlay.cases.Intro.make({ onboarding: true }) : null
		/** Set from an overlay's close until its view is off the page: the UI is animating it away. */
		let overlayExiting = false
		/** Takes a closed overlay's view off the page when the UI has not said its exit is over in time. */
		const overlayDeadline = yield* makeTimer
		/**
		 * Whether the overlay's view covers the window, or only the find bar at the tab's top right
		 * (`findBounds`), so the page keeps the pointer. It stays fitted to the bar while the bar animates
		 * away, and covers the window again once that is over.
		 */
		let overlayFits: "Window" | "FindBar" | "Toast" = "Window"
		/** Whether the overlay's view took the keyboard as it opened: a peek, or the prompt, leaves it. */
		let overlayKeyboard = false
		/**
		 * The toast to show (`Toast`), from when a shortcut asks for it until it has shown long enough. It
		 * waits while an overlay animates away (Copy URL picked in the palette), and shows once that is over.
		 */
		let toast: Toast | null = null
		let lastToastId = 0
		/** Whether the last toast was the zoom readout, which sits in the tab's top right corner, not its foot. */
		let toastInCorner = false
		/** Hides the toast once it has shown long enough, then lowers its view once its exit is over. */
		const toastTimer = yield* makeTimer
		/**
		 * The find bar's search while it is open: the tab it searches, the text it last searched for (empty
		 * before the first), and Chromium's id for that request, whose `found-in-page` answers count.
		 */
		let finding: { tab: TabId; text: string; requestId: number } | null = null
		/** How many times ⌘F was pressed: `Overlay.Find.request`. */
		let findRequests = 0
		/** Shows a window still waiting for the intro's cover (`INTRO_START_DEADLINE_MS`). */
		const introDeadline = yield* makeTimer
		/** The active tab's left edge: the sidebar's width or the inset, and in between while animating. */
		let tabLeft = prefs.sidebarVisible ? prefs.sidebarWidth : CONTENT_INSET
		let cancelSidebar: (() => void) | undefined
		/** The tab whose page is in its own full screen (a video's full screen button), filling the window. */
		let fullScreenTab: TabId | null = null
		/** Whether the window went full screen for that page, rather than already being so. */
		let fullScreenForPage = false
		/** The tabs whose video went into Picture in Picture on its own as they were left. */
		const autoPictured = new Set<TabId>()
		/** Whether Bark was left (another app, minimized, hidden) and its window has not had the focus since. */
		let appLeft = false
		/** Every theme, and in `themeId` the active profile's: the one the window shows. */
		const themesText = yield* storage.load(themesFile, savedThemes.readable)
		let themes = savedThemes.read(themesText)
		const themesSave = yield* makeTimer
		const appearance = (): Scheme => desktop.appearance()
		const profilesText = yield* storage.load(profilesFile, readableProfiles)
		const savedProfiles = readProfiles(profilesText, themes.themeId)
		const profiles: Array<Profile> = []
		const popupListeners = new Set<
			(session: Session, popup: ExtensionPopup, scope: Scope.Scope) => void
		>()
		const activateExtension = (action: ExtensionAction) =>
			profile.session.extensions.activate(ui.page, action)
		/**
		 * The extension popup the browser shows over its window (`ExtensionPopup.shown`), until it closes
		 * itself, its button is clicked again, or the person presses a page or goes to another tab.
		 */
		let extensionPopup:
			| { readonly popup: ExtensionPopup; readonly view: View; readonly bounds: Rect }
			| undefined
		/** The profile on screen. Set once the profiles are made below, before anything reads it. */
		let profile!: Profile
		/** The last profile on screen that was not the Private one, which `publicProfile` falls back to. */
		let lastPublic: ProfileId = savedProfiles.active
		/** The import from Arc, its sheet and the onboarding's step (`imports.ts`). */
		const arcImport = yield* makeImportSheet<ArcImport>({
			tag: "ArcImport",
			scanning: ArcImport.cases.Scanning.make({}),
			// What the profile on screen has installed is not offered again, nor is any of them by an engine
			// that cannot install one.
			scan: Effect.suspend(() =>
				arc.readLibrary(new Set(profile.session.extensions.list().map(({ id }) => id))),
			).pipe(
				Effect.map((found) =>
					!engine.capabilities.extensions && Predicate.isTagged(found, "Ready")
						? ArcImport.cases.Ready.make({ library: { ...found.library, extensions: [] } })
						: found,
				),
			),
			overlay: () => overlay,
			overlayExiting: () => overlayExiting,
			publish: () => publish(),
		})
		/** The import from Chrome and its kind, as `arcImport` is Arc's. */
		const chromiumImport = yield* makeImportSheet<ChromiumImport>({
			tag: "ChromiumImport",
			scanning: ChromiumImport.cases.Scanning.make({}),
			scan: chromium.scan,
			overlay: () => overlay,
			overlayExiting: () => overlayExiting,
			publish: () => publish(),
		})
		/**
		 * Set once the window starts to close. Its views go with it, and each tab's `destroyed` follows the
		 * window's own: closing those tabs one by one would touch the destroyed window, and saving after
		 * each would forget the Favorites and Pinned tabs that are to be restored next time.
		 */
		let windowClosing = false
		const tearingDown = () => windowClosing || window.isDestroyed()
		const agentControl = yield* agentControlOf(process.env)
		let agent: AgentState = {
			// `BARK_CONTROL` decides for this launch alone, and saves nothing.
			enabled:
				!unsupported.includes("AgentControl") &&
				(Option.isSome(agentControl)
					? agentControl.value
					: savedAgent.read(yield* storage.load(agentFile, savedAgent.readable))),
			clients: 0,
			driving: [],
		}
		/** Who wants to hear about every change: the control server, for `watch` and agent control. */
		const listeners = new Set<() => void>()
		const stopListeners = new Set<() => void>()
		/**
		 * Asked before a download a driven tab starts; the control server sets it so the user decides.
		 * Without it, every download goes ahead.
		 */
		let admitDownload: ((contents: Page) => Effect.Effect<boolean>) | null = null
		/** The tab groups, each with its tabs in the sidebar's order. A tab is in one group at most. */
		let groups: Array<TabGroup> = []
		/** The page in Peek while the overlay is `Peek`. */
		let peek: PeekPage | null = null
		/** The side panel each profile has open: the profile on screen's docks beside its tabs. */
		const sidePanels = new Map<Profile, OpenSidePanel>()
		/** The browser's own menu that is open, drawn by the UI, and what each of its rows runs. */
		let menu: OpenMenu | null = null
		let menuRuns: ReadonlyMap<number, () => void> = new Map()
		/** The menu, drawn over an overlay that had left the keyboard where it was, took it for itself. */
		let menuKeyboard = false
		let lastMenuId = 0
		/** The open Little Arc windows. */
		const littleArcs = new Map<LittleArcId, LittleArcWindow>()
		let lastLittleArcId = 0
		const modWindows = new Map<
			Page,
			{ window: HostWindow; owner: Profile; id: string; command: string }
		>()
		/** Asked of the system at launch, after Make Default Browser and whenever the window comes back. */
		let defaultBrowser = yield* desktop.isDefaultBrowser
		/** The Pinned folder whose name the sidebar is editing. */
		let renamingFolder: FolderId | null = null
		/** The Favorite or Pinned tab whose name the sidebar is editing. */
		let renamingTab: TabId | null = null

		const tabIdOf = (contents: Page) => tabOfContents.get(contents.id)

		const tabOf = ({ id, zone }: Placed, open: OpenTab, folder: FolderId | null): Tab => {
			const contents = live(open)
			return {
				id,
				url: urlOf(open),
				title: titleOf(open),
				zone,
				folder,
				favicon: iconUrl(open.favicon, open.profile.session),
				tint: zone === "Favorite" ? tintOf(open) : null,
				color: open.color,
				loading: contents?.isLoading() ?? false,
				canGoBack: contents?.canGoBack() ?? (open.history !== null && open.history.index > 0),
				canGoForward:
					contents?.canGoForward() ??
					(open.history !== null && open.history.index < open.history.entries.length - 1),
				audible: contents?.isAudible() ?? false,
				muted: contents?.isMuted() ?? false,
				problem: open.problem,
				waking: open.waking !== null,
				asleep: contents === undefined,
				snapshot:
					open.waking?.snapshot ??
					(Overlay.guards.TabSwitcher(overlay) && overlay.tabs.includes(id) && !open.profile.private
						? snapshots.url(open.profile.dir, urlOf(open))
						: null),
				certificateError: certificateErrorOf(urlOf(open)),
				name: nameOf(open, zone),
			}
		}

		/**
		 * The main colour of a tab's icon, which its Favorite tile's ring is drawn in: known, or `null` until
		 * it is, when the state is published again with it.
		 */
		const tintOf = (open: OpenTab): ThemeColor | null => {
			const src = open.favicon
			if (src === null) return null
			if (tints.has(src)) return tints.get(src) ?? null
			tints.set(src, undefined)
			void runFork(
				tintOfIcon(open.profile.session, src, desktop.pixels).pipe(
					Effect.tap((tint) =>
						Effect.sync(() => {
							tints.set(src, tint)
							if (tint !== null) publish()
						}),
					),
				),
			)
			return null
		}

		/** The sidebar's media players: the tabs off screen that are playing, or were until paused. */
		const nowPlaying = (): ReadonlyArray<NowPlaying> => {
			const playing = playingTabs(
				[...tabs.values()].flatMap((open) => {
					const contents = live(open)
					return contents === undefined
						? []
						: [
								{
									id: open.id,
									title: titleOf(open),
									url: urlOf(open),
									favicon: iconUrl(open.favicon, open.profile.session),
									audible: contents.isAudible(),
									muted: contents.isMuted(),
									heardAt: open.heardAt,
									media: open.media,
									mediaAt: open.mediaAt,
								},
							]
				}),
				shownIdsOf(profile),
			)
			// Only an artwork on the web: a `blob:` URL loads nowhere else, and a `data:` one would stay in the
			// icons' cache for good, however many a page sets.
			const artwork = (src: string) => (/^https?:\/\//i.test(src) && src.length <= 4096 ? src : null)
			return playing.map((tab) => nowPlayingOf(tab, artwork))
		}

		const siteOf = (contents: Page): Site => {
			const url = contents.url()
			const origin = originOf(url)
			return {
				origin,
				permissions: permissionsFor(profile.decisions, origin),
				muted: contents.isMuted(),
				zoom: Math.round(contents.zoom() * 100),
				boostHost: boostHostOf(url),
				boost: boostFor(ownerOf(contents).boosts, url) ?? null,
			}
		}

		/** The permission requests waiting for an answer, every profile's, and what pages were allowed once. */
		const prompts = makePrompts()
		const signIns = makeSignIns()

		/** What the page in the tab was allowed once, for `verdictFor` and `undecided`. */
		const grantedOnceIn =
			(tab: TabId | undefined, origin: string | null) =>
			(permission: SitePermission): boolean =>
				tab !== undefined && origin !== null && prompts.grantedOnce(tab, origin, permission)

		/** The shown tab's first request to sign in, for its prompt; `null` when it waits for none. */
		const signInShown = (): SignInPrompt | null => {
			const shown = shownTab()
			const request = shown === undefined ? undefined : signIns.first(shown.id)
			if (request === undefined) return null
			const { id, host, realm, proxy } = request
			return { id, host, realm, proxy }
		}

		/** What the shown tab's first request still asks, for the prompt; `null` when it waits for nothing. */
		const promptShown = (): PermissionPrompt | null => {
			const shown = shownTab()
			const request = shown === undefined ? undefined : prompts.first(shown.id)
			if (request === undefined) return null
			const { id, origin, embedder, tab, link } = request
			const permissions = undecided(
				profile.decisions,
				origin,
				request.permissions,
				grantedOnceIn(tab, origin),
			)
			return { id, origin, embedder, permissions, link }
		}

		const activeSite = (): Site | null => {
			const contents = active()
			return contents === undefined ? null : siteOf(contents)
		}

		const tabsOf = (owner: Profile) => {
			const { folderOf } = describePinned(owner.pinnedTree, owner.id)
			return owner.order.flatMap((placed) => {
				const open = tabs.get(placed.id)
				return open === undefined ? [] : [tabOf(placed, open, folderOf.get(placed.id) ?? null)]
			})
		}

		/**
		 * Separate trial windows have independent profiles: only their default profiles correspond. One window
		 * with both engines switches a tab of any profile but the private one, whose choices are not kept.
		 */
		const canHandoff = () =>
			!profile.private && (hybrid !== undefined || profile.id === DEFAULT_PROFILE_ID)
		const trialPage = () => (trial && canHandoff() ? webAddress(active()?.url() ?? "") : undefined)
		/** The engine the origin's pages open in: by the site's rule in one window, by the toggle otherwise. */
		const siteEngine = (origin: string): EngineName =>
			hybrid
				? engineOf(siteEngines, origin, bothEngines)
				: chromiumSites.has(origin)
					? "Chromium"
					: "WebKit"
		/** The engine a tab on the address opens in, with both in the window: Chromium for all but web pages. */
		const engineForAddress = (input: string): EngineName => {
			const url = webAddress(input)
			return url ? engineOf(siteEngines, url.origin, bothEngines) : "Chromium"
		}
		const engineOfTab = (open: OpenTab): EngineName => (usesChromium(open) ? "Chromium" : "WebKit")
		const trialState = (): Pick<BrowserState, "engineTrial"> => {
			if (!trial) return {}
			const origin = trialPage()?.origin ?? null
			const shown = shownTab()
			return {
				engineTrial: {
					current: handoff?.current ?? (shown ? engineOfTab(shown) : "Chromium"),
					sameWindow: hybrid !== undefined,
					origin,
					siteEngine: origin === null ? null : siteEngine(origin),
				},
			}
		}
		const openInOtherEngine = (url: URL) => {
			closeIfShowing("Settings")
			if (handoff) {
				Match.value(handoff.current).pipe(
					Match.when("WebKit", () => showToast("OpeningChromium")),
					Match.when("Chromium", () => showToast("OpeningWebKit")),
					Match.exhaustive,
				)
				return handoff.open(url.href)
			}
			const open = shownTab()
			if (hybrid && open) switchPage(open, url.href)
		}
		const routeToChromium = (input: string) => {
			if (handoff?.current !== "WebKit" || !canHandoff()) return false
			const url = webAddress(input)
			if (!url || !chromiumSites.has(url.origin)) return false
			openInOtherEngine(url)
			return true
		}
		/** Moves the shown page's site to the other engine, and its tab with it. */
		const toggleSiteEngine = () => {
			const page = trialPage()
			if (!page || handoff?.current === "Chromium") return
			if (!hybrid) {
				if (!chromiumSites.delete(page.origin)) chromiumSites.add(page.origin)
				return publish()
			}
			siteEngines = toggledEngine(siteEngines, page.origin)
			write(siteEnginesFile, savedSiteEngines.write(siteEngines))
			const open = shownTab()
			if (open && engineOfTab(open) !== siteEngine(page.origin)) switchPage(open, page.href)
			else publish()
		}

		let syncStatus: SyncStatus | undefined
		const state = (): BrowserState => ({
			...trialState(),
			sync: profile.private ? undefined : syncStatus,
			profiles: profiles.map((each, index) => ({
				id: each.id,
				name: each.name,
				themeId: each.themeId,
				icon: each.icon,
				...(each.pinnedCollapsed !== undefined && { pinnedCollapsed: each.pinnedCollapsed }),
				// Only the profiles next to the active one can be swiped into view; the rest skip the work. The
				// active one's tabs are `tabs`.
				tabs:
					each !== profile && Math.abs(index - profiles.indexOf(profile)) <= 1
						? tabsOf(each)
						: each !== profile && Overlay.guards.TabSwitcher(overlay)
							? tabsOf(each).filter(
									(tab) =>
										Overlay.guards.TabSwitcher(overlay) && overlay.tabs.includes(tab.id),
								)
							: [],
				activeTabId: each.activeTabId,
				private: each.private,
			})),
			activeProfileId: profile.id,
			mods: withProviderState(
				profile.mods.views(),
				profile.session.extensions,
				profile.extensionInstall,
			),
			tabs: tabsOf(profile),
			activeTabId: profile.activeTabId,
			sidebarVisible: prefs.sidebarVisible,
			sidebarWidth: prefs.sidebarWidth,
			addressBar: prefs.addressBar,
			overlay,
			site: activeSite(),
			prompt: promptShown(),
			signIn: signInShown(),
			extensions: profile.session.extensions.list().map(({ id, name, version }) => {
				const badge = profile.session.extensions.badge?.(id)
				const icon = extensionIcon(profile.session.extensions, id, version)
				return {
					id,
					name,
					version,
					pinned: profile.pinned.has(id),
					...(badge !== undefined && { badge }),
					...(icon !== undefined && { icon }),
				}
			}),
			extensionInstall: profile.extensionInstall,
			downloads: downloads.list(),
			// Left out by a host that can do everything, so its state is as it always was.
			...(unsupported.length > 0 && { unsupported }),
			themes: allThemes(themes),
			themeId: activeTheme(themes).id,
			appearance: appearance(),
			arcImport: shownArcImport(arcImport.progress()),
			chromiumImport: chromiumImport.progress(),
			siteSearches,
			groups: groupsShown(),
			liveFolders: profiles.flatMap((each) =>
				each.liveFolders.map((folder) => ({ ...folder, profile: each.id })),
			),
			archive: archiveShown(),
			closedTabs: profile.closed.length,
			folders: profiles.flatMap((each) => describePinned(each.pinnedTree, each.id).folders),
			renamingFolder,
			// A tab closed while it was being named is not edited any more.
			renamingTab: renamingTab !== null && tabs.has(renamingTab) ? renamingTab : null,
			splits: profiles.flatMap((each) => each.splits),
			agent,
			nowPlaying: nowPlaying(),
			peek: peekShown(),
			sidePanel: sidePanelShown(),
			menu,
			littleArcs: [...littleArcs.values()].map(littleArcOf),
			defaultBrowser,
			defaultBrowserRoute: desktop.defaultBrowserRoute,
			update: updater.state(),
			betaUpdates: prefs.betaUpdates,
			usageSharing: telemetry.enabled(),
			usageAsked: telemetry.asked(),
			windowOpacity: prefs.windowOpacity,
			windowTranslucency: window.translucency(),
			confirmQuit: prefs.confirmQuit,
			memorySaver: prefs.memorySaver,
			searchEngine: prefs.searchEngine,
			...(shortcuts && { shortcuts }),
			appIcon: prefs.appIcon,
			toast: overlayFits === "Toast" ? toast : null,
			platform: desktop.platform,
			revealLabel: desktop.revealLabel,
			windowButtons: windowButtonsOf({
				drawn: drawnButtons,
				shown: prefs.windowButtonsShown,
				fullScreen: window.isFullScreen(),
			}),
		})

		/**
		 * The active profile's Archive, with its icons served by the shell as the tabs' are. Its tabs go only
		 * to the two overlays that show them, the Archive and the palette, and not on every other change.
		 */
		const archiveShown = () => {
			const { after, tabs: archived } = archiveStore.of(profile.id)
			const showing = overlay !== null && showsArchive(overlay)
			return {
				after,
				tabs: showing
					? archived.map((tab) => ({ ...tab, favicon: iconUrl(tab.favicon, profile.session) }))
					: [],
			}
		}

		/** The page in Peek and its card, as the overlay's view draws the card's frame around it. */
		const peekShown = (): Peek | null => {
			if (!Overlay.guards.Peek(overlay) || peek === null) return null
			const contents = peek.view.page
			if (contents.isDestroyed()) return null
			const { width, height } = window.contentSize()
			return {
				url: contents.url(),
				title: contents.title(),
				loading: contents.isLoading(),
				frame: peekBounds(views.geometry(width, height).page).card,
			}
		}

		/** The side panel the profile on screen has open, as the UI draws its card and header. */
		const sidePanelShown = (): SidePanel | null => {
			const panel = sidePanels.get(profile)
			if (panel === undefined) return null
			const { width, height } = window.contentSize()
			return {
				extension: panel.extension,
				name: panel.name,
				icon: panel.icon,
				frame: views.geometry(width, height).panel.card,
			}
		}

		const littleArcOf = (little: LittleArcWindow): LittleArc => {
			const contents = little.view.page
			const alive = !contents.isDestroyed()
			return {
				id: little.id,
				profile: little.owner.id,
				url: alive ? contents.url() : "",
				title: alive ? contents.title() : "",
				favicon: iconUrl(little.favicon, little.owner.session),
				loading: alive && contents.isLoading(),
				canGoBack: alive && contents.canGoBack(),
				canGoForward: alive && contents.canGoForward(),
				toast: little.toast,
			}
		}

		/** The import from Arc as the sheet shows it, with Arc's library's icons served by the shell. */
		const shownArcImport = (progress: ArcImport | null) =>
			Predicate.isTagged(progress, "Ready")
				? ArcImport.cases.Ready.make({ library: shownLibrary(progress.library) })
				: progress

		/** Arc's library with its icons served by the shell, as the tabs' are. */
		const shownLibrary = (library: ArcLibrary): ArcLibrary => {
			const item = (each: ArcItem): ArcItem => ({
				...each,
				favicon: iconUrl(each.favicon, profile.session),
			})
			return {
				...library,
				favorites: library.favorites.map(item),
				spaces: library.spaces.map((space) => ({ ...space, pinned: space.pinned.map(item) })),
				extensions: library.extensions.map((each) => ({
					...each,
					icon: iconUrl(each.icon, profile.session),
				})),
			}
		}

		/** Each profile's tabs and closed tabs, written as they change and read back at launch. */
		const tabPersistence = yield* makeTabPersistence({
			profiles,
			tabs,
			tearingDown,
			groupOf: (tab) => groupOf(tab),
			groups: () => groups,
			setGroups: (next) => {
				groups = next
			},
			addTab: (owner, zone, page, index) => addTab(owner, zone, page, index),
			snapshots,
		})

		/** The Private profile is never in `profiles.json`; while it is on screen, the one before it is active. */
		const saveProfiles = () =>
			write(profilesFile, encodeSavedProfiles(savedProfilesOf(profiles, profile.id, lastPublic)))

		const saveLayout = () => write(layoutFile, savedLayout.write(prefs))

		/**
		 * Applies `patch` to the layout and, when it changed anything, sends the UI the state and saves it;
		 * whether it did, so the caller applies the change to the window too.
		 */
		const changeLayout = (patch: Partial<LayoutPrefs>) => {
			const next = changedLayout(prefs, patch)
			if (next === undefined) return false
			prefs = next
			publish()
			saveLayout()
			return true
		}

		/** Puts the chosen icon in the Dock, on macOS, unless the app's own already shows there (`dockIconFile`). */
		const showAppIcon = () => {
			if (unsupported.includes("AppIcon")) return
			const file = dockIconFile({
				icon: prefs.appIcon,
				scheme: appearance(),
				changed: dockIconChanged,
				packaged: desktop.isPackaged,
			})
			if (file !== null && desktop.setDockIcon(join(dockIcons, file))) dockIconChanged = true
		}

		const { afterAskingAboutDownloads, guardDownloads, requestQuit } = yield* makeQuit({
			window,
			arriving: () => downloads.arriving(),
			tearingDown,
			confirmQuit: () => prefs.confirmQuit,
			stopConfirmingQuit: () => void changeLayout({ confirmQuit: false }),
			hasPrivateProfile: () => profiles.some((each) => each.private),
		})

		const publishing = yield* makeTimer
		let publishedAt = 0
		/** The history the palette's view has, by identity: each change makes a new one. */
		let sentHistory: ReadonlyArray<HistoryEntry> | null = null

		const updates = makeUiUpdates()
		const sendState = () => {
			if (tearingDown()) return
			publishedAt = performance.now()
			sendPageMenus()
			const snapshot = state()
			// The icons that state shows are kept; past the limits, the others may go (`favicons.ts`).
			icons.settle()

			// The palette searches the history, which goes to its view alone, before the state that opens it, and
			// again only once it changed.
			if (Overlay.guards.Palette(overlay) && sentHistory !== profile.history) {
				sentHistory = profile.history
				overlayView.page.send(Channel.history, encodeHistory(profile.history))
			}
			const recipients = new Map<Profile, Page[]>([[profile, [ui.page, overlayView.page]]])
			const add = (owner: Profile, page: Page) => {
				const pages = recipients.get(owner)
				if (pages) pages.push(page)
				else recipients.set(owner, [page])
			}
			for (const { toolbar, owner } of littleArcs.values()) add(owner, toolbar.page)
			for (const [page, panel] of modWindows) {
				if (!modCommand(panel.owner.mods.find(panel.id), panel.command)) {
					if (!panel.window.isDestroyed()) panel.window.close()
				} else if (!page.isDestroyed()) add(panel.owner, page)
			}
			// Auxiliary windows stay with their original profile when the main window switches.
			for (const [owner, pages] of recipients)
				updates.send(
					pages,
					owner === profile
						? snapshot
						: {
								...snapshot,
								activeProfileId: owner.id,
								themeId: owner.themeId,
								extensionInstall: owner.extensionInstall,
								mods: withProviderState(
									owner.mods.views(),
									owner.session.extensions,
									owner.extensionInstall,
								),
							},
				)
			for (const listener of listeners) listener()
		}
		const publishState = Effect.sync(sendState)

		/** Sends the state to the UI once whatever else is changing now has changed too. */
		const publish = () =>
			publishing.startIfIdle(
				Math.max(0, PUBLISH_INTERVAL_MS - (performance.now() - publishedAt)),
				publishState,
			)

		/** The groups as the sidebar shows them: with the tabs still open, in its order, none empty. */
		const groupsShown = (): Array<TabGroup> =>
			groups.flatMap((group) => {
				const [first] = group.tabs
				const owner = first === undefined ? undefined : tabs.get(first)?.profile
				const ordered =
					owner === undefined
						? []
						: owner.order.flatMap(({ id }) =>
								group.tabs.includes(id) && tabs.has(id) ? [id] : [],
							)
				return ordered.length === 0 ? [] : [{ ...group, tabs: ordered }]
			})

		const groupOf = (tab: TabId) => groups.find((group) => group.tabs.includes(tab))

		/**
		 * Where ⌘D (or toggling a Favorite) last took each tab out of a zone: its place among that zone's tabs and,
		 * in Pinned, its folder and its place there, so toggling it back puts it where it was.
		 */
		const leftPlaces = new Map<
			TabId,
			{
				readonly zone: TabZone
				readonly index: number
				readonly folder: FolderId | null
				readonly inFolder: number
			}
		>()

		const placeOf = (id: TabId) => tabs.get(id)?.profile.order.find((placed) => placed.id === id)
		/**
		 * Moves the tab to `zone` before the tab at `index` there; a tab in a split takes the split with it.
		 * Within Pinned it lands beside the tab before it, in that tab's folder. A Favorite is never in a
		 * split, so a tab made one leaves its split instead.
		 */
		const move = (id: TabId, zone: TabZone, index: number) => {
			const open = tabs.get(id)
			const owner = open?.profile
			if (open === undefined || owner === undefined) return
			// A Favorite or Pinned tab put in Today starts its time there now, not when it was last seen, and
			// goes back to its page's title.
			if (zone === "Today" && placeOf(id)?.zone !== "Today") {
				open.lastShown = clock.currentTimeMillisUnsafe()
				open.name = null
				if (renamingTab === id) renamingTab = null
			}

			owner.dispatch({ _tag: "Move", id, zone, index })
			if (owner === profile) showTabs()
			publish()
		}

		/** The profile a Pinned folder is in. */
		const folderOwner = (id: FolderId) =>
			profiles.find((each) => findFolder(each.pinnedTree, id) !== undefined)

		/** Changes the profile's Pinned tree, and the order with it. */
		const changePinned = (
			owner: Profile,
			change: (tree: PinnedTree) => PinnedTree,
			pin?: ReadonlyArray<TabId>,
		) => {
			owner.dispatch({ _tag: "SetPinned", tree: change(owner.pinnedTree), pin })
			publish()
		}

		/**
		 * Pins the tab into `folder` (the top for `null`) before the child at `index` there, counted without
		 * the tab itself; a tab already Pinned moves there. A folder of another profile leaves it be.
		 */
		const movePinnedTab = (id: TabId, folder: FolderId | null, index: number) => {
			const owner = tabs.get(id)?.profile
			if (owner === undefined) return
			if (folder !== null && findFolder(owner.pinnedTree, folder) === undefined) return
			// A split goes as one, its tabs one after another.
			const together = splitWith(id)?.tabs ?? [id]
			changePinned(
				owner,
				(tree) =>
					together.reduce(
						(next, each, at) => insertNode(next, folder, index + at, tabNode(each)),
						together.reduce((next, each) => removeNode(next, each).tree, tree),
					),
				together,
			)
		}

		const moveFolder = (id: FolderId, parent: FolderId | null, index: number) => {
			const owner = folderOwner(id)
			if (owner === undefined) return
			changePinned(owner, (tree) => moveNode(tree, id, parent, index))
		}

		/** Starts editing the folder's name in the sidebar, which takes the keyboard for it. */
		const renameFolderLater = (id: FolderId | null) => {
			renamingFolder = id
			if (id !== null) ui.page.focus()
			publish()
		}

		/** Starts editing the Favorite or Pinned tab's name in the sidebar, which takes the keyboard for it. */
		const renameTabLater = (id: TabId) => {
			if (placeOf(id)?.zone === "Today") return
			renamingTab = id
			ui.page.focus()
			publish()
		}

		/** Names the Favorite or Pinned tab; a name of only spaces, or its page's own title, is none. */
		const renameTab = (id: TabId, name: string) => {
			if (renamingTab === id) renamingTab = null
			const open = tabs.get(id)
			if (open === undefined || placeOf(id)?.zone === "Today") return publish()
			const trimmed = name.trim().slice(0, TAB_NAME_MAX)
			open.name = trimmed === "" || trimmed === titleOf(open) ? null : trimmed
			tabPersistence.changed(open.profile)
			publish()
		}

		/**
		 * Shows `id` in Split View beside the active tab, at the page's `side`: joining the active tab's split,
		 * or making one with it, and focused. It leaves any other split it was in, and comes next to the
		 * split's other tabs in the sidebar, in their zone; already in the split, it moves to that side.
		 * Favorites, another profile's tabs and a fifth tab are refused.
		 */
		const splitWithTab = (id: TabId, side: SplitSide) => {
			endTabDrag()
			if (profile.dispatch({ _tag: "Split", id, side, splitId: SplitId.make(randomUUID()) })) select(id)
		}

		/** Opens the typed address or search in a new tab at the right of the active tab's split. */
		const splitWithNewTab = (input: string) => {
			if (openedSettingsPage(input)) return
			const anchor = profile.activeTabId
			const zone = anchor === null ? undefined : placeOf(anchor)?.zone
			const full = anchor !== null && (splitWith(anchor)?.tabs.length ?? 1) >= MAX_SPLIT_TABS
			// With nothing to split, or no room, it is a new tab like any other.
			if (zone === undefined || zone === "Favorite" || full) {
				openTab(profile, resolve(input), true, "Today")
				return
			}
			splitWithTab(addTab(profile, zone, { url: resolve(input) }).id, "Right")
		}

		/** Ends the split: its tabs are rows of their own again, and the focused one stays on screen. */
		const separateSplit = (owner: Profile, id: SplitId) => {
			owner.dispatch({ _tag: "Separate", id })
			if (owner === profile) showTabs()
			publish()
		}

		const resizeSplit = (id: SplitId, sizes: ReadonlyArray<number>) => {
			for (const owner of profiles) owner.dispatch({ _tag: "Resize", id, sizes })
			layout()
			publish()
		}

		/**
		 * A tab dragged in the sidebar can be dropped on the page's edges to show it in Split View there, when
		 * there is a page to split it with: the overlay's view lays drop targets over the page until the drag
		 * ends. Favorites stay out of splits, and a page in its own full screen is left alone.
		 */
		const beginTabDrag = (id: TabId) => {
			const shown = shownIdsOf(profile)
			const anchor = shown[0]
			if (overlay !== null || fullScreenTab !== null || anchor === undefined) return
			if (tabs.get(id)?.profile !== profile || (shown.length === 1 && anchor === id)) return
			if (placeOf(id)?.zone === "Favorite" || placeOf(anchor)?.zone === "Favorite") return
			openOverlay(Overlay.cases.SplitDrop.make({ tab: id }), false)
		}

		/** The drag is over: the drop targets go at once, with no exit to play. */
		const endTabDrag = () => {
			if (!Overlay.guards.SplitDrop(overlay)) return
			overlayDeadline.cancel()
			overlay = null
			overlayExiting = false

			layout()
			publish()
		}

		/**
		 * Makes an empty folder in `parent` (the top for `null`) before the child at `index`, holding
		 * `tabs` (Pinned there, in order), and edits its name.
		 */
		const createFolder = (
			owner: Profile,
			parent: FolderId | null,
			index: number,
			add: ReadonlyArray<TabId>,
		): FolderId => {
			const id = FolderId.make(randomUUID())
			const mine = add.filter((tab) => tabs.get(tab)?.profile === owner)
			changePinned(
				owner,
				(tree) => {
					const rest = mine.reduce((each, tab) => removeNode(each, tab).tree, tree)
					return insertNode(rest, parent, index, folderNode(id, NEW_FOLDER_NAME, mine.map(tabNode)))
				},
				mine,
			)
			renameFolderLater(id)
			return id
		}

		/** Folds the Pinned tab `at` and `add` into a new folder where `at` is, as a drop of one on the other does. */
		const createFolderAt = (at: TabId, add: TabId) => {
			const owner = tabs.get(at)?.profile
			if (owner === undefined || at === add || tabs.get(add)?.profile !== owner) return
			if (placeOf(at)?.zone !== "Pinned") return
			const tree = removeNode(owner.pinnedTree, add).tree
			const parent = parentOf(tree, at) ?? null
			const siblings = parent === null ? tree : (findFolder(tree, parent)?.children ?? [])
			createFolder(
				owner,
				parent,
				siblings.findIndex((node) => node.id === at),
				[at, add],
			)
		}

		/** A new empty folder at the top of the profile on screen's Pinned tabs. */
		const newFolder = () => createFolder(profile, null, 0, [])

		const renameFolder = (id: FolderId, name: string) => {
			if (renamingFolder === id) renamingFolder = null
			const owner = folderOwner(id)
			const trimmed = name.trim().slice(0, FOLDER_NAME_MAX)
			if (owner === undefined || trimmed === "") return publish()
			changePinned(owner, (tree) => mapFolder(tree, id, (folder) => ({ ...folder, name: trimmed })))
		}

		const toggleFolderCollapsed = (id: FolderId) => {
			const owner = folderOwner(id)
			if (owner === undefined) return
			changePinned(owner, (tree) =>
				mapFolder(tree, id, (folder) => ({ ...folder, collapsed: !folder.collapsed })),
			)
		}

		/** Takes the folder away; what it held stays Pinned where it was, or is closed with it. */
		const removeFolder = (id: FolderId, closeTabs: boolean) => {
			const owner = folderOwner(id)
			const folder = owner === undefined ? undefined : findFolder(owner.pinnedTree, id)
			if (owner === undefined || folder === undefined) return
			// Closed first, so they never show outside the folder on the way.
			if (closeTabs) for (const tab of pinnedTabsOf(folder.children)) close(tab, true)
			changePinned(owner, (tree) => (closeTabs ? removeNode(tree, id).tree : dissolveFolder(tree, id)))
			// The folder being named may have been this one or inside it.
			if (renamingFolder !== null && folderOwner(renamingFolder) === undefined) renamingFolder = null
		}

		/** A folder's name with the folders it is in, for menus: `Work › Docs`. */
		const folderPath = (tree: PinnedTree, id: FolderId): string => {
			const folder = findFolder(tree, id)
			const parent = parentOf(tree, id) ?? null
			const name = folder?.name ?? ""
			return parent === null ? name : `${folderPath(tree, parent)} › ${name}`
		}

		const folderMenu = (id: FolderId, x: number, y: number) => {
			const owner = folderOwner(id)
			const folder = owner === undefined ? undefined : findFolder(owner.pinnedTree, id)
			if (owner === undefined || folder === undefined) return
			const count = pinnedTabsOf(folder.children).length
			showMenu(
				"Folder",
				[
					MenuItem.Action({ label: "Rename Folder…", run: () => renameFolderLater(id) }),
					MenuItem.Action({
						label: folder.collapsed ? "Expand Folder" : "Collapse Folder",
						run: () => toggleFolderCollapsed(id),
					}),
					MenuItem.Action({
						label: "New Folder Inside",
						run: () => {
							if (folder.collapsed) toggleFolderCollapsed(id)
							createFolder(owner, id, 0, [])
						},
					}),
					MenuItem.Separator(),
					MenuItem.Action({
						label: "Remove Folder, Keep Tabs",
						run: () => removeFolder(id, false),
					}),
					MenuItem.Action({
						label:
							count === 1 ? "Delete Folder and Its Tab" : `Delete Folder and Its ${count} Tabs`,
						enabled: count > 0,
						run: () => removeFolder(id, true),
					}),
				],
				x,
				y,
			)
		}

		/**
		 * Puts tabs in the group, out of any other, and moves them together in Today: after the group's
		 * last tab, or to the top of Today for a new group. Tabs of another profile than the group's stay
		 * out.
		 */
		const addToGroup = (id: GroupId, add: ReadonlyArray<TabId>) => {
			const group = groups.find((each) => each.id === id)
			if (group === undefined) return
			const lead = group.tabs[0] ?? add[0]
			const owner = lead === undefined ? undefined : tabs.get(lead)?.profile
			if (owner === undefined) return
			const joining = add.filter((tab) => tabs.get(tab)?.profile === owner && !group.tabs.includes(tab))
			// A group's tabs are Today rows of their own: a tab joining one leaves its split.
			owner.dispatch({ _tag: "Group", joining, members: group.tabs })
			groups = groups.map((each) =>
				each.id === id
					? { ...each, tabs: [...each.tabs, ...joining] }
					: { ...each, tabs: each.tabs.filter((tab) => !joining.includes(tab)) },
			)
			if (owner === profile) showTabs()
			publish()
		}

		const createGroup = (name: string, color: GroupColor, add: ReadonlyArray<TabId>): GroupId => {
			const id = GroupId.make(randomUUID())
			groups = [...groups, { id, name, color, collapsed: false, tabs: [] }]
			addToGroup(id, add)
			publish()
			return id
		}

		const ungroup = (remove: ReadonlyArray<TabId>) => {
			for (const id of remove) {
				const owner = tabs.get(id)?.profile
				if (owner) tabPersistence.changed(owner)
			}
			groups = groups.map((each) => ({
				...each,
				tabs: each.tabs.filter((tab) => !remove.includes(tab)),
			}))
			publish()
		}

		const toggleGroupCollapsed = (id: GroupId) => {
			const first = groups.find((group) => group.id === id)?.tabs[0]
			const owner = first && tabs.get(first)?.profile
			if (owner) tabPersistence.changed(owner)
			groups = groups.map((each) => (each.id === id ? { ...each, collapsed: !each.collapsed } : each))
			publish()
		}

		/** Closes the group and its tabs; `reopenable` says whether ⇧⌘T brings them back. */
		const closeGroup = (id: GroupId, reopenable: boolean) => {
			const group = groups.find((each) => each.id === id)
			groups = groups.filter((each) => each.id !== id)
			for (const tab of group?.tabs ?? []) close(tab, reopenable)
			publish()
		}

		/** The tab on screen, which is the active profile's active tab: in a split, its focused pane. */
		const shownTab = () => (profile.activeTabId === null ? undefined : tabs.get(profile.activeTabId))

		/** The split the tab is in, if it is in one. */
		const splitWith = (id: TabId) => tabs.get(id)?.profile.splits.find((split) => split.tabs.includes(id))

		/** The tabs on screen, left to right. */
		const shownTabs = () =>
			shownIdsOf(profile).flatMap((id) => {
				const open = tabs.get(id)
				return open === undefined ? [] : [open]
			})

		const isShown = (id: TabId) => shownIdsOf(profile).includes(id)

		const views = makeViewReconciler(
			window,
			ui,
			overlayView,
			() => ({
				shown: shownTabs(),
				active: profile.activeTabId,
				split: profile.activeTabId === null ? undefined : splitWith(profile.activeTabId),
				fullScreen: fullScreenTab,
				driving: agent.driving.flatMap((id) => tabs.get(id) ?? []),
				sidePanel: sidePanels.get(profile)?.view,
				peek: peek?.view,
				popup: extensionPopup?.view,
				overlayShown:
					overlay !== null || overlayExiting || (overlayFits === "Toast" && !desktop.nativeToasts),
				overlayFits,
				splitDrop: Overlay.guards.SplitDrop(overlay),
				findTab: finding?.tab ?? null,
				cornerToast: toastInCorner,
				left: tabLeft,
				addressBar: prefs.addressBar,
			}),
			{
				hide: (tab) => hide(tab),
				show: (tab) => {
					const view = tab.view ?? wake(tab)
					view.page.freezing?.resume()
					tab.lastShown = clock.currentTimeMillisUnsafe()
					tabPersistence.changed(tab.profile)
					if (autoPictured.delete(tab.id)) void runFork(exitPictureInPicture(view.page))
				},
				publish,
				closing: tearingDown,
			},
		)
		const { layout, showTabs } = views

		/** The popup on screen loses the focus: it closes, unless an agent holds it (`ExtensionPopup.hold`). */
		const dismissExtensionPopup = () => extensionPopup?.popup.shown?.dismiss()

		/** Puts the popup over the window, hanging from its button within the window (`popupBounds`). */
		const showExtensionPopup = (popup: ExtensionPopup) => {
			const shown = popup.shown
			if (shown === undefined || tearingDown()) return
			const before = extensionPopup
			extensionPopup = undefined
			if (before !== undefined && before.popup !== popup) before.popup.close()
			const { view, anchor, alignment, size } = shown
			view.setBorderRadius(10)
			const bounds = popupBounds({ anchor, alignment, size, content: window.contentSize() })
			view.setBounds(bounds)
			extensionPopup = { popup, view, bounds }
			watch(view.page, (event) =>
				Effect.sync(() => {
					// It closed itself (`window.close()`), or its button closed it.
					if (Predicate.isTagged(event, "Destroyed") && extensionPopup?.view === view) {
						extensionPopup = undefined
						layout()
					}
				}),
			)
			layout()
			view.page.focus()
		}

		const stopAnimation = () => {
			cancelSidebar?.()
			cancelSidebar = undefined
		}

		/** A reversal starts at the last displayed position, even between display ticks. */
		const animateTabLeft = (target: number) => {
			stopAnimation()
			const from = tabLeft
			const move = (progress: number) => {
				if (tearingDown()) {
					stopAnimation()
					return tabLeft
				}
				tabLeft = progress === 1 ? target : from + (target - from) * sidebarEasing(progress)
				views.slide()
				if (progress === 1) stopAnimation()
				return tabLeft
			}
			if (desktop.prefersReducedMotion() || from === target) {
				move(1)
				return
			}
			if (desktop.animateSidebar) {
				cancelSidebar = desktop.animateSidebar(SIDEBAR_ANIMATION_MS, move)
				return
			}
			const start = performance.now()
			const timer = setInterval(() => {
				move(Math.min(1, (performance.now() - start) / SIDEBAR_ANIMATION_MS))
			}, 1000 / 120)
			cancelSidebar = () => clearInterval(timer)
		}

		/** Moves navigation and the address to `place`, clamping `Unified` off macOS. */
		const setAddressBar = (place: AddressBarPlace) => {
			if (!changeLayout({ addressBar: normalizeAddressBar(place, allowUnified) })) return
			window.setButtonsVisible(buttonsVisible())
			layout()
			// The top bar takes the page's colour: the pages on screen are looked at again at once.
			if (prefs.addressBar === "TopBar")
				void runFork(Effect.forEach(shownTabs(), sampleEdge, { discard: true }))
		}

		/** Cycles through the available address bar layouts for this platform. */
		const switchAddressBar = () => setAddressBar(nextAddressBar(prefs.addressBar, allowUnified))

		const toggleSidebar = () => {
			void changeLayout({ sidebarVisible: !prefs.sidebarVisible })
			window.setButtonsVisible(buttonsVisible())
			animateTabLeft(prefs.sidebarVisible ? prefs.sidebarWidth : CONTENT_INSET)
		}

		/**
		 * A drag of the sidebar's edge stops a show or hide in progress. The page stays where it is in the
		 * window's views: macOS sends the whole drag to the view it started in, the UI's, even over the page.
		 */
		const beginResize = () => stopAnimation()

		const resize = (width: number) => {
			if (!prefs.sidebarVisible) return
			// Saved once the drag ends (`endResize`).
			prefs = { ...prefs, sidebarWidth: clampSidebarWidth(width) }
			tabLeft = prefs.sidebarWidth
			layout()
			publish()
		}

		const endResize = () => saveLayout()

		// Track selection, not page activity. Background loads, audio and timestamps shared by
		// multiple tabs in a split must not change the order of the next Control-Tab gesture.
		let recent: TabId[] = []
		const rememberSelection = (id: TabId) => {
			recent = [id, ...recent.filter((other) => other !== id)]
		}

		/**
		 * Selects the tab, switching to its profile first when it is another's. A tab in a split brings the
		 * whole split on screen, with the tab as its focused pane.
		 */
		const select = (id: TabId) => {
			const next = tabs.get(id)
			if (next === undefined) return
			// The find bar searches one page, so it closes when another is shown, as Arc's does.
			if (finding?.tab !== id) closeIfShowing("Find")
			if (profile.activeTabId !== id) dismissExtensionPopup()
			// Peek floats over the tab it was opened from; going to another tab leaves it.
			closeIfShowing("Peek", "TabSwitcher")
			// Another tab selected, a pane's own full screen ends, as a tab's does when it is left.
			const full = fullScreenTab === null || fullScreenTab === id ? undefined : tabs.get(fullScreenTab)
			const fullContents = full === undefined ? undefined : live(full)
			if (fullContents !== undefined) void runFork(exitPageFullScreen(fullContents))
			if (profile !== next.profile) showProfile(next.profile)
			profile.dispatch({ _tag: "Select", id })
			rememberSelection(id)
			showTabs()
			const view = next.view ?? wake(next)
			profile.session.extensions.tabSelected(view.page)
			// The prompt and the page's drop targets leave the keyboard to the page; anything else over it keeps it.
			if (overlay === null || leavesPageFocused(overlay)) view.page.focus()
			// A request the tab made in the background is asked now that it shows.
			syncPrompt()
			publish()
		}

		/**
		 * A click in a pane of the split on screen focuses it, as in Arc: it becomes the active tab, which the
		 * address bar, the site controls and the actions act on.
		 */
		const focusPane = (id: TabId) => {
			if (tearingDown() || profile.activeTabId === id || !isShown(id)) return
			const open = tabs.get(id)
			const contents = open === undefined ? undefined : live(open)
			if (open === undefined || contents === undefined) return
			if (finding?.tab !== id) closeIfShowing("Find")
			profile.dispatch({ _tag: "Select", id })
			rememberSelection(id)
			open.lastShown = clock.currentTimeMillisUnsafe()
			profile.session.extensions.tabSelected(contents)
			// A request the pane made while another had the focus is asked now.
			syncPrompt()
			publish()
		}

		/**
		 * Floats the tab's video playing with sound in Picture in Picture, to come back when it is seen again.
		 * The page answers a moment later: when the tab is back in sight by then (a quick ⌘-Tab there and
		 * back, a tab left and selected again), the video comes straight back rather than floating over it.
		 */
		const floatVideo = (id: TabId, contents: Page) =>
			engine.capabilities.pictureInPicture &&
			void runFork(
				autoPictureInPicture(contents).pipe(
					Effect.flatMap((result) => {
						if (result !== "Entered") return Effect.void
						if (!appLeft && isShown(id) && !tearingDown())
							return Effect.asVoid(exitPictureInPicture(contents))
						autoPictured.add(id)
						return Effect.void
					}),
				),
			)

		/**
		 * Bark left for another app, minimized or hidden: the video playing in a tab on screen floats on, as
		 * it does when the tab is left for another.
		 */
		const floatShownVideos = () => {
			if (tearingDown()) return
			appLeft = true
			for (const each of shownTabs()) {
				const contents = live(each)
				if (contents !== undefined) floatVideo(each.id, contents)
			}
		}

		/** Back in the window, the videos that floated as Bark was left come back to their tabs on screen. */
		const landShownVideos = () => {
			if (tearingDown()) return
			appLeft = false
			for (const each of shownTabs()) {
				const contents = live(each)
				if (contents !== undefined && autoPictured.delete(each.id))
					void runFork(exitPictureInPicture(contents))
			}
		}

		/** Takes the tab off the screen; it was last seen now. */
		const hide = (shown: OpenTab) => {
			shown.lastShown = clock.currentTimeMillisUnsafe()
			tabPersistence.changed(shown.profile)
			const contents = live(shown)
			if (contents !== undefined) {
				// Its full screen ends with it, and the video it was playing floats on, as in Arc.
				if (shown.id === fullScreenTab) void runFork(exitPageFullScreen(contents))
				floatVideo(shown.id, contents)
			}
			// A tab an agent drives stays in the window, under the one shown, so it keeps rendering.
			if (shown.view === null || isDriven(shown.id)) return
			const view = shown.view
			// A view off the window draws nothing, so it waits under the UI's view, still drawn, while what it
			// shows is kept for when it wakes; then it leaves, unless it was shown again meanwhile.
			const release = views.capture(view)
			void runFork(
				takeSnapshot(shown).pipe(
					Effect.timeout(SNAPSHOT_DEADLINE_MS),
					Effect.ignore,
					Effect.andThen(Effect.sync(release)),
				),
			)
		}

		/**
		 * Keeps what the tab's page shows now as its snapshot, which it shows when it next wakes. A page still
		 * waking shows nothing of its own yet, and one that failed shows Bark's page, so neither is kept.
		 */
		/**
		 * Looks at the colour along the tab's page's top edge, for the top bar over it, and publishes it when
		 * it changed. A page that shows nothing, or something not its own (waking, or failed), is left as it was.
		 */
		const sampleEdge = (open: OpenTab): Effect.Effect<void> => {
			const view = open.view
			// Only the top bar is drawn in the page's colour.
			if (
				prefs.addressBar !== "TopBar" ||
				view === null ||
				open.waking !== null ||
				open.problem !== null
			)
				return Effect.void
			return view.captureTop(PAGE_EDGE_HEIGHT).pipe(
				Effect.map(Option.map((pixels) => edgeColorOf(pixels, "bgra"))),
				Effect.flatMap(
					Option.match({
						onNone: () => Effect.void,
						onSome: (color) =>
							Effect.sync(() => {
								if (open.view !== view || open.color === color) return
								open.color = color
								publish()
							}),
					}),
				),
				Effect.catchTag("CaptureFailed", () => Effect.void),
			)
		}

		/** `sampleEdge` a moment from now, once what changed in the page has drawn. */
		const sampleEdgeSoon = (open: OpenTab) =>
			Effect.forkChild(
				Effect.sleep(EDGE_SAMPLE_DELAY_MS).pipe(
					Effect.andThen(Effect.suspend(() => sampleEdge(open))),
				),
			).pipe(Effect.asVoid)

		const takeSnapshot = (open: OpenTab): Effect.Effect<void> => {
			const contents = live(open)
			if (contents === undefined || open.waking !== null || open.problem !== null) return Effect.void
			const url = contents.url()
			// A Private tab leaves no picture of its page behind.
			if (!keepsSnapshot(url) || open.profile.private) return Effect.void
			const dir = open.profile.dir
			const directory = join(dir, SNAPSHOT_DIR)
			return contents.snapshot(SNAPSHOT_MAX_WIDTH).pipe(
				Effect.flatMap(
					Option.match({
						onNone: () => Effect.void,
						onSome: (jpeg) =>
							storage.makeDirectory(directory).pipe(
								Effect.andThen(storage.write(join(directory, snapshotName(url)), jpeg)),
								Effect.andThen((written) =>
									Effect.sync(() => {
										if (written) snapshots.taken(dir, url)
									}),
								),
							),
					}),
				),
				Effect.catchTag("CaptureFailed", () => Effect.void),
			)
		}

		const active = () => {
			const shown = shownTab()
			return shown === undefined ? undefined : live(shown)
		}

		const isDriven = (id: TabId) => agent.driving.includes(id)

		/** Which page opened each tab or popup window, for a download in it to count as its opener's. */
		const openers = new Map<TabId, TabId>()

		/** Whether an agent drives the page, or a page that opened it (a link to a new tab, a popup). */
		/** Which tab opened each popup window (an OAuth sign-in, a payment sheet), by its page. */
		const windowOpeners = new Map<number, TabId>()

		const drivenOrOpenedByDriven = (contents: Page) => {
			let at: TabId | undefined = tabIdOf(contents) ?? windowOpeners.get(contents.id)
			for (let hops = 0; at !== undefined && hops < 10; hops++) {
				if (isDriven(at)) return true
				at = openers.get(at)
			}
			return false
		}

		/**
		 * A tab an agent drives keeps rendering while it is in the background, so it can be screenshotted
		 * and clicked without being switched to: its view stays in the window, just over the UI's view and
		 * under the tab on screen, and Chromium does not throttle it.
		 */
		const keepRendering = (id: TabId, rendering: boolean) => {
			const open = tabs.get(id)
			if (open === undefined) return
			const view = open.view ?? (rendering ? wake(open) : null)
			if (view === null) return
			if (rendering) view.page.freezing?.resume()
			view.page.setBackgroundThrottling(!rendering)
		}

		/** The control server tells the browser who is connected and which tabs they act on. */
		const setAgent = (next: Pick<AgentState, "clients" | "driving">) => {
			if (next.clients > agent.clients) telemetry.record({ name: "agent_connected", attributes: {} })
			const before = new Set(agent.driving)
			const after = new Set(next.driving.filter((id) => tabs.has(id)))
			agent = { ...agent, clients: next.clients, driving: [...after] }
			for (const id of before) if (!after.has(id)) keepRendering(id, false)
			for (const id of after) if (!before.has(id)) keepRendering(id, true)
			if (before.size !== after.size || [...after].some((id) => !before.has(id))) layout()
			publish()
		}

		const toggleAgentControl = () => {
			agent = { ...agent, enabled: !agent.enabled }
			write(agentFile, savedAgent.write({ enabled: agent.enabled }))
			publish()
		}

		const stopAgents = () => {
			for (const listener of stopListeners) listener()
		}

		/**
		 * Puts the profile on screen with the tab it last showed. Its tabs kept running while it was away,
		 * as Arc's spaces do. With no tab, the window shows the empty state, and the site controls close.
		 */
		const selectProfile = (next: Profile) => {
			if (next === profile) return
			// Peek floats over a tab of the profile on screen, and goes with it.
			closeIfShowing("Peek", "TabSwitcher")
			dismissExtensionPopup()
			showProfile(next)
			if (profile.activeTabId !== null) return select(profile.activeTabId)
			// Even an empty profile must replace the previous profile's native panel view.
			showTabs()
			closeIfShowing("SiteControls", "Find")
			ui.page.focus()
			syncPrompt()
			publish()
		}

		const profileOf = (id: ProfileId) => profiles.find((each) => each.id === id)

		const stepProfile = (step: number) => {
			const index = profileStep(profiles.indexOf(profile), profiles.length, step)
			const next = index === null ? undefined : profiles[index]
			if (next !== undefined) selectProfile(next)
		}

		/**
		 * Forgets the open menu, without closing anything it was opened over. Whether the menu had taken the
		 * keyboard, which is then for the caller to give back.
		 */
		const dropMenu = () => {
			menu = null
			menuRuns = new Map()
			const took = menuKeyboard
			menuKeyboard = false
			return took
		}

		/** The keyboard goes back to where an overlay that did not take it left it: Peek's page, or the tab. */
		const giveBackKeyboard = () => (peek?.view.page ?? active() ?? ui.page).focus()

		/**
		 * Lays the overlay's view over the window and gives it the keyboard, unless it is only peeking (the
		 * downloads on hover), when the page keeps it.
		 */
		const openOverlay = (next: Overlay, focus = true) => {
			// Opened while the last one animates away: the view stays, and the UI turns the exit around.
			overlayDeadline.cancel()
			overlayExiting = false
			// Another overlay in the find bar's place ends its search.
			const find = Overlay.guards.Find(next)
			if (!find && Overlay.guards.Find(overlay)) stopFinding()
			if (!Overlay.guards.Peek(next)) dropPeek()
			// Another overlay takes the menu's place, or the place of the popover it was opened from; one that
			// leaves the keyboard where it is leaves it where it was before the menu.
			if (!Overlay.guards.Menu(next) && dropMenu() && !focus) giveBackKeyboard()
			overlay = next
			overlayKeyboard = focus
			overlayFits = find ? "FindBar" : "Window"
			// A toast showing gives the view up to the overlay, and goes.
			toast = null

			layout()
			if (focus) overlayView.page.focus()
			publish()
		}

		/** Lowers the overlay's view under the UI's once its exit is over; the page gets the pointer back. */
		const finishOverlayExit = () => {
			if (overlay !== null || !overlayExiting || tearingDown()) return
			overlayDeadline.cancel()
			overlayExiting = false
			arcImport.forget()
			chromiumImport.forget()
			// Lowered under the UI's view, it covers the window again, ready for the next overlay.
			if (overlayFits === "FindBar") overlayFits = "Window"
			layout()
			// A toast that waited for the overlay shows now.
			if (toast !== null) fitToast()
		}

		/**
		 * Fits the overlay's view around the toast while there is one and nothing else is over the page, and
		 * lowers it again once there is not. An overlay that opens takes the view, and with it the toast.
		 */
		const fitToast = () => {
			if (tearingDown() || overlay !== null || overlayExiting) return
			const fits = toast === null ? "Window" : "Toast"
			if (fits === overlayFits) return publish()
			overlayFits = fits

			layout()
			publish()
		}

		/** Says what a shortcut did, in a toast at the bottom of the page (`Toast`). */
		const showToast = (kind: ToastKind) => {
			// An open overlay says what it did itself (the site controls' Copy Link turns to Copied).
			if (overlay !== null) return
			lastToastId += 1
			toast = { id: lastToastId, kind }
			placeToast(false)
		}

		/**
		 * Shows the page's zoom in the tab's top right corner, as Arc does. Pressed again while it shows, the
		 * readout keeps its place (and its id, so it does not rise again) and only its number changes.
		 */
		const showZoom = (zoom: number) => {
			if (overlay !== null) return
			if (toast?.kind !== "Zoomed") lastToastId += 1
			toast = { id: lastToastId, kind: "Zoomed", zoom }
			placeToast(true)
		}

		const placeToast = (inCorner: boolean) => {
			const moved = toastInCorner !== inCorner
			toastInCorner = inCorner
			toastTimer.restart(TOAST_MS, Effect.sync(hideToast))
			fitToast()
			// Already fitted to a toast in the other place, the view moves to this one's.
			if (moved && overlayFits === "Toast") layout()
		}

		/** The toast leaves; its view stays fitted around it while it animates away. */
		const hideToast = () => {
			toast = null
			if (overlayFits !== "Toast") return
			publish()
			toastTimer.restart(TOAST_EXIT_MS, Effect.sync(fitToast))
		}

		/**
		 * Opens one of the browser's own menus at `x`, `y` in the window, drawn by the UI in the overlay's
		 * view (`Menu.ts`). Opened from the site controls, it shows over them; anywhere else it is the
		 * overlay. A row chosen comes back as `ChooseMenuItem`, and only then is what it does run.
		 */
		const showMenu = (
			label: string,
			items: ReadonlyArray<MenuItem>,
			x: number,
			y: number,
			over = false,
		) => {
			const built = buildMenu(items)
			const { width, height } = window.contentSize()
			lastMenuId += 1
			const next: OpenMenu = {
				id: MenuId.make(lastMenuId),
				label,
				x,
				y,
				viewport: { width, height },
				items: built.entries,
			}
			menu = next
			menuRuns = built.runs
			if (!Overlay.guards.SiteControls(overlay) && !(over && overlay !== null))
				return openOverlay(Overlay.cases.Menu.make({}))
			// Over an overlay that left the keyboard with the page (a peek, the prompt), the menu takes it,
			// as the overlay it would otherwise be does, until it closes.
			if (!overlayKeyboard && !menuKeyboard) {
				menuKeyboard = true
				overlayView.page.focus()
			}
			publish()
		}

		/**
		 * A menu the system pops up at the pointer, where it has one to show. A host that has none draws it
		 * as one of the browser's own, at `x`, `y` in the window, and as the system's would be, over
		 * whatever is open (Settings' profiles, the downloads) rather than in its place.
		 */
		const popupMenu = (label: string, items: ReadonlyArray<MenuItem>, x: number, y: number) =>
			desktop.drawsMenus === true ? showMenu(label, items, x, y, true) : desktop.popup(items, window)

		/** Closes the open menu: the overlay with it when the menu was the overlay. */
		const closeMenu = () => {
			if (menu === null) return
			const took = dropMenu()
			Match.value(overlay).pipe(
				Match.tag("Menu", closeOverlay),
				Match.orElse(() => {
					if (took) giveBackKeyboard()
					publish()
				}),
			)
		}

		/** Runs the row the menu `id` was asked for, once the menu is closed; a menu since gone runs nothing. */
		const chooseMenuItem = (id: MenuId, item: number) => {
			if (menu?.id !== id) return
			const run = menuRuns.get(item)
			closeMenu()
			run?.()
		}

		const dismissMenu = (id: MenuId) => {
			if (menu?.id === id) closeMenu()
		}

		/**
		 * Closes the overlay. The page has the keyboard at once, and the overlay's view stays over it
		 * until the UI has animated the overlay away and says so, or the deadline passes.
		 */
		const closeOverlay = () => {
			if (overlay === null) return
			// A menu opened from the popover goes with it, and gives back the keyboard if it took it.
			const menuTook = dropMenu()
			const deadline = Overlay.guards.Intro(overlay) ? INTRO_EXIT_DEADLINE_MS : OVERLAY_EXIT_DEADLINE_MS
			// Peek's page goes at once, while its frame fades in the overlay's view.
			Overlay.matchOrElse(overlay, { Find: stopFinding, Peek: dropPeek }, constVoid)
			// The prompt never had the keyboard, so it leaves it wherever it is (the page, or the sidebar).
			const hadKeyboard = menuTook || !Overlay.guards.PermissionPrompt(overlay)
			overlay = null
			overlayExiting = true
			overlayDeadline.restart(deadline, Effect.sync(finishOverlayExit))
			if (hadKeyboard) (active() ?? ui.page).focus()
			// The palette or a popover opened over a prompt; closed, it gives the prompt back.
			syncPrompt()
			publish()
		}

		// Only the cursor changes during a gesture. Do not select or wake even one tab before
		// release. On launch only Today tabs have a saved lastShown timestamp. Use those
		// before falling back to pinned tabs and Favorites in sidebar order.
		const stepTabSwitcher = (step: 1 | -1, released = false) => {
			if (Overlay.guards.TabSwitcher(overlay)) {
				const count = overlay.tabs.length
				overlay = { ...overlay, selected: (overlay.selected + step + count) % count }
				publish()
				return true
			}
			const activeId = profile.activeTabId
			if (activeId === null) return false
			const previous = recent.filter((id) => tabs.get(id)?.profile.private === profile.private)
			const restored = profile.order
				.filter((entry) => entry.zone === "Today")
				.map(({ id }) => id)
				.sort((a, b) => (tabs.get(b)?.lastShown ?? 0) - (tabs.get(a)?.lastShown ?? 0))
			const ids = [
				...new Set([activeId, ...previous, ...restored, ...profile.order.map(({ id }) => id)]),
			].slice(0, 5)
			const selected = step === 1 ? 1 : ids.length - 1
			const target = ids[selected]
			if (ids.length < 2 || target === undefined) return false
			// A restored tab can be on screen before the first explicit selection.
			rememberSelection(activeId)
			if (released) select(target)
			else openOverlay(Overlay.cases.TabSwitcher.make({ tabs: ids, selected }))
			return true
		}
		const finishTabSwitcher = (choice?: TabId) => {
			if (!Overlay.guards.TabSwitcher(overlay)) return
			const id = choice ?? overlay.tabs[overlay.selected]
			if (!id || !overlay.tabs.includes(id) || tabs.get(id)?.profile.private !== profile.private) return
			closeOverlay()
			if (id !== profile.activeTabId) select(id)
		}
		const cancelTabSwitcher = () => {
			if (Overlay.guards.TabSwitcher(overlay)) closeOverlay()
		}

		const closeSwitchTarget = () => {
			if (!Overlay.guards.TabSwitcher(overlay)) return
			const target = overlay.tabs[overlay.selected]
			cancelTabSwitcher()
			if (target && tabs.get(target)?.profile.private === profile.private) closeAsking(target, true)
		}

		const toggleOverlay = (next: Overlay) =>
			Match.value(overlay).pipe(
				Match.tag(next._tag, closeOverlay),
				Match.orElse(() => openOverlay(next)),
			)

		const closeIfShowing = (tag: Overlay["_tag"], ...others: Overlay["_tag"][]) =>
			Match.value(overlay).pipe(Match.tag(tag, ...others, closeOverlay), Match.orElse(constVoid))

		/**
		 * Opens the prompt while the shown tab has a request waiting and nothing else is over the page, and
		 * closes it once the tab waits for nothing. Another overlay opened over the prompt takes its place
		 * and leaves the request waiting, which `closeOverlay` brings back.
		 */
		const syncPrompt = () => {
			if (tearingDown()) return
			const shown = shownTab()
			const signing = shown !== undefined && signIns.first(shown.id) !== undefined
			const waiting = shown !== undefined && prompts.first(shown.id) !== undefined
			// A page waiting to sign in shows nothing until it has, so its prompt goes before a permission
			// prompt, and takes the keyboard to be typed in.
			if (signing && (overlay === null || Overlay.guards.PermissionPrompt(overlay)))
				return openOverlay(Overlay.cases.SignIn.make({}))
			// A permission prompt must not take the keyboard mid-typing.
			const ask = () => openOverlay(Overlay.cases.PermissionPrompt.make({}), false)
			Match.value(overlay).pipe(
				Match.when(null, waiting ? ask : publish),
				Match.tag("SignIn", signing ? publish : closeOverlay),
				Match.tag("PermissionPrompt", waiting ? publish : closeOverlay),
				Match.orElse(publish),
			)
		}

		/**
		 * Answers every waiting request that no longer needs anyone: an answer remembered for its origin, a
		 * page allowed once, or the site controls deciding it while it waited.
		 */
		const settlePrompts = () => {
			prompts.settle((request) => {
				const owner = tabs.get(request.tab)?.profile
				if (owner === undefined) return false
				return Match.value(
					verdictFor(
						owner.decisions,
						request.origin,
						request.permissions,
						grantedOnceIn(request.tab, request.origin),
					),
				).pipe(
					Match.when("Allow", () => true),
					Match.when("Block", () => false),
					Match.when("Ask", () => undefined),
					Match.exhaustive,
				)
			})
			syncPrompt()
		}

		/** Whether the tab's page, or a frame still in it, is on `origin`: who asked is still there to answer. */
		const onPage = (tab: TabId, origin: string) => {
			const open = tabs.get(tab)
			const contents = open === undefined ? undefined : live(open)
			return (
				contents !== undefined && contents.frames().some((frame) => originOf(frame.url()) === origin)
			)
		}

		/** Refuses the tab's requests from frames that have left the page (removed, or gone elsewhere). */
		const dropLeftFrames = (tab: TabId) => {
			prompts.settle((request) =>
				request.tab === tab && !onPage(tab, request.origin) ? false : undefined,
			)
			syncPrompt()
		}

		/**
		 * The person answered the prompt. Allow and Block are remembered for the origin, which settles this
		 * request and any other waiting on the same; Allow Once grants this page; Dismiss refuses this request.
		 */
		const answerPrompt = (id: PromptId, answer: PromptAnswer) => {
			const request = prompts.get(id)
			const owner = request === undefined ? undefined : tabs.get(request.tab)?.profile
			if (request === undefined || owner === undefined) return
			const { tab, origin } = request
			// A frame that left the page meanwhile is not given anything, least of all for good.
			if (!onPage(tab, origin)) return dropLeftFrames(tab)
			const asking = undecided(owner.decisions, origin, request.permissions, grantedOnceIn(tab, origin))
			Match.value(answer).pipe(
				Match.whenOr("Allow", "Block", (setting) =>
					savePermissions(withAnswer(owner.decisions, origin, asking, setting), owner),
				),
				Match.when("AllowOnce", () => prompts.grantOnce(tab, origin, asking)),
				Match.when("Dismiss", () => prompts.dismiss(id)),
				Match.exhaustive,
			)
			settlePrompts()
		}

		/**
		 * A site, or a frame in it, asked for permissions. Blocked or allowed, it has its answer at once;
		 * otherwise it waits for the prompt in its tab, shown when the tab is. Only a tab can show a prompt
		 * and only an origin can be remembered, so a page that is neither (a popup window, a `file:` page) is
		 * refused what is still Ask.
		 */
		const requestPermission = (owner: Profile, request: PermissionRequest) =>
			Effect.callback<boolean>((resume) => {
				const respond = (granted: boolean) => resume(Effect.succeed(granted))
				askPermission(owner, request, respond)
			})

		const askPermission = (
			owner: Profile,
			{ page: contents, requestingUrl, mainFrame, permissions, link: external }: PermissionRequest,
			respond: (granted: boolean) => void,
		) => {
			// Check the original address before consulting any saved grant, for every engine.
			const scheme = appSchemeOf(external?.url)
			if (permissions.includes("Apps") && scheme === null) return respond(false)
			const link = scheme === null ? null : { scheme, app: appNameOf(external?.app ?? "") }
			const tab = tabIdOf(contents)
			const origin = originOf(requestingUrl)
			const verdict = verdictFor(owner.decisions, origin, permissions, grantedOnceIn(tab, origin))
			// Asked again for what this page was refused by a dismissed prompt, it is refused without asking.
			const dismissed =
				tab !== undefined &&
				origin !== null &&
				undecided(owner.decisions, origin, permissions, grantedOnceIn(tab, origin)).every(
					(permission) => prompts.dismissed(tab, origin, permission),
				)
			const immediate = Match.value(verdict).pipe(
				Match.when("Allow", () => true),
				Match.when("Block", () => false),
				// Without a tab to prompt in, or an origin to remember, there is nobody to ask.
				Match.when("Ask", () =>
					tab === undefined || origin === null || dismissed || tearingDown() ? false : undefined,
				),
				Match.exhaustive,
			)
			if (immediate !== undefined || tab === undefined || origin === null)
				return respond(immediate === true)
			const page = originOf(contents.url())
			const embedder = !mainFrame && page !== origin ? page : null
			prompts.add({ tab, origin, embedder, permissions, link }, respond)
			syncPrompt()
		}

		/** Whether the window was shown, which happens once: when the UI has loaded, or the intro is up. */
		let windowShown = false
		const showWindow = () => {
			if (windowShown) return
			windowShown = true
			showIn(window)
		}

		/** The intro's cover is up: a window that waited for it shows, and a key pressed now skips it. */
		const startedIntro = () => {
			showWindow()
			if (Overlay.guards.Intro(overlay)) overlayView.page.focus()
		}

		/** One auxiliary window per command and profile. Only Bark controls create windows. */
		const popOutMod = (owner: Profile, id: string, command: string, height: number) => {
			const existing = [...modWindows.values()].find(
				(panel) => panel.owner === owner && panel.id === id && panel.command === command,
			)
			if (existing && !existing.window.isDestroyed()) return existing.window.activate()
			const panel = windowHost.createWindow({
				role: "mod",
				shortcuts: shortcutsFor("mod"),
				size: { width: 380, height: Math.max(168, height + 60) },
				minimumSize: { width: 300, height: 144 },
				center: true,
				fullScreenable: false,
				buttons: { x: 14, y: 13 },
			})
			const view = uiHost.createUiView("mod")
			modWindows.set(view.page, { window: panel, owner, id, command })
			panel.addView(view)
			const place = () => view.setBounds({ x: 0, y: 0, ...panel.contentSize() })
			place()
			panel.onResize(place)
			runFork(
				forEachEvent(
					panel.events,
					(event) =>
						Effect.sync(() => {
							if (WindowEvent.$is("Closed")(event)) {
								modWindows.delete(view.page)
								view.page.close()
							}
						}),
					"A mod window event",
				),
			)
			uiHost.loadUi(view, { view: "mod", id, command })
			showIn(panel)
		}
		/** Opens the palette; the same shortcut again closes it. */
		const openPalette = (mode: PaletteMode) =>
			Match.value(overlay).pipe(
				Match.when({ _tag: "Palette", mode }, closeOverlay),
				Match.orElse(() => openOverlay(Overlay.cases.Palette.make({ mode }))),
			)

		/** The page of a tab that has one: asleep, or closed since, it has none. */
		const pageOf = (id: TabId) => {
			const open = tabs.get(id)
			return open === undefined ? undefined : live(open)
		}

		/**
		 * Opens the find bar over the active tab, or, open already, gives its field the keyboard again with
		 * its text selected. Opened, the bar searches again for what it last had in its field.
		 */
		const openFind = () => {
			const id = profile.activeTabId
			if (id === null) return
			findRequests += 1
			if (Overlay.guards.Find(overlay)) {
				overlay = { ...overlay, request: findRequests }
				overlayView.page.focus()
				return publish()
			}
			openOverlay(
				Overlay.cases.Find.make({ request: findRequests, searched: false, matches: 0, active: 0 }),
			)
			finding = { tab: id, text: "", requestId: -1 }
		}

		/**
		 * Searches the find bar's page for `text`. The text it last searched for steps to the next match
		 * (or the one before), and new text starts a new search from the selection. Empty text clears it.
		 */
		const findInPage = (text: string, forward: boolean) => {
			if (!Overlay.guards.Find(overlay) || finding === null) return
			const contents = pageOf(finding.tab)
			if (contents === undefined) return
			if (text === "") {
				contents.stopFinding("Clear")
				finding = { tab: finding.tab, text: "", requestId: -1 }
				overlay = Overlay.cases.Find.make({
					request: overlay.request,
					searched: false,
					matches: 0,
					active: 0,
				})
				return publish()
			}
			const requestId = contents.find(text, forward, text !== finding.text)
			finding = { tab: finding.tab, text, requestId }
		}

		/** ⌘G and ⇧⌘G: the next or previous match, or the find bar when there is nothing to step through. */
		const findAgain = (forward: boolean) =>
			Overlay.guards.Find(overlay) && finding !== null && finding.text !== ""
				? findInPage(finding.text, forward)
				: openFind()

		/** Chromium counted the matches of a search; only the find bar's latest search is shown. */
		const foundInPage = (
			id: TabId,
			result: {
				readonly requestId: number
				readonly matches: number
				readonly active: number
				readonly uncounted?: boolean
			},
		) => {
			if (
				!Overlay.guards.Find(overlay) ||
				finding?.tab !== id ||
				result.requestId !== finding.requestId
			)
				return
			overlay = Overlay.cases.Find.make({
				request: overlay.request,
				searched: true,
				matches: result.matches,
				active: result.active,
				...(result.uncounted === true && { uncounted: true }),
			})
			publish()
		}

		/** Ends the find bar's search: the highlights go, and the match it was on stays selected, as in Chrome. */
		const stopFinding = () => {
			const contents = finding === null ? undefined : pageOf(finding.tab)
			finding = null
			contents?.stopFinding("Keep")
		}

		const saveThemes = () => {
			themesSave.restart(
				THEME_SAVE_DELAY_MS,
				Effect.suspend(() => storage.save(themesFile, savedThemes.write(themes))),
			)
		}

		/**
		 * The themes changed. What the window shows is the active profile's theme, so a preset's edited
		 * copy, or the default after its theme was deleted, is the profile's theme from now on.
		 */
		const changeThemes = (next: SavedThemes) => {
			// The Private profile always wears the Private theme.
			if (profile.private) return
			themes = next
			saveThemes()
			if (profile.themeId !== themes.themeId) {
				profile.themeId = themes.themeId
				saveProfiles()
			}
			publish()
		}

		/** Puts `next` on screen as the active profile, in its own theme. */
		const showProfile = (next: Profile) => {
			closeIfShowing("History")
			if (Overlay.guards.Palette(overlay) && overlay.mod) closeOverlay()
			profile = next
			themes = normalize({ ...themes, themeId: next.themeId })
			// `themes.json` keeps which theme shows, and the Private profile's is never kept.
			if (!next.private) {
				lastPublic = next.id
				saveThemes()
			}
			saveProfiles()
		}

		/** The profile on screen, or while that is the Private one, the one shown before it. */
		const publicProfile = (): Profile =>
			!profile.private
				? profile
				: (profiles.find((each) => each.id === lastPublic) ??
					profiles.find((each) => !each.private) ??
					profile)

		/** An edited preset is saved as a copy under a new id. */
		const newThemeId = (): ThemeId => ThemeIdSchema.make(`custom-${randomUUID()}`)

		const notify = (message: string, detail: string) =>
			desktop.ask(window, { kind: "Info", message, detail })

		/**
		 * Links the `bark` this app carries into `/usr/local/bin`, then says how to give it to an agent, with
		 * a button that copies the MCP command. A Bark run from this workspace has none to link.
		 */
		const installCommandLineTool = () =>
			void runFork(
				Effect.gen(function* () {
					if (!desktop.isPackaged)
						return yield* notify(
							"The bark command comes with the installed app",
							"In this workspace, run it with “bun apps/cli/src/main.ts” or build it with “bun run build” in apps/cli.",
						)
					const cli = yield* commandLineTool.install(desktop.resourcesPath, desktop.platform)
					if (!cli.linked)
						return yield* notify(
							"The bark command comes with Bark",
							`It is at ${cli.path}. Add its folder to your PATH, then “bark --help” lists what it does. To give Claude Code Bark's tools, run:\n\n${MCP_ADD_COMMAND}`,
						)
					const response = yield* desktop.ask(window, {
						kind: "Info",
						message: "The bark command line tool is installed",
						detail: `It is at ${cli.path}. “bark --help” lists what it does. To give Claude Code Bark's tools, run:\n\n${MCP_ADD_COMMAND}`,
						buttons: ["Copy MCP Command", "Done"],
						defaultButton: 0,
						cancelButton: 1,
					})
					if (response === 0) desktop.writeText(MCP_ADD_COMMAND)
				}).pipe(
					Effect.catchTags({
						CliInstallCancelled: () => Effect.void,
						CliInstallFailed: ({ message }) =>
							desktop.ask(window, {
								kind: "Warning",
								message: "The bark command line tool was not installed",
								detail: message,
							}),
					}),
				),
			)

		/** Arc's themes in the file, or none when it is missing or is not Arc's sidebar. */
		const arcThemesIn = (file: string) =>
			storage
				.read(file)
				.pipe(Effect.map((text) => (text === undefined ? Option.none() : arcThemes(text))))

		/** The `StorableSidebar.json` the user picks, copied from a Mac that has Arc; none when they cancel. */
		const pickArcSidebar = desktop
			.pickFile(window, {
				title: "Import Themes from Arc",
				message:
					"Arc isn't installed here. Choose Arc's StorableSidebar.json, from ~/Library/Application Support/Arc on a Mac that has it.",
				button: "Import",
				filter: { name: "Arc sidebar", extensions: ["json"] },
			})
			.pipe(Effect.map(Option.getOrUndefined))

		/** After an import, update every open window as well as future windows and menu labels. */
		const reloadShortcuts = loadShortcuts.pipe(
			Effect.map((next) => {
				shortcuts = next
				window.setShortcuts?.(shortcutsFor("main"))
				for (const little of littleArcs.values()) little.window.setShortcuts?.(shortcutsFor("little"))
				for (const mod of modWindows.values()) mod.window.setShortcuts?.(shortcutsFor("mod"))
				publish()
			}),
		)

		const importArcShortcuts = Effect.gen(function* () {
			if (desktop.platform !== "darwin" || profile.private) return
			const plan = yield* Effect.tryPromise(async () => {
				const system = await appShortcuts(
					join(homedir(), "Library/Preferences/company.thebrowser.Browser.plist"),
				)
				return planShortcutImport(
					join(homedir(), "Library/Application Support/Arc"),
					userData,
					system,
				)
			})
			const changed = plan.changes.length
			const detail = [
				changed
					? `${changed} actions across all profiles. Bark backs up existing shortcuts first.`
					: "No bindings will change.",
			]
			if (plan.unsupported.length)
				detail.push("Partial or unavailable in Bark", plan.unsupported.join(", "))
			const choice = yield* desktop.ask(window, {
				kind: changed ? "Question" : "Info",
				message: changed
					? "Import keyboard shortcuts from Arc?"
					: "Arc keyboard shortcuts are up to date",
				detail: detail.join("\n\n"),
				buttons: changed ? ["Import", "Cancel"] : ["OK"],
				cancelButton: changed ? 1 : 0,
			})
			if (choice !== 0 || !changed || tearingDown() || profile.private) return
			yield* Effect.tryPromise(() => plan.apply())
			yield* reloadShortcuts
		}).pipe(
			Effect.catch(() =>
				desktop.ask(window, {
					kind: "Warning",
					message: "Could not import Arc shortcuts",
					detail: "Check your Arc profile and Bark shortcuts file, then reopen the import.",
				}),
			),
			Effect.asVoid,
			Effect.withSpan("Browser.importArcShortcuts"),
		)

		/**
		 * Imports the themes of Arc's spaces from Arc's own files on this computer. Without Arc here, the user
		 * can pick a `StorableSidebar.json` copied from another one. Importing again replaces those themes.
		 */
		const importArcThemes = Effect.gen(function* () {
			const installed = yield* arc.sidebarFile
			let found = Option.isSome(installed) ? yield* arcThemesIn(installed.value) : Option.none()
			if (Option.isNone(found)) {
				const file = yield* pickArcSidebar
				if (file === undefined) return
				found = yield* arcThemesIn(file)
				if (Option.isNone(found)) {
					return yield* notify(
						"That isn't Arc's sidebar file",
						"Choose Arc's StorableSidebar.json, from the folder Arc keeps its files in.",
					)
				}
			}
			if (found.value.length === 0) {
				return yield* notify("No themes to import", "None of your Arc spaces has a theme.")
			}
			if (!Overlay.guards.ThemeEditor(overlay)) openOverlay(Overlay.cases.ThemeEditor.make({}))
			changeThemes(addThemes(themes, found.value))
		}).pipe(Effect.asVoid, Effect.withSpan("Browser.importArcThemes"))

		/**
		 * Peeks at the downloads, or shows them all. A peek opens only over nothing else, so hovering the
		 * bucket never takes the place of the palette or a popover; showing them all again closes them.
		 */
		const openDownloads = (anchor: Rect | null, expanded: boolean) => {
			const open = Overlay.guards.Downloads(overlay) ? overlay : null
			if (!expanded) {
				if (overlay === null) openOverlay(Overlay.cases.Downloads.make({ anchor, expanded }), false)
				return
			}
			if (open?.expanded === true) return closeOverlay()
			openOverlay(Overlay.cases.Downloads.make({ anchor: anchor ?? open?.anchor ?? null, expanded }))
		}

		/** Opens the site controls under their button, when there is a site to control. */
		const openSiteControls = (anchor: Rect) =>
			active() === undefined
				? closeOverlay()
				: toggleOverlay(Overlay.cases.SiteControls.make({ anchor }))

		/**
		 * Closes the tab, from the sidebar or the menu, or once its WebContents is already gone: the page
		 * called `window.close()`, and both its own `destroyed` and the extensions' `removeTab` say so.
		 * Only the first call for a tab does anything, and nothing is closed twice. While the window
		 * closes, its tabs go with it and stay as they were saved.
		 */
		/** Tabs closing once their page has run its `beforeunload`, each with the deadline that closes it anyway. */
		const unloading = new Map<TabId, Fiber.Fiber<void>>()
		/** Of those, the Favorites and Pinned tabs, which keep their place once their page goes (`rest`). */
		const resting = new Set<TabId>()
		// What runs on the system's timers, frame by frame or to a deadline, stops with the browser.
		yield* Effect.addFinalizer(() =>
			Effect.sync(() => {
				stopAnimation()
				for (const little of littleArcs.values()) clearInterval(little.growth)
				for (const owner of sidePanels.keys()) closeSidePanel(owner)
				for (const panel of modWindows.values()) if (!panel.window.isDestroyed()) panel.window.close()
				for (const deadline of unloading.values()) deadline.interruptUnsafe()
				unloading.clear()
			}),
		)

		/** Whether closing the tab only puts it to sleep: Favorites and Pinned tabs stay, as in Arc. */
		const keepsPlace = (id: TabId) => {
			const zone = placeOf(id)?.zone
			return zone === "Favorite" || zone === "Pinned"
		}

		/**
		 * Closes the tab as a person closing it does: its page may first ask to stay ("Leave site?"), so the
		 * close goes through Chromium, which destroys the page once it may go, and its `destroyed` closes the
		 * tab. A sleeping tab has no page to ask; a page that has not answered in a moment is closed anyway,
		 * as Chrome closes a page that hangs. A Favorite or Pinned tab is not taken away: it goes to sleep.
		 */
		const closeAsking = (id: TabId, reopenable: boolean) => {
			const open = tabs.get(id)
			if (open === undefined || unloading.has(id)) return
			const keeps = !pendingSwitches.has(open) && keepsPlace(id)
			const contents = live(open)
			if (contents === undefined) return keeps ? rest(open) : close(id, reopenable)
			contents.freezing?.resume()
			if (keeps) {
				// Kept now, while the page can still say where it is: it is gone by the time it rests.
				open.url = urlOf(open)
				open.title = titleOf(open)
				open.history = historyOf(open)
				tabPersistence.changed(open.profile)
				resting.add(id)
			}
			unloading.set(
				id,
				runFork(
					Effect.sleep(UNLOAD_DEADLINE_MS).pipe(
						Effect.map(() => {
							unloading.delete(id)
							finishClosing(id)
						}),
					),
				),
			)
			contents.close(true)
		}

		/** Ends a close its page let go of: a Favorite or Pinned tab rests, any other is closed. */
		const finishClosing = (id: TabId) => {
			const open = tabs.get(id)
			const resume = open && pendingSwitches.get(open)
			if (open && resume) {
				pendingSwitches.delete(open)
				unloading.get(id)?.interruptUnsafe()
				unloading.delete(id)
				return resume()
			}
			if (open !== undefined && resting.has(id)) rest(open)
			else close(id, true)
		}

		/**
		 * Puts a closed Favorite or Pinned tab to sleep where it is, and shows the tab after it in its place,
		 * as closing it would.
		 */
		const rest = (open: OpenTab) => {
			const id = open.id
			unloading.get(id)?.interruptUnsafe()
			unloading.delete(id)
			resting.delete(id)
			const owner = open.profile
			const wasActive = owner.activeTabId === id
			owner.dispatch({ _tag: "Close", id, keep: true })
			const nextActive = owner.activeTabId
			closePage(open)
			if (peek?.opener === id) closeIfShowing("Peek")
			if (wasActive) {
				if (nextActive !== null && owner === profile) select(nextActive)
				else if (owner === profile) {
					closeIfShowing("SiteControls", "Find")
					layout()
				}
			} else if (owner === profile) layout()
			syncPrompt()
			publish()
		}

		/** Asks whether to leave a page whose `beforeunload` wants to stay; `true` to leave. */
		const askToLeave = () =>
			desktop.askNow(window, {
				kind: "Question",
				message: "Leave this site?",
				detail: "Changes you made may not be saved.",
				buttons: ["Leave", "Stay"],
				defaultButton: 0,
				cancelButton: 1,
			}) === 0

		/** The "isn't responding" question showing for a tab, by tab, which goes once its page answers again. */
		const hangQuestions = new Map<TabId, Fiber.Fiber<void>>()

		/**
		 * A page on screen that stopped answering asks whether to wait or reload it, as Chrome does. Chromium
		 * only notices a page hang when it is sent input, so a tab in the background is never asked about.
		 */
		const askAboutHang = (open: OpenTab, contents: Page) => {
			if (hangQuestions.has(open.id) || !isShown(open.id) || tearingDown()) return
			const title = titleOf(open)
			const question = desktop
				.ask(window, {
					kind: "Warning",
					message: "This page isn't responding",
					detail: `${title === "" ? "The page" : `“${title}”`} has stopped responding. You can wait for it, or reload it.`,
					buttons: ["Wait", "Reload"],
					defaultButton: 0,
					cancelButton: 0,
				})
				.pipe(
					Effect.map((button) => {
						if (button === 1 && open.contents === contents) contents.forceReload()
					}),
					Effect.ensuring(Effect.sync(() => hangQuestions.delete(open.id))),
				)
			hangQuestions.set(open.id, runFork(question))
		}

		/** Takes the question away: the page answers again, crashed, or is gone. */
		const stopAskingAboutHang = (id: TabId) => hangQuestions.get(id)?.interruptUnsafe()

		/** Sets what is wrong with the tab's page, and lays the tabs out again so the UI's page shows for it. */
		const setProblem = (open: OpenTab, problem: PageProblem | null) => {
			if (open.problem === null && problem === null) return
			open.problem = problem
			layout()
			publish()
		}

		/** Closes the tab at once; `reopenable` says whether ⇧⌘T brings it back. */
		const close = (id: TabId, reopenable: boolean) => {
			if (tearingDown()) return
			const open = tabs.get(id)
			if (open === undefined) return
			unloading.get(id)?.interruptUnsafe()
			unloading.delete(id)
			resting.delete(id)
			const owner = open.profile
			const place = placeInZone(owner.order, id)
			const wasActive = owner.activeTabId === id
			owner.dispatch({
				_tag: "Close",
				id,
				keep: false,
				closed:
					reopenable && place !== undefined
						? {
								...place,
								url: urlOf(open),
								title: titleOf(open),
								favicon: open.favicon,
								history: historyOf(open),
							}
						: undefined,
			})
			// Out of the map first: the extensions' `removeTab` below calls back into this.
			tabs.delete(id)
			recent = recent.filter((tab) => tab !== id)
			if (Overlay.guards.TabSwitcher(overlay) && overlay.tabs.includes(id)) closeOverlay()
			if (groupOf(id))
				groups = groups.flatMap((group) => {
					if (!group.tabs.includes(id)) return [group]
					const members = group.tabs.filter((tab) => tab !== id)
					return members.length ? [{ ...group, tabs: members }] : []
				})
			leftPlaces.delete(id)
			const nextActive = owner.activeTabId
			if (isDriven(id)) agent = { ...agent, driving: agent.driving.filter((each) => each !== id) }
			openers.delete(id)
			// A dragged tab that closes takes the page's drop targets with it: its `dragend` may never come.
			if (Overlay.guards.SplitDrop(overlay) && overlay.tab === id) endTabDrag()
			closePage(open)
			// Peek goes with the tab it floats over.
			if (peek?.opener === id) closeIfShowing("Peek")
			if (wasActive) {
				// Another profile's tab closing picks its next tab without putting that profile on screen.
				if (nextActive !== null && owner === profile) select(nextActive)

				// With no tab left there is no site to control, and no page to find in.
				else if (owner === profile) closeIfShowing("SiteControls", "Find")
			} else if (owner === profile) layout()
			syncPrompt()
			publish()
		}

		/** The page's menu; `pageOwner` is the profile of a page that is no tab's (Peek's, a Little Arc's). */
		/**
		 * The mods' commands a page's menu offers (`contextMenu` in a mod's manifest), each where it shows.
		 * One chosen runs only while its mod is the one it was and still has the command.
		 */
		const modMenuOf = (owner: Profile): PageMenu => ({
			label: MOD_MENU,
			items: owner.mods.views().flatMap((mod) => {
				const { id, name, ui } = mod.manifest
				return (ui?.commands ?? []).flatMap((entry) =>
					entry.contextMenu === undefined || !modCommand(mod, entry.id)
						? []
						: [
								{
									label: name + " · " + entry.title,
									context: entry.contextMenu,
									run: () => {
										const next = owner.mods.find(id)
										if (next?.instance === mod.instance && modCommand(next, entry.id))
											popOutMod(owner, id, entry.id, entry.height)
									},
								},
							],
				)
			}),
		})

		/** What each profile's pages' own menus were last given (`Session.setPageMenu`), as `pageMenuKey`. */
		const pageMenusSent = new WeakMap<Profile, string>()
		/**
		 * Gives the engine the mods' items for each profile's pages, on an engine that shows those menus
		 * itself: again only once they changed.
		 */
		const sendPageMenus = () => {
			for (const owner of profiles) {
				const setPageMenu = owner.session.setPageMenu
				if (setPageMenu === undefined) continue
				const menu = modMenuOf(owner)
				const key = JSON.stringify([
					owner.mods.views().map((mod) => mod.instance),
					menu.items.map(({ label, context }) => [label, context]),
				])
				if (pageMenusSent.get(owner) === key) continue
				pageMenusSent.set(owner, key)
				setPageMenu(menu)
			}
		}

		const contextMenu = (contents: Page, params: ContextMenuRequest, pageOwner?: Profile) => {
			const contentsTab = tabIdOf(contents)
			const owner =
				pageOwner ??
				(contentsTab === undefined ? undefined : tabs.get(contentsTab)?.profile) ??
				profile
			const items: Array<MenuItem> = []
			if (params.linkUrl !== "") {
				items.push(
					MenuItem.Action({
						label: "Open Link in New Tab",
						run: () => void openTab(owner, params.linkUrl, false, "Today"),
					}),
					MenuItem.Separator(),
				)
			}
			if (params.image) {
				items.push(
					MenuItem.Action({
						label: "Copy Image",
						run: () => contents.copyImageAt(params.x, params.y),
					}),
					MenuItem.Action({
						label: "Copy Image Address",
						run: () => desktop.writeText(params.sourceUrl),
					}),
					MenuItem.Separator(),
				)
			}
			// A misspelled word where it can be changed: the engine's guesses for it, and the dictionary.
			if (params.editable && params.misspelledWord !== "") {
				const guesses = params.suggestions.slice(0, 5)
				items.push(
					...(guesses.length === 0
						? [
								MenuItem.Action({
									label: "No Guesses Found",
									enabled: false,
									run: () => undefined,
								}),
							]
						: guesses.map((guess) =>
								MenuItem.Action({
									label: guess,
									run: () => contents.replaceMisspelling(guess),
								}),
							)),
					MenuItem.Action({
						label: "Learn Spelling",
						run: () => contents.learnSpelling(params.misspelledWord),
					}),
					MenuItem.Separator(),
				)
			}
			if (params.editable) {
				items.push(
					MenuItem.Edit({ role: "Cut" }),
					MenuItem.Edit({ role: "Copy" }),
					MenuItem.Edit({ role: "Paste" }),
					MenuItem.Separator(),
				)
			} else if (params.selection !== "") {
				items.push(MenuItem.Edit({ role: "Copy" }), MenuItem.Separator())
			}
			items.push(
				MenuItem.Action({ label: "Back", enabled: contents.canGoBack(), run: contents.goBack }),
				MenuItem.Action({
					label: "Forward",
					enabled: contents.canGoForward(),
					run: contents.goForward,
				}),
				MenuItem.Action({ label: "Reload", run: contents.reload }),
			)
			// Match in the host. A mod receives no selected text, site address or target URL.
			const modItems = modMenuOf(owner).items.flatMap(({ label, context, run }) =>
				shownAt(context, params) ? [MenuItem.Action({ label, run })] : [],
			)
			if (modItems.length)
				items.push(MenuItem.Separator(), MenuItem.Submenu({ label: MOD_MENU, items: modItems }))
			const fromExtensions = owner.session.extensions.menuItems(contents, params)
			if (fromExtensions.length > 0) items.push(MenuItem.Separator(), ...fromExtensions)
			items.push(
				MenuItem.Separator(),
				MenuItem.Action({
					label: "Inspect Element",
					run: () => contents.inspectElement(params.x, params.y),
				}),
			)
			desktop.popup(items)
		}

		/** A device chooser's request, as a menu at the pointer: the chosen device's id, or none. */
		const chooseDevice = ({ kind, asker, devices }: DeviceRequest) =>
			desktop.choose(window, [
				{
					title: Match.value(kind).pipe(
						Match.when("Bluetooth", () => `${asker} wants to pair with a Bluetooth device`),
						Match.when("Hid", () => `${asker} wants to connect to a device`),
						Match.when("Usb", () => `${asker} wants to connect to a USB device`),
						Match.when("Serial", () => `${asker} wants to connect to a serial port`),
						Match.when("Passkey", () => `Sign in to ${asker} with a passkey`),
						Match.exhaustive,
					),
					choices: devices,
				},
			])

		/**
		 * What a page shares when it asks to share the screen and the system has no picker of its own: a
		 * screen or a window chosen from a menu, or nothing when the menu is dismissed.
		 */
		const chooseDisplay = ({ screens, windows }: DisplayRequest) =>
			desktop.choose(window, [
				{ title: "Share Your Screen", choices: screens },
				...(windows.length === 0 ? [] : [{ title: "Share a Window", choices: windows }]),
			])

		/**
		 * Pairing a Bluetooth device that shows a PIN, or none, on Windows and Linux (macOS pairs on its own).
		 */
		const confirmPairing = (pin: string | undefined) =>
			desktop
				.ask(window, {
					kind: "Question",
					message: "Pair with this Bluetooth device?",
					detail: pin === undefined ? "" : `Check that it shows the PIN ${pin}.`,
					buttons: ["Pair", "Cancel"],
					defaultButton: 0,
					cancelButton: 1,
				})
				.pipe(Effect.map((response) => response === 0))

		/**
		 * Whether to add an extension, asked as Chrome asks: its name, and what it can do in Chrome's words
		 * (`installWarnings`). The Web Store's button and Settings both ask this before installing.
		 */
		const approveExtensionInstall = ({ name, manifest }: ExtensionInstallRequest) => {
			const warnings = installWarnings(manifest)
			return desktop
				.ask(window, {
					kind: "Question",
					message: `Add “${name}”?`,
					detail:
						warnings.length === 0
							? ""
							: `It can:\n${warnings.map((line) => `• ${line}`).join("\n")}`,
					buttons: ["Add Extension", "Cancel"],
					defaultButton: 0,
					cancelButton: 1,
				})
				.pipe(Effect.map((response) => response === 0))
		}

		const savePermissions = (next: ReadonlyArray<Decision>, owner = profile) => {
			owner.decisions = next
			// The Private profile's last only as long as it does.
			if (!owner.private) write(sitePermissionsFile(owner), encodeDecisions(next))
			// A request waiting on what was just decided has its answer.
			settlePrompts()
			publish()
		}

		/** The tab's page for an agent, woken first if the tab sleeps: an agent's tab is one in use. */
		const contentsOf = (id: TabId) => {
			const open = tabs.get(id)
			if (open === undefined) return undefined
			const page = live(open) ?? wake(open).page
			page.freezing?.resume()
			return page
		}
		/** The profile a tab's page belongs to: its permissions and data are that profile's. */
		const ownerOf = (contents: Page) => {
			const id = tabIdOf(contents)
			return (id === undefined ? undefined : tabs.get(id)?.profile) ?? profile
		}

		const setSitePermission = (
			permission: SitePermission,
			setting: PermissionSetting,
			contents = active(),
		) => {
			const origin = contents === undefined ? null : originOf(contents.url())
			if (contents === undefined || origin === null) return
			const owner = ownerOf(contents)
			savePermissions(withSetting(owner.decisions, origin, permission, setting), owner)
		}

		const zoomSite = (direction: ZoomDirection, contents = active()) => {
			if (contents === undefined) return
			contents.setZoom(zoomed(Math.round(contents.zoom() * 100), direction) / 100)
			publish()
		}

		/** Zooms the shown tab from a shortcut or the menu bar, and shows its new zoom in its corner. */
		const zoomShown = (direction: ZoomDirection) => {
			const contents = active()
			if (contents === undefined) return
			const zoom = zoomed(Math.round(contents.zoom() * 100), direction)
			contents.setZoom(zoom / 100)
			publish()
			showZoom(zoom)
		}

		const setSiteMuted = (contents: Page, muted: boolean) => {
			contents.setMuted(muted)
			publish()
		}

		const toggleSiteMuted = () => {
			const contents = active()
			if (contents !== undefined) setSiteMuted(contents, !contents.isMuted())
		}

		const toggleTabMuted = (id: TabId) => {
			const open = tabs.get(id)
			const contents = open === undefined ? undefined : live(open)
			if (contents !== undefined) setSiteMuted(contents, !contents.isMuted())
		}

		/**
		 * One of the media player's buttons, through the handler the page gave its Media Session for it.
		 * Without one, play and pause go both to the preload, for media elements it saw play outside the
		 * document (`new Audio()`), and to the elements in every frame, for media in another site's frame.
		 */
		const controlMedia = (id: TabId, action: MediaAction) => {
			const open = tabs.get(id)
			const contents = open === undefined ? undefined : live(open)
			if (open === undefined || contents === undefined) return
			contents.freezing?.resume()
			const media = open.media
			const handled = Match.value(action).pipe(
				Match.when("Play", () => media?.canPlay === true),
				Match.when("Pause", () => media?.canPause === true),
				Match.when("PreviousTrack", () => media?.canPrevious === true),
				Match.when("NextTrack", () => media?.canNext === true),
				Match.exhaustive,
			)
			if (handled) return contents.send(Channel.mediaAction, action)
			Match.value(action).pipe(
				Match.whenOr("Play", "Pause", () => {
					if (media !== null) contents.send(Channel.mediaAction, action)
				}),
				Match.whenOr("PreviousTrack", "NextTrack", () => undefined),
				Match.exhaustive,
			)
			Match.value(action).pipe(
				Match.when("Play", () => void runFork(playMedia(contents, media === null))),
				Match.when("Pause", () => void runFork(pauseMedia(contents))),
				Match.whenOr("PreviousTrack", "NextTrack", () => undefined),
				Match.exhaustive,
			)
		}

		/** The media player's progress bar and skips: through the page's `seekto` handler, or on its media. */
		const seekMedia = (id: TabId, position: number) => {
			const open = tabs.get(id)
			const contents = open === undefined ? undefined : live(open)
			if (open?.media == null || contents === undefined) return
			contents.freezing?.resume()
			const { duration } = open.media
			contents.send(
				Channel.mediaSeek,
				Math.max(0, duration === null ? position : Math.min(position, duration)),
			)
		}

		/** The media player's Picture in Picture button, for a tab off screen: floats its video, or puts it back. */
		const pictureInPictureMedia = (id: TabId) => {
			const open = tabs.get(id)
			const contents = open === undefined ? undefined : live(open)
			if (!engine.capabilities.pictureInPicture || contents === undefined) return
			contents.freezing?.resume()
			autoPictured.delete(id)
			void runFork(togglePictureInPicture(contents))
		}

		/**
		 * The media player's close button: pauses what the tab plays and forgets it was heard, so the player
		 * goes until the page makes sound again.
		 */
		const dismissMedia = (id: TabId) => {
			const open = tabs.get(id)
			if (open === undefined) return
			controlMedia(id, "Pause")
			open.heardAt = null
			publish()
		}

		const {
			updatePages,
			boostFrame,
			saveBoost,
			changeBoost,
			deleteBoost,
			boostForHost,
			createBoost,
			zapElements,
		} = yield* makeBoostPages({ tabs, active, ownerOf, write, publish, closeOverlay })

		/** Clears the site's cookies and storage in its profile, then reloads it as a fresh visitor. */
		const clearSiteData = (contents: Page) =>
			Effect.suspend(() => {
				const origin = originOf(contents.url())
				if (origin === null) return Effect.void
				return ownerOf(contents)
					.session.clearData(origin)
					.pipe(
						Effect.catch((error) => Effect.logWarning("Could not clear the site's data", error)),
						Effect.andThen(
							Effect.sync(() => {
								// The tab may have closed while its data was cleared.
								if (!contents.isDestroyed()) contents.reload()
							}),
						),
					)
			})

		/** The macOS share sheet for the page's URL, where the button that asked for it was. */
		const shareSite = (x: number, y: number) => {
			const contents = active()
			if (contents === undefined) return
			closeOverlay()
			desktop.share(window, contents.url(), x, y)
		}

		/** A picture of the page as it shows now: on the clipboard, and as a PNG in Downloads. */
		const captureSite = Effect.gen(function* () {
			const contents = active()
			if (contents === undefined) return false
			const image = yield* contents.capture.pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()))
			if (Option.isNone(image)) return false
			const png = image.value
			// A clipboard that refuses the picture does not keep it from Downloads.
			yield* Effect.ignore(desktop.writePng(png))
			const taken = new Date().toLocaleString("sv-SE").replaceAll(":", ".").replace(" ", " at ")
			const file = join(desktop.path("downloads"), `Bark Screenshot ${taken}.png`)
			if (yield* storage.write(file, png)) downloads.addFile(file, privateTo(profile))
			return true
		}).pipe(Effect.withSpan("Browser.captureSite"))

		const setExtensionPinned = (id: string, pin: boolean) => {
			const { pinned } = profile
			profile.pinned = new Set(pin ? [...pinned, id] : [...pinned].filter((each) => each !== id))
			if (!profile.private)
				write(pinnedExtensionsFile(profile), savedPinnedExtensions.write(profile.pinned))
			publish()
		}

		const toggleExtensionPinned = (id: string) => setExtensionPinned(id, !profile.pinned.has(id))

		/**
		 * Installs an extension from the Chrome Web Store in the profile on screen, for Settings, which shows
		 * how it goes from `extensionInstall`. It asks first, as the store's own button does, and a cancelled
		 * install leaves nothing to show. One at a time per profile; an id already installed changes nothing.
		 */
		const installExtensionFromSettings = (id: string) => {
			const owner = profile
			if (Predicate.isTagged(owner.extensionInstall, "Installing") || owner.session.extensions.has(id))
				return
			owner.extensionInstall = ExtensionInstall.cases.Installing.make({ id })
			publish()
			void runFork(
				owner.session.extensions.install(id, { ask: true }).pipe(
					Effect.match({
						onSuccess: (): ExtensionInstall | null => null,
						onFailure: ({ cause }): ExtensionInstall | null =>
							ExtensionInstall.cases.Failed.make({
								id,
								message: cause instanceof Error ? cause.message : String(cause),
							}),
					}),
					Effect.map((next) => {
						owner.extensionInstall = next
						if (!tearingDown()) publish()
					}),
				),
			)
		}

		/**
		 * The rest of the site controls, from the popover's "…": what is too rare or too final for a row.
		 * Picking one closes the popover, since most of them reload the page under it.
		 */
		const siteMenu = (x: number, y: number) => {
			const contents = active()
			if (contents === undefined) return
			const url = contents.url()
			const origin = originOf(url)
			const item = (label: string, enabled: boolean, click: () => void) =>
				MenuItem.Action({
					label,
					enabled,
					run: () => {
						closeOverlay()
						click()
					},
				})
			showMenu(
				"More Site Controls",
				[
					item("Clear Cookies and Site Data", origin !== null, () => {
						runFork(clearSiteData(contents))
					}),
					item(
						"Reset Permissions for This Site",
						profile.decisions.some((each) => each.origin === origin),
						() => {
							if (origin !== null) savePermissions(withoutOrigin(profile.decisions, origin))
						},
					),
					MenuItem.Separator(),
					item("Actual Size", Math.round(contents.zoom() * 100) !== 100, () => zoomSite("Reset")),
					item("Reload Without Cache", true, () => contents.reloadIgnoringCache()),
					...(unsupported.includes("ViewSource")
						? []
						: [
								MenuItem.Separator(),
								item("View Page Source", origin !== null, () => {
									openTab(profile, `view-source:${url}`, true, "Today")
								}),
							]),
				],
				x,
				y,
			)
		}

		/** The tab's own menu, from a right click in the sidebar: where it lives, and the usual actions. */
		const tabMenu = (id: TabId, x: number, y: number) => {
			const placed = placeOf(id)
			const open = tabs.get(id)
			if (placed === undefined || open === undefined) return
			const toggle = (zone: TabZone) => move(id, placed.zone === zone ? "Today" : zone, Infinity)
			// A tab cannot change sessions, so moving it opens its page in the other profile and closes it here.
			// Nor into or out of the Private profile, whose pages are not to be kept anywhere.
			const others = open.profile.private
				? []
				: profiles.filter((each) => each !== open.profile && !each.private)
			const moveTo: Array<MenuItem> =
				others.length === 0
					? []
					: [
							MenuItem.Submenu({
								label: "Move to Profile",
								items: others.map((other) =>
									MenuItem.Action({
										label: other.name,
										run: () => {
											openTab(other, urlOf(open), true, "Today")
											// Moved, not closed: ⇧⌘T would bring it back twice.
											close(id, false)
										},
									}),
								),
							}),
						]
			const tree = open.profile.pinnedTree
			const inFolder = placed.zone === "Pinned" ? (parentOf(tree, id) ?? null) : null
			const folderItems: Array<MenuItem> = [
				MenuItem.Action({
					label: "Add to New Folder",
					run: () => {
						// A Pinned tab's new folder takes its place; any other's goes at the top of Pinned.
						const parent = placed.zone === "Pinned" ? (parentOf(tree, id) ?? null) : null
						const siblings = parent === null ? tree : (findFolder(tree, parent)?.children ?? [])
						const at = siblings.findIndex((node) => node.id === id)
						createFolder(open.profile, parent, Math.max(0, at), splitWith(id)?.tabs ?? [id])
					},
				}),
				...(foldersOf(tree).length === 0
					? []
					: [
							MenuItem.Submenu({
								label: "Move to Folder",
								items: foldersOf(tree).map((folder) =>
									MenuItem.Action({
										label: folderPath(tree, folder.id),
										checked: folder.id === inFolder,
										run: () => {
											if (folder.id !== inFolder) movePinnedTab(id, folder.id, Infinity)
										},
									}),
								),
							}),
						]),
				...(inFolder === null
					? []
					: [
							MenuItem.Action({
								label: "Remove from Folder",
								run: () => {
									// It goes just after the outermost folder it was in, at the top of Pinned.
									let outer: FolderId = inFolder
									for (
										let up = parentOf(tree, outer);
										up !== null && up !== undefined;
										up = parentOf(tree, up)
									)
										outer = up
									movePinnedTab(id, null, tree.findIndex((node) => node.id === outer) + 1)
								},
							}),
						]),
			]
			// Split View: beside the page on screen, or apart again. Favorites stay out of splits.
			const split = splitWith(id)
			const anchor = profile.activeTabId
			const splittable =
				open.profile === profile &&
				placed.zone !== "Favorite" &&
				anchor !== null &&
				!isShown(id) &&
				placeOf(anchor)?.zone !== "Favorite" &&
				shownIdsOf(profile).length < MAX_SPLIT_TABS
			const splitItems: Array<MenuItem> = [
				...(splittable
					? [MenuItem.Action({ label: "Open in Split View", run: () => splitWithTab(id, "Right") })]
					: []),
				...(split === undefined
					? []
					: [
							MenuItem.Action({
								label: "Separate Split View",
								run: () => separateSplit(open.profile, split.id),
							}),
						]),
			]
			showMenu(
				"Tab",
				[
					MenuItem.Action({
						label: placed.zone === "Favorite" ? "Remove from Favorites" : "Add to Favorites",
						run: () => toggle("Favorite"),
					}),
					MenuItem.Action({
						label: placed.zone === "Pinned" ? "Unpin Tab" : "Pin Tab",
						run: () => toggle("Pinned"),
					}),
					...folderItems,
					...(placed.zone === "Today"
						? []
						: [MenuItem.Action({ label: "Rename Tab…", run: () => renameTabLater(id) })]),
					MenuItem.Separator(),
					MenuItem.Action({ label: "Copy Link", run: () => desktop.writeText(urlOf(open)) }),
					MenuItem.Action({
						label: "Duplicate",
						run: () => void openTab(open.profile, urlOf(open), true, "Today"),
					}),
					...moveTo,
					...(splitItems.length === 0 ? [] : [MenuItem.Separator(), ...splitItems]),
					MenuItem.Separator(),
					MenuItem.Action({ label: "Close Tab", run: () => closeAsking(id, true) }),
				],
				x,
				y,
			)
		}

		const visitIds = new WeakMap<OpenTab, number>()
		const changeHistory = (owner: Profile, history: ReadonlyArray<HistoryEntry>) => {
			// The Private profile keeps no history, not even in memory.
			if (history === owner.history || owner.private) return
			owner.history = history
			tabPersistence.historyChanged(owner)
		}

		/**
		 * The tab's page went to `url` now, named `title` ("" until it names itself). A page that rewrote its
		 * address in place, as a map or a video's time does, takes the place of the visit before it.
		 */
		const remember = (open: OpenTab, url: string, title: string, inPage: boolean, replace?: boolean) => {
			const previous = open.visited
			const before = open.committed
			open.visited = url
			open.url = url
			tabPersistence.changed(open.profile)
			open.committed = historyOf(open)
			// A rewrite in place keeps Back and Forward as they were; a new page within it (`pushState`, a
			// fragment) adds an entry, and going Back or Forward moves along them.
			const rewritten =
				replace ??
				(inPage &&
					before !== null &&
					open.committed !== null &&
					before.index === open.committed.index &&
					before.entries.length === open.committed.entries.length)
			const replacing = rewritten && previous !== null ? previous : undefined
			const now = clock.currentTimeMillisUnsafe()
			if (open.profile.journal) {
				try {
					const id = open.profile.journal.record(
						url,
						title,
						now,
						rewritten ? visitIds.get(open) : undefined,
					)
					if (id === undefined) visitIds.delete(open)
					else visitIds.set(open, id)
				} catch {
					void runFork(Effect.logWarning("Could not save a visit"))
				}
			}
			changeHistory(
				open.profile,
				recordVisit(open.profile.history, { url, title, favicon: null }, now, replacing),
			)
		}

		/**
		 * The page named itself, or showed its icon. An inline (`data:`) icon is left out: the history is
		 * written whole on every change, and those can be large.
		 */
		const describePage = (
			open: OpenTab,
			page: { readonly url: string; readonly title: string; readonly favicon: string | null },
		) => {
			const owner = open.profile
			try {
				const id = visitIds.get(open)
				if (id !== undefined && page.title) owner.journal?.describe(page.url, page.title, id)
			} catch {
				void runFork(Effect.logWarning("Could not update a visit"))
			}
			changeHistory(
				owner,
				describeVisit(owner.history, {
					...page,
					favicon: page.favicon?.startsWith("data:") === true ? null : page.favicon,
				}),
			)
		}

		/**
		 * ⇧⌘T: brings back the profile's last closed tab, asleep where it was in its zone, and selects it,
		 * which wakes it with its Back and Forward as they were.
		 */
		const reopenClosedTab = () => {
			const closed = profile.closed.at(-1)
			if (closed === undefined) return
			const open = addTab(profile, closed.zone, closed)
			open.history = closed.history
			// A Pinned tab goes back beside the tab that was before it, in that tab's folder.
			profile.dispatch({ _tag: "Reopen", id: open.id })
			select(open.id)
		}

		/**
		 * Puts a new tab of `owner`'s in `zone`, asleep: a new Today tab at the top of Today, as in Arc, and
		 * a restored or imported Favorite or Pinned tab at the end of its zone. `index` places it elsewhere:
		 * tabs restored at launch each go at the end, so they come back in the order they were saved.
		 */
		const addTab = (
			owner: Profile,
			zone: TabZone,
			page: SleepingTab,
			index = zone === "Today" ? 0 : Infinity,
		): OpenTab => {
			lastTabId += 1
			const id = TabId.make(String(lastTabId))
			const open: OpenTab = {
				id,
				profile: owner,
				view: null,
				contents: null,
				watcher: null,
				url: page.url,
				title: page.title ?? "",
				favicon: page.favicon ?? null,
				name: zone === "Today" ? null : (page.name ?? null),
				history: null,
				committed: null,
				visited: null,
				lastShown: clock.currentTimeMillisUnsafe(),
				heardAt: null,
				media: null,
				mediaAt: 0,
				problem: null,
				waking: null,
				color: null,
			}
			if (hybrid && engineForAddress(open.url) === "WebKit") webKitTabs.add(open)
			tabs.set(id, open)
			owner.dispatch({ _tag: "Insert", id, zone, index })
			return open
		}

		/**
		 * Opens a tab of `owner`'s in `zone` and loads its page. Activated, it brings its profile on screen;
		 * so does a first tab of the profile on screen.
		 */
		const openTab = (owner: Profile, url: string, activate: boolean, zone: TabZone): OpenTab => {
			const open = addTab(owner, zone, { url })
			if (activate || (owner.activeTabId === null && owner === profile)) select(open.id)
			else {
				// Another profile's first tab is the one it shows when it comes on screen.
				if (owner.activeTabId === null) owner.dispatch({ _tag: "Select", id: open.id })
				wake(open)
				publish()
			}
			return open
		}

		/**
		 * Adds a saved or imported Favorite or Pinned tab asleep, with the title and icon it came with, until
		 * it is selected. The first tab of a profile with none is the one it shows, and wakes if it is on screen.
		 */
		const addSleepingTab = (owner: Profile, zone: TabZone, page: SleepingTab): TabId => {
			const open = addTab(owner, zone, page)
			if (owner.activeTabId === null && owner === profile) select(open.id)
			else {
				if (owner.activeTabId === null) owner.dispatch({ _tag: "Select", id: open.id })
				publish()
			}
			return open.id
		}

		/**
		 * The page asked for full screen. The engine makes the window full screen, but a tab's view keeps its
		 * place beside the sidebar, so the page is laid over the whole window, square, above the UI's view.
		 */
		const enterPageFullScreen = (open: OpenTab, view: View) => {
			if (tearingDown() || !isShown(open.id)) return
			fullScreenTab = open.id
			view.setBorderRadius(0)

			if (!window.isFullScreen()) {
				fullScreenForPage = true
				window.setFullScreen(true)
			}
			layout()
		}

		const leavePageFullScreen = (id: TabId) => {
			if (fullScreenTab !== id) return
			fullScreenTab = null
			if (tearingDown()) return
			tabs.get(id)?.view?.setBorderRadius(10)
			if (fullScreenForPage && window.isFullScreen()) window.setFullScreen(false)
			fullScreenForPage = false
			layout()
		}

		/** Gives the tab its page and loads it: where it was, with its history, when it slept before. */
		const wake = (open: OpenTab): View => {
			const view =
				hybrid && !usesChromium(open)
					? hybrid.createWebKit(open.profile.session)
					: engine.createPageView(open.profile.session)
			attach(open, view)
			// Clear until it draws, so what it showed last (or the theme, for a tab with no snapshot) shows
			// instead of a blank page.
			view.setBackgroundColor(CLEAR_BACKGROUND)
			open.waking = { snapshot: snapshots.url(open.profile.dir, open.url) }
			const { history } = open
			open.history = null
			// Until its page commits, the history it wakes with is the one it closes with.
			if (history !== null) open.committed = history
			const url = history?.entries[history.index]?.url ?? open.url
			const load = () => {
				if (open.view !== view || view.page.isDestroyed()) return
				if (history === null) view.page.load(url)
				else view.page.restore(history)
			}
			loadCarrying(view.page, syncCookies(open, url), load)
			return view
		}

		/**
		 * Loads the page once `carry` has synced the site's cookies with the profile's store, or at once with
		 * nothing to sync. Cookies that cannot be synced in time are logged, and the page loads without them.
		 */
		const loadCarrying = (page: Page, carry: Effect.Effect<void> | undefined, load: () => void) => {
			if (carry === undefined) return load()
			runFork(
				carry.pipe(
					Effect.timeout(CARRY_COOKIES_TIMEOUT),
					Effect.catch((error) =>
						Effect.logWarning("Could not carry cookies between engines", error),
					),
					// Loaded anyway, but not over a navigation that started meanwhile (the address bar, an agent).
					Effect.ensuring(
						Effect.sync(() => {
							if (page.url() === "" && !page.isLoading()) load()
						}),
					),
				),
			)
		}

		/**
		 * With both engines in the window, the site's cookies synced with the profile's store before the tab's
		 * new page loads (`cookie-sync.ts`), so a sign-in made in either engine is there. A tab switching
		 * engine brings the site's sign-in with it: the engine it leaves wins a cookie both changed since the
		 * last sync; otherwise the engine it loads in does.
		 */
		const syncCookies = (open: OpenTab, url: string) => {
			const switching = switchingCookies.delete(open)
			if (!hybrid || !webAddress(url)) return undefined
			const to = engineOfTab(open)
			const from = to === "WebKit" ? "Chromium" : "WebKit"
			return hybrid.syncCookies(open.profile.session, url, switching ? from : to)
		}

		/** The woken tab's page has drawn: it covers its snapshot, with a background of its own. */
		const woke = (open: OpenTab, view: View) => {
			if (open.view !== view || open.waking === null) return
			open.waking = null
			view.setBackgroundColor(PAGE_BACKGROUND)
			publish()
		}

		/**
		 * Whether a link the tab opens in a new tab floats in Peek instead, as in Arc: a link from a Favorite
		 * or Pinned tab on screen to another site. A tab an agent drives opens its tabs as tabs.
		 */
		const peeks = (open: OpenTab, contents: Page, target: string) => {
			const zone = placeOf(open.id)?.zone
			return (
				(zone === "Favorite" || zone === "Pinned") &&
				open.profile === profile &&
				profile.activeTabId === open.id &&
				overlay === null &&
				!drivenOrOpenedByDriven(contents) &&
				!sameSite(contents.url(), target)
			)
		}

		/**
		 * Handles the page's events, in order, until it is destroyed or the fiber is interrupted. What a
		 * handler forks runs as the fiber's child, and stops with it.
		 */
		const watch = (contents: Page, handle: (event: PageEvent) => Effect.Effect<void>) =>
			runFork(forEachEvent(contents.events, handle, "A page's event"))

		/**
		 * Makes `view` the tab's page: the extensions learn of it, and the browser hears what it does. A
		 * woken tab's page is new; a page from Peek or a Little Arc is already loaded and keeps its history.
		 */
		const attach = (open: OpenTab, view: View) => {
			const owner = open.profile
			view.setBorderRadius(10)
			const contents = view.page
			if (hybrid) {
				if (hybrid.isChromium(view)) webKitTabs.delete(open)
				else webKitTabs.add(open)
			}
			open.view = view
			open.contents = contents
			tabOfContents.set(contents.id, open.id)
			owner.adding = open.id
			owner.session.extensions.tabAdded(contents, window)
			owner.adding = null
			// Tell the extensions which tab is still active, since `tabAdded` told them otherwise.
			const current = owner.activeTabId === null ? undefined : tabs.get(owner.activeTabId)?.view
			if (current !== undefined && current !== null && current !== view) {
				owner.session.extensions.tabSelected(current.page)
			}

			// A page from Peek or a Little Arc was visited before it was a tab's.
			if (contents.url() !== "") remember(open, contents.url(), contents.title(), false)

			contents.handle({
				// A popup with window features (OAuth sign-in, a payment sheet) stays a real window, so
				// `window.opener` keeps working; links that open a tab become one.
				openWindow: (target, disposition) => {
					if (!opensFromPage(target)) return "Deny"
					if (disposition === "NewWindow") return "Allow"
					if (disposition === "ForegroundTab" && peeks(open, contents, target)) {
						openPeek(owner, target, open.id)
						return "Deny"
					}
					const opened = openTab(owner, target, disposition !== "BackgroundTab", "Today")
					openers.set(opened.id, open.id)
					return "Deny"
				},
				// The page keeps the keyboard while its prompt shows, so Escape there dismisses the prompt.
				keyDown: (key) => {
					if (key !== "Escape") return false
					if (!Overlay.guards.PermissionPrompt(overlay) || shownTab() !== open) return false
					const request = prompts.first(open.id)
					if (request === undefined) return false
					answerPrompt(request.id, "Dismiss")
					return true
				},
				// A page's "Leave site?" (`beforeunload`).
				beforeUnload: () => {
					if (askToLeave()) return true
					// Stay: a close waiting on the page is called off.
					unloading.get(open.id)?.interruptUnsafe()
					unloading.delete(open.id)
					resting.delete(open.id)
					pendingSwitches.delete(open)
					return false
				},
			})

			const handle = (event: PageEvent): Effect.Effect<void> =>
				PageEvent.$match(event, {
					StartedLoading: () => Effect.sync(publish),
					StoppedLoading: () =>
						Effect.gen(function* () {
							woke(open, view)
							publish()
							yield* sampleEdgeSoon(open)
							// A page on screen that has loaded is kept as it shows, for the next time it wakes.
							if (isShown(open.id))
								yield* Effect.forkChild(
									Effect.sleep(SNAPSHOT_AFTER_LOAD_MS).pipe(
										Effect.andThen(
											Effect.suspend(() =>
												isShown(open.id) &&
												open.view === view &&
												!contents.isLoading()
													? takeSnapshot(open)
													: Effect.void,
											),
										),
									),
								)
						}),
					FinishedLoad: () => Effect.sync(() => woke(open, view)),
					DomReady: () =>
						Effect.forkChild(
							Effect.sleep(WAKING_AFTER_DOM_READY_MS).pipe(
								Effect.andThen(Effect.sync(() => woke(open, view))),
								Effect.andThen(Effect.suspend(() => sampleEdge(open))),
							),
						).pipe(Effect.asVoid),
					TitleChanged: ({ title, explicit }) =>
						Effect.sync(() => {
							open.title = title
							tabPersistence.cosmetic(owner)
							// A title the engine made up from the address is not the page's name.
							if (explicit) describePage(open, { url: contents.url(), title, favicon: null })
							publish()
						}),
					// Until the page names itself, a visit keeps the title and icon its URL had.
					Navigated: ({ url }) =>
						Effect.gen(function* () {
							// A woken page that has committed draws soon; one that never says so shows anyway.
							if (open.waking !== null)
								yield* Effect.forkChild(
									Effect.sleep(WAKING_DEADLINE_MS).pipe(
										Effect.andThen(Effect.sync(() => woke(open, view))),
									),
								)
							remember(open, url, "", false)
							// A new document: the last one's requests and its Allow Once go with it.
							prompts.forget(open.id)
							syncPrompt()
							// Its matches were the page it left; the find bar closes with them.
							if (finding?.tab === open.id) closeOverlay()
							// A new document starts with no media of its own: the old one's report goes, and the
							// player with it.
							open.media = null
							open.heardAt = contents.isAudible() ? performance.now() : null
							publish()
						}),
					// Within the page, the document's title is already what it is; the engine gives the URL for none.
					NavigatedInPage: ({ url, mainFrame, replace }) =>
						Effect.gen(function* () {
							const title = contents.title()
							if (mainFrame) remember(open, url, title === url ? "" : title, true, replace)
							publish()
							if (mainFrame) yield* sampleEdgeSoon(open)
						}),
					// A new document, Try Again's among them, starts with nothing wrong until it fails in turn.
					StartedNavigation: ({ mainFrame, sameDocument }) =>
						Effect.sync(() => {
							if (mainFrame && !sameDocument) setProblem(open, null)
						}),
					FrameNavigated: ({ url, mainFrame, frame }) =>
						Effect.gen(function* () {
							// A frame that asked and then went elsewhere no longer waits for an answer.
							if (!mainFrame) dropLeftFrames(open.id)
							if (
								frame !== undefined &&
								(boostFor(owner.boosts, url) !== undefined ||
									pageMods(owner.mods.views(), url).length > 0)
							)
								yield* Effect.forkChild(boostFrame(owner, frame))
						}),
					// Nothing to say of a load that was stopped, or became a download.
					LoadFailed: ({ code, description, mainFrame, aborted }) =>
						Effect.sync(() => {
							if (mainFrame && !aborted) {
								woke(open, view)
								setProblem(open, PageProblem.cases.LoadFailed.make({ code, description }))
							}
						}),
					Unresponsive: () => Effect.sync(() => askAboutHang(open, contents)),
					Responsive: () => Effect.sync(() => stopAskingAboutHang(open.id)),
					// A crashed page asks nothing any more; reloading it starts afresh.
					RendererGone: ({ crashed }) =>
						Effect.sync(() => {
							stopAskingAboutHang(open.id)
							prompts.forget(open.id)
							signIns.forget(open.id)
							syncPrompt()
							// The engine leaves a crashed page blank; the UI says so, with Reload, in its place.
							woke(open, view)
							if (crashed && !contents.isDestroyed())
								setProblem(open, PageProblem.cases.Crashed.make({}))
						}),
					AudioChanged: ({ audible }) =>
						Effect.sync(() => {
							if (audible) open.heardAt = performance.now()
							publish()
						}),
					FaviconsChanged: ({ favicons }) =>
						Effect.sync(() => {
							open.favicon = favicons[0] ?? null
							tabPersistence.cosmetic(owner)
							describePage(open, { url: contents.url(), title: "", favicon: open.favicon })
							publish()
						}),
					FoundInPage: (result) => Effect.sync(() => foundInPage(open.id, result)),
					ContextMenu: ({ request }) => Effect.sync(() => contextMenu(contents, request)),
					OpenedWindow: ({ popup }) => Effect.sync(() => windowOpeners.set(popup.id, open.id)),
					// A press in a pane focuses it, and so does the keyboard arriving there another way (Tab, an
					// extension's `focus()`), which only `Focused` hears. An agent's clicks in a tab it drives
					// come this way too, and must not move the user's focus.
					MouseDown: () =>
						Effect.sync(() => {
							if (isDriven(open.id)) return
							dismissExtensionPopup()
							focusPane(open.id)
						}),
					Focused: () => Effect.sync(() => focusPane(open.id)),
					EnteredFullScreen: () => Effect.sync(() => enterPageFullScreen(open, view)),
					LeftFullScreen: () => Effect.sync(() => leavePageFullScreen(open.id)),
					Destroyed: () =>
						Effect.sync(() => {
							stopAskingAboutHang(open.id)
							if (open.contents === contents) finishClosing(open.id)
						}),
				})
			open.watcher = watch(contents, handle)
		}

		/** A page of `owner`'s for Peek or a Little Arc, which may become a tab's (`attach`). */
		const loosePage = (owner: Profile) => {
			const view = engine.createPageView(owner.session)
			view.setBorderRadius(10)
			return view
		}

		/** Closes a page no tab has: Peek's, or a Little Arc's. */
		const closeLoosePage = (view: View) => view.page.close()

		/**
		 * Floats `url` in Peek over the tab `opener`, a Favorite or Pinned tab, whose link opened it. Escape, a
		 * press outside it or another overlay closes it; Open in Tab keeps it as a Today tab.
		 */
		const openPeek = (owner: Profile, url: string, opener: TabId) => {
			dropPeek()
			// With both engines in the window, the page opens in the engine its site does, as a tab would.
			const webKit = hybrid !== undefined && engineForAddress(url) === "WebKit"
			const view = webKit ? hybrid.createWebKit(owner.session) : engine.createPageView(owner.session)
			view.setBorderRadius(10)
			const contents = view.page
			const current = () => peek?.view === view
			contents.handle({
				// A link in Peek that opens a tab opens a real one, and that tab takes Peek's place on screen.
				openWindow: (target, disposition) => {
					if (!opensFromPage(target)) return "Deny"
					if (disposition === "NewWindow") return "Allow"
					const opened = openTab(owner, target, disposition !== "BackgroundTab", "Today")
					openers.set(opened.id, opener)
					return "Deny"
				},
				keyDown: (key) => {
					if (!current() || key !== "Escape") return false
					closeOverlay()
					return true
				},
			})
			const watcher = watch(contents, (event) =>
				Effect.sync(() =>
					Match.value(event).pipe(
						Match.tags({
							StartedLoading: publish,
							StoppedLoading: publish,
							TitleChanged: publish,
							Navigated: publish,
							NavigatedInPage: publish,
							OpenedWindow: ({ popup }) => void windowOpeners.set(popup.id, opener),
							ContextMenu: ({ request }) => {
								if (current()) contextMenu(contents, request, owner)
							},
							// A crashed page would leave the card blank: it becomes a tab, which says so in its
							// place, with Reload, as a tab's crash does.
							RendererGone: ({ crashed }) => {
								if (!crashed || !current()) return
								const open = peekToTab()
								if (open !== undefined) setProblem(open, PageProblem.cases.Crashed.make({}))
							},
							// The page closed itself (`window.close()`): its view must not stay over the tab.
							Destroyed: () => {
								if (!current()) return
								peek = null
								views.detach(view)
								closeIfShowing("Peek")
							},
						}),
						Match.orElse(() => undefined),
					),
				),
			)
			peek = { owner, view, opener, watcher }
			openOverlay(Overlay.cases.Peek.make({}), false)
			contents.focus()
			// Its site's cookies synced with the profile's store first, as a tab's are when it opens.
			const carry =
				hybrid && webAddress(url)
					? hybrid.syncCookies(owner.session, url, webKit ? "WebKit" : "Chromium")
					: undefined
			loadCarrying(contents, carry, () => {
				if (current() && !contents.isDestroyed()) contents.load(url)
			})
		}

		/** Takes Peek's page away and closes it. */
		const dropPeek = () => {
			if (peek === null) return
			const { view, watcher } = peek
			peek = null
			watcher.interruptUnsafe()
			views.detach(view)
			closeLoosePage(view)
		}

		/**
		 * Docks the extension's side panel, showing `url`, beside `owner`'s tabs, in place of any other
		 * extension's: a profile has one open at a time, as a Chrome window does. One already open goes to
		 * `url` if it shows another page.
		 */
		const openSidePanel = (owner: Profile, extension: string, url: string) => {
			if (tearingDown() || !profiles.includes(owner) || !owner.session.extensions.has(extension)) return
			const open = sidePanels.get(owner)
			if (open?.extension === extension) {
				if (open.view.page.url() !== url) open.view.page.load(url)
				if (owner === profile && overlay === null && fullScreenTab === null) open.view.page.focus()
				return
			}
			closeSidePanel(owner)
			const view = engine.createPageView(owner.session)
			view.setBorderRadius(10)
			const contents = view.page
			const current = () => sidePanels.get(owner)?.view === view
			contents.handle({
				// Keep the extension's header over its own pages only.
				navigate: (target) => {
					if (target.startsWith(`chrome-extension://${extension}/`)) return "Allow"
					if (current() && isWebLink(target)) openTab(owner, target, owner === profile, "Today")
					return "Deny"
				},
				// A link in the panel that opens a tab opens one in its profile, as a link in a popup does.
				openWindow: (target, disposition) => {
					if (!opensFromPage(target)) return "Deny"
					if (disposition === "NewWindow") return "Allow"
					openTab(owner, target, disposition !== "BackgroundTab", "Today")
					return "Deny"
				},
			})
			const watcher = watch(contents, (event) =>
				Effect.sync(() =>
					Match.value(event).pipe(
						Match.tags({
							ContextMenu: ({ request }) => {
								if (current()) contextMenu(contents, request, owner)
							},
							// The page closed itself (`window.close()`), as a panel's close button may do.
							Destroyed: () => {
								if (current()) closeSidePanel(owner)
							},
						}),
						Match.orElse(() => undefined),
					),
				),
			)
			const extensions = owner.session.extensions
			const icon = extensions.icon(extension, 32)
			sidePanels.set(owner, {
				extension,
				name: extensions.list().find(({ id }) => id === extension)?.name ?? extension,
				icon:
					icon === undefined ? "" : `data:image/png;base64,${Buffer.from(icon).toString("base64")}`,
				view,
				watcher,
			})
			contents.load(url)
			if (owner !== profile) return

			layout()
			publish()
			if (overlay === null && fullScreenTab === null) contents.focus()
		}

		/** Takes `owner`'s side panel away and closes its page; the tabs take its room back. */
		const closeSidePanel = (owner: Profile) => {
			const open = sidePanels.get(owner)
			if (open === undefined) return
			sidePanels.delete(owner)
			open.watcher.interruptUnsafe()
			views.detach(open.view)
			if (!open.view.page.isDestroyed()) closeLoosePage(open.view)
			if (owner !== profile || tearingDown()) return
			layout()
			publish()
		}

		/** What an extension of `owner`'s asks of its side panel (`chrome.sidePanel`, its toolbar button). */
		const answerSidePanel = (owner: Profile, request: SidePanelRequest) =>
			Match.value(request).pipe(
				Match.tagsExhaustive({
					Toggle: ({ extension, url }) =>
						sidePanels.get(owner)?.extension === extension
							? closeSidePanel(owner)
							: openSidePanel(owner, extension, url),
					Open: ({ extension, url }) => openSidePanel(owner, extension, url),
					Navigate: ({ extension, url }) => {
						const open = sidePanels.get(owner)
						if (open?.extension === extension && open.view.page.url() !== url)
							open.view.page.load(url)
					},
					Close: ({ extension }) => {
						if (sidePanels.get(owner)?.extension === extension) closeSidePanel(owner)
					},
				}),
			)

		/** Its header's close button: closes the side panel on screen. */
		const closeShownSidePanel = () => closeSidePanel(profile)

		/** Makes the page in Peek a Today tab, as it is, history and all, and goes to it. */
		const peekToTab = (): OpenTab | undefined => {
			if (peek === null || peek.view.page.isDestroyed()) return undefined
			const { owner, view, opener, watcher } = peek
			// No longer Peek's: closing the overlay leaves it open, and the tab hears its page from now on.
			peek = null
			watcher.interruptUnsafe()
			const contents = view.page
			const open = addTab(owner, "Today", { url: contents.url(), title: contents.title() })
			openers.set(open.id, opener)
			attach(open, view)
			closeOverlay()
			select(open.id)
			return open
		}

		/** Open in Tab: keeps the page in Peek as a Today tab. */
		const openPeekInTab = () => void peekToTab()

		/** The Little Arc whose window has the keyboard, if one does. */
		const focusedLittleArc = () => {
			const focused = windowHost.focusedWindow()
			return [...littleArcs.values()].find((little) => little.window === focused)
		}

		/**
		 * Opens a link from another app in a Little Arc, as Arc does: a small window of its own, in the
		 * profile on screen, with a toolbar to go back, copy the link, or move the page into the main window.
		 */
		const openLittleArc = (url: string) => {
			if (tearingDown()) return
			lastLittleArcId += 1
			const id = LittleArcId.make(String(lastLittleArcId))
			// A link from another app is not private: it opens in the profile shown before the Private one.
			const owner = publicProfile()
			const littleWindow = windowHost.createWindow({
				role: "little",
				shortcuts: shortcutsFor("little"),
				size: { width: LITTLE_ARC_WIDTH, height: LITTLE_ARC_HEIGHT },
				minimumSize: { width: 420, height: 320 },
				center: true,
				// The green button zooms rather than going full screen: made big, it becomes a tab (below).
				fullScreenable: false,
				buttons: { x: 14, y: 13 },
			})
			// The toolbar is the whole window, under the page: its colour frames the page as the sidebar's does.
			const toolbar = uiHost.createUiView("little")
			const view = loosePage(owner)
			view.setBorderRadius(8)
			littleWindow.addView(toolbar)
			littleWindow.addView(view)
			const little: LittleArcWindow = {
				id,
				owner,
				window: littleWindow,
				toolbar,
				view,
				favicon: null,
				toast: null,
				toastWait: undefined,
			}
			littleArcs.set(id, little)
			const current = () => littleArcs.get(id) === little
			const place = () => {
				const { width, height } = littleWindow.contentSize()
				toolbar.setBounds({ x: 0, y: 0, width, height })
				// Moved into the main window, the page is laid out there: the window may still be zooming.
				// Growing into it, the page is laid out by the growth.
				if (current() && little.growth === undefined)
					view.setBounds(littleArcPageBounds(width, height, LITTLE_ARC_TOOLBAR_HEIGHT))
			}
			place()
			littleWindow.onResize(place)
			runFork(
				forEachEvent(
					littleWindow.events,
					(event) =>
						Effect.sync(() =>
							Match.value(event).pipe(
								Match.tags({
									// As in Arc, a Little Arc made big (the green button, or a double-click on its title
									// bar) is wanted as a tab: its page moves into the main window. macOS says so from
									// inside the resize, so the window is closed once that has returned.
									Maximized: () =>
										void setImmediate(() => {
											if (current() && !tearingDown()) openLittleArcInWindow(id)
										}),
									Closed: () => {
										little.toastWait?.interruptUnsafe()
										clearInterval(little.growth)
										// Moved into the main window, the page lives on as a tab; only the toolbar goes.
										if (current()) {
											littleArcs.delete(id)
											closeLoosePage(view)
										}
										toolbar.page.close()
										publish()
									},
								}),
								Match.orElse(() => undefined),
							),
						),
					"A Little Arc's window event",
				),
			)

			const contents = view.page
			// A link that opens a tab opens it in the main window, as Arc's Little Arc does.
			contents.handle({
				openWindow: (target, disposition) => {
					if (!opensFromPage(target)) return "Deny"
					if (disposition === "NewWindow") return "Allow"
					const activate = disposition !== "BackgroundTab"
					openTab(owner, target, activate, "Today")
					if (activate) window.focus()
					return "Deny"
				},
			})
			// Moved into the main window, the page is the tab's to hear (`attach`).
			const watcher = watch(contents, (event) =>
				Effect.sync(() => {
					if (!current()) return
					Match.value(event).pipe(
						Match.tags({
							StartedLoading: publish,
							StoppedLoading: publish,
							TitleChanged: publish,
							Navigated: publish,
							NavigatedInPage: publish,
							FaviconsChanged: ({ favicons }) => {
								little.favicon = favicons[0] ?? null
								publish()
							},
							ContextMenu: ({ request }) => contextMenu(contents, request, owner),
							Destroyed: () => {
								if (!littleWindow.isDestroyed()) littleWindow.close()
							},
						}),
						Match.orElse(() => undefined),
					)
				}),
			)
			little.watcher = watcher

			uiHost.loadUi(toolbar, littleArcQuery(id))
			contents.load(url)
			// Like the main window, it stays out of sight for agents' `hidden` and `background` launches.
			showIn(littleWindow)
			contents.focus()
			publish()
		}

		/**
		 * Moves a Little Arc's page into the main window as a Today tab, as it is. As in Arc, the Little Arc
		 * first grows over the main window, its page into the place the tab takes there, so the page shows
		 * all the way and is already laid out at its new size when it moves. With nothing to grow into (the
		 * main window hidden, minimized or in a full screen Space of its own), or Reduce Motion on, it moves
		 * at once.
		 */
		const openLittleArcInWindow = (id: LittleArcId) => {
			const little = littleArcs.get(id)
			if (little === undefined || little.growth !== undefined || little.view.page.isDestroyed()) return
			if (
				desktop.prefersReducedMotion() ||
				!window.isVisible() ||
				window.isMinimized() ||
				window.isFullScreen()
			)
				return moveLittleArcIntoWindow(little)
			const from = little.window.contentBounds()
			const start = performance.now()
			const growth = setInterval(() => {
				// Closed meanwhile (`Closed` stops it too), or the browser is going.
				if (tearingDown() || littleArcs.get(id) !== little || little.view.page.isDestroyed()) {
					clearInterval(growth)
					return
				}
				const progress = Math.min(1, (performance.now() - start) / LITTLE_ARC_GROW_MS)
				// The main window is read each frame, and so is the tab's left edge: the sidebar may be sliding.
				const { window: bounds, page } = littleArcGrowth(
					from,
					window.contentBounds(),
					LITTLE_ARC_TOOLBAR_HEIGHT,
					tabLeft,
					pageTopOf(prefs.addressBar),
					sidebarEasing(progress),
				)
				little.window.setContentBounds(bounds)
				little.view.setBounds(page)
				if (progress < 1) return
				clearInterval(growth)
				moveLittleArcIntoWindow(little)
			}, 1000 / 120)
			little.growth = growth
		}

		/**
		 * Makes a Little Arc's page a Today tab in the main window and closes the Little Arc. The main window
		 * comes forward with the page on screen before the Little Arc goes, so nothing blank shows between.
		 */
		const moveLittleArcIntoWindow = (little: LittleArcWindow) => {
			if (littleArcs.get(little.id) !== little || little.view.page.isDestroyed()) return
			littleArcs.delete(little.id)
			little.watcher?.interruptUnsafe()
			little.window.removeView(little.view)
			const contents = little.view.page
			const open = addTab(little.owner, "Today", {
				url: contents.url(),
				title: contents.title(),
				favicon: little.favicon,
			})
			attach(open, little.view)
			select(open.id)
			window.show()
			window.focus()
			little.window.close()
		}

		/** Says what was done in a Little Arc, in its toolbar, for as long as the main window's toast shows. */
		const showLittleArcToast = (little: LittleArcWindow, kind: ToastKind) => {
			lastToastId += 1
			little.toast = { id: lastToastId, kind }
			publish()
			// A later toast keeps its own time.
			little.toastWait?.interruptUnsafe()
			little.toastWait = runFork(
				Effect.sleep(TOAST_MS).pipe(
					Effect.andThen(
						Effect.sync(() => {
							little.toastWait = undefined
							little.toast = null
							publish()
						}),
					),
				),
			)
		}

		/** Copies a Little Arc's address, and says so. */
		const copyLittleArcUrl = (little: LittleArcWindow, kind: "CopiedUrl" | "CopiedMarkdownUrl") => {
			const contents = little.view.page
			if (contents.isDestroyed()) return
			desktop.writeText(
				kind === "CopiedUrl" ? contents.url() : markdownLink(contents.title(), contents.url()),
			)
			showLittleArcToast(little, kind)
		}

		const navigateLittleArc = (id: LittleArcId, navigation: LittleArcNavigation) => {
			const contents = littleArcs.get(id)?.view.page
			if (contents === undefined || contents.isDestroyed()) return
			Match.value(navigation).pipe(
				Match.when("Back", () => contents.goBack()),
				Match.when("Forward", () => contents.goForward()),
				Match.when("Reload", () => contents.reload()),
				Match.exhaustive,
			)
		}

		/** What a shortcut does to a page that is not a tab's; `closePage` is what closing it means there. */
		const runPageAction = (contents: Page, id: PageAction, closePage: () => void, owner = profile) => {
			if (contents.isDestroyed()) return
			Match.value(id).pipe(
				Match.when("CloseTab", closePage),
				Match.when("CopyUrl", () => desktop.writeText(contents.url())),
				Match.when("CopyMarkdownUrl", () =>
					desktop.writeText(markdownLink(contents.title(), contents.url())),
				),
				Match.when("Reload", () => contents.reload()),
				Match.when("ReloadWithoutCache", () => contents.reloadIgnoringCache()),
				Match.when("ClearCacheAndReload", () => clearCache(owner, contents)),
				Match.when("GoBack", () => {
					if (contents.canGoBack()) contents.goBack()
				}),
				Match.when("GoForward", () => {
					if (contents.canGoForward()) contents.goForward()
				}),
				Match.when("ZoomIn", () => zoomSite("In", contents)),
				Match.when("ZoomOut", () => zoomSite("Out", contents)),
				Match.when("ActualSize", () => zoomSite("Reset", contents)),
				Match.when("Print", () => contents.print()),
				Match.when("OpenDevTools", () => contents.openDevTools()),
				Match.exhaustive,
			)
		}

		/**
		 * Empties the HTTP cache of `owner`, its cookies and storage kept, then reloads `reload` past what
		 * is left of it: the palette's Clear Cache and Clear Cache and Hard Reload.
		 */
		const clearCache = (owner: Profile, reload: Page | undefined) => {
			void runFork(
				owner.session.clearCache.pipe(
					Effect.andThen(
						Effect.sync(() => {
							if (reload === undefined) showToast("ClearedCache")
							else reload.reloadIgnoringCache()
						}),
					),
					Effect.catch((error) => Effect.logWarning("Could not clear the cache", error)),
					Effect.withSpan("Browser.clearCache"),
				),
			)
		}

		/**
		 * Asks the system to make Bark the default browser, for http and https links. macOS asks the user to
		 * confirm and Windows has them pick Bark in Settings, so whether it is is asked again when the window
		 * has the focus back.
		 */
		const makeDefaultBrowser = () =>
			void runFork(desktop.makeDefaultBrowser.pipe(Effect.andThen(Effect.sync(refreshDefaultBrowser))))

		const refreshDefaultBrowser = () =>
			void runFork(
				desktop.isDefaultBrowser.pipe(
					Effect.map((now) => {
						if (now === defaultBrowser) return
						defaultBrowser = now
						publish()
					}),
				),
			)

		/** Closes the tab's page, if it has one, and forgets it; the tab itself is the caller's. */
		const closePage = (open: OpenTab) => {
			const { view, contents, watcher } = open
			if (view === null || contents === null) return
			open.view = null
			open.contents = null
			open.watcher = null
			open.heardAt = null
			open.media = null
			open.waking = null
			// What still waited on the page (a frame's document, to boost it) stops with its events.
			watcher?.interruptUnsafe()
			tabOfContents.delete(contents.id)
			// Its page is gone, and with it what the page asked for and was allowed once.
			prompts.forget(open.id)
			open.problem = null
			signIns.forget(open.id)
			leavePageFullScreen(open.id)
			autoPictured.delete(open.id)
			views.detach(view)
			if (!contents.isDestroyed()) {
				open.profile.session.extensions.tabRemoved(contents)
				contents.close()
			}
		}

		/** Swap only the page. Opaque frame state belongs to the old engine. */
		const switchPage = (open: OpenTab, url: string) => {
			if (unloading.has(open.id)) return
			const history = switchedHistory(historyOf(open), url)
			// Only a page already on the site has the fresher sign-in to carry over the other engine's.
			const carriesSignIn = sameSite(urlOf(open), url)
			const swap = () => {
				if (finding?.tab === open.id) stopFinding()
				closePage(open)
				if (!webKitTabs.delete(open)) webKitTabs.add(open)
				if (carriesSignIn) switchingCookies.add(open)
				open.url = url
				open.committed = null
				open.history = history
				if (isShown(open.id)) select(open.id)
				else wake(open)
			}
			// Give Chromium pages their usual chance to cancel navigation with beforeunload.
			if (usesChromium(open) && live(open)) {
				pendingSwitches.set(open, swap)
				closeAsking(open.id, false)
			} else swap()
		}

		/** Puts the tab to sleep: its page closes, and it keeps its place, URL, title, icon and history. */
		const sleep = (open: OpenTab) => {
			const contents = live(open)
			if (contents === undefined) return
			open.url = urlOf(open)
			open.title = titleOf(open)
			open.history = historyOf(open)
			tabPersistence.changed(open.profile)
			closePage(open)
		}

		/** A page in use is spared by both automatic sleep and the Archive. */
		const inUse = (open: OpenTab, page: Page) =>
			isDriven(open.id) ||
			unloading.has(open.id) ||
			open.media?.playing === true ||
			page.isAudible() ||
			page.isDevToolsOpen() ||
			Option.exists(page.devTools, (client) => client.isAttached()) ||
			// Prefer the host's live PiP signal. The auto-return flag can outlast a closed player.
			(page.isInUse?.() ?? autoPictured.has(open.id))

		const manageTabs = () => {
			if (tearingDown()) return
			const current = new Set(profiles.flatMap(shownIdsOf))
			const pages = [...tabs.values()].flatMap((open) => {
				const page = live(open)
				return page ? [{ open, page, pid: page.processId?.() }] : []
			})
			// Pages of one site can share a renderer: each is given an even share of its process's memory.
			const held = desktop.processMemory?.() ?? new Map<number, number>()
			const sharing = new Map<number, number>()
			for (const { pid } of pages) if (pid !== undefined) sharing.set(pid, (sharing.get(pid) ?? 0) + 1)
			const shareOf = (pid: number | undefined) => {
				const bytes = pid === undefined ? undefined : held.get(pid)
				return bytes === undefined || pid === undefined ? undefined : bytes / (sharing.get(pid) ?? 1)
			}
			const candidates: Array<LifecycleTab> = pages.map(({ open, page, pid }) => {
				const active = current.has(open.id) || isDriven(open.id)
				return {
					id: open.id,
					state: active ? "Active" : page.freezing?.isFrozen() ? "Frozen" : "Background",
					lastShown: open.lastShown,
					busy: !active && (open.waking !== null || page.isLoading() || inUse(open, page)),
					canFreeze: page.freezing !== undefined,
					memory: shareOf(pid),
				}
			})
			const plan = planTabLifecycle(
				candidates,
				clock.currentTimeMillisUnsafe(),
				desktop.memory?.(),
				prefs.memorySaver,
			)
			for (const id of plan.resume) tabs.get(id)?.contents?.freezing?.resume()
			for (const id of plan.freeze) tabs.get(id)?.contents?.freezing?.freeze()
			for (const id of plan.sleep) {
				const open = tabs.get(id)
				if (open) sleep(open)
			}
			if (plan.sleep.length > 0) publish()
		}

		/** What the Archive keeps of a tab: where it was, and the title and icon it showed. */
		const archivingOf = (open: OpenTab): ArchivingTab => ({
			url: urlOf(open),
			title: titleOf(open),
			favicon: open.favicon,
		})

		/** Puts the tabs in their profile's Archive and closes them; `reopenable` as `close` has it. */
		const archive = (
			owner: Profile,
			ids: ReadonlyArray<TabId>,
			reason: ArchiveReason,
			reopenable: boolean,
		) => {
			const leaving = ids.flatMap((id) => {
				const open = tabs.get(id)
				return open === undefined ? [] : [archivingOf(open)]
			})
			for (const id of ids) close(id, reopenable)
			// The Private profile has no Archive: its tabs are let go.
			if (!owner.private)
				void runFork(archiveStore.add(owner.id, leaving, reason).pipe(Effect.andThen(publishState)))
		}

		/** The Archive keeps its own deadline, including time a Today tab spent asleep. */
		const archiveIdleTabs = () => {
			if (tearingDown()) return
			const now = clock.currentTimeMillisUnsafe()
			const shown = new Set(profiles.flatMap(shownIdsOf))
			for (const owner of profiles) {
				const { after } = archiveStore.of(owner.id)
				const idle = owner.order.flatMap(({ id, zone }) => {
					const open = tabs.get(id)
					if (open === undefined) return []
					const contents = live(open)
					const busy = contents !== undefined && inUse(open, contents)
					const current = shown.has(id)
					return archivable({ zone, current, busy, lastShown: open.lastShown }, after, now)
						? [id]
						: []
				})
				// The user did not close them, so ⇧⌘T leaves them be.
				if (idle.length > 0) archive(owner, idle, "Archived", false)
			}
		}

		/** What Bark runs on, for a bug report: never a page, a profile's name or anything typed. */
		const feedbackDiagnostics = (): FeedbackDiagnostics => ({
			version: desktop.version,
			platform: desktop.platform,
			arch: process.arch,
			osVersion: release(),
			engine: engine.version,
			runtime: Object.fromEntries(
				Object.entries(engine.runtimeVersions ?? {}).slice(0, MAX_RUNTIME_VERSIONS),
			),
			extensions: profile.session.extensions.list().length,
			profiles: profiles.filter((each) => !each.private).length,
		})

		/**
		 * Sends the feedback sheet's report. The sheet shows it sending, and closes once it has gone, with a
		 * toast; one that did not go leaves the sheet open, with what was written, to try again.
		 */
		const submitFeedback = (submitted: {
			readonly kind: FeedbackKind
			readonly title: string
			readonly details: string
			readonly screenshot: boolean
			readonly diagnostics: boolean
		}) => {
			const title = submitted.title.trim().slice(0, MAX_FEEDBACK_TITLE)
			if (!Overlay.guards.Feedback(overlay) || overlay.sending || title === "") return
			// A later sheet can have the same tag, even another submission in flight.
			const submission = Overlay.cases.Feedback.make({ sending: true, failed: false })
			overlay = submission
			publish()
			const bug = submitted.kind === "Bug"
			// The tab under the sheet, as the user saw it while they wrote.
			const contents = bug && submitted.screenshot ? active() : undefined
			const send = Effect.gen(function* () {
				const picture =
					contents === undefined
						? Option.none<Uint8Array>()
						: yield* contents
								.snapshot(FEEDBACK_SCREENSHOT_WIDTH)
								.pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()))
				return yield* feedback.send({
					kind: submitted.kind,
					title,
					details: submitted.details.trim().slice(0, MAX_FEEDBACK_DETAILS),
					diagnostics: bug && submitted.diagnostics ? feedbackDiagnostics() : null,
					screenshot: Option.match(picture, {
						onNone: () => null,
						onSome: (jpeg) => Buffer.from(jpeg).toString("base64"),
					}),
				})
			}).pipe(
				Effect.match({
					onSuccess: () => {
						if (overlay === submission) closeOverlay()
						showToast("SentFeedback")
					},
					onFailure: () => {
						if (overlay !== submission) return
						overlay = Overlay.cases.Feedback.make({ sending: false, failed: true })
						publish()
					},
				}),
				Effect.withSpan("Browser.submitFeedback"),
			)
			void runFork(send)
		}

		/** Opens the archived tab again as a Today tab of the active profile, and takes it out of the Archive. */
		const restoreArchived = (id: ArchivedTabId) => {
			const owner = profile
			closeIfShowing("Archive")
			// Taken out of the Archive only when it can be opened: the window may be closing.
			if (tearingDown()) return
			void runFork(
				archiveStore.take(owner.id, id).pipe(
					Effect.map(
						Option.match({
							onNone: publish,
							onSome: ({ url, title, favicon }) => {
								if (tearingDown() || !profiles.includes(owner)) return
								select(addTab(owner, "Today", { url, title, favicon }).id)
							},
						}),
					),
				),
			)
		}

		const setArchiveAfter = (after: ArchiveAfter) =>
			void runFork(archiveStore.setAfter(profile.id, after).pipe(Effect.andThen(publishState)))

		/** Opens the sheet that imports from Arc and reads Arc into it, or shows the import that is running. */
		const openArcImport = () => {
			openOverlay(Overlay.cases.ArcImport.make({}))
			arcImport.rescan()
		}

		/** Opens the sheet that imports from Chrome and its kind and looks for them, or shows the running import. */
		const openChromiumImport = () => {
			openOverlay(Overlay.cases.ChromiumImport.make({}))
			chromiumImport.rescan()
		}

		/**
		 * Plays the intro. With `onboarding` it goes on into the first launch's steps, which offer what Arc
		 * and Chrome and its kind have, so they are read while the mark is built.
		 */
		const playIntro = (onboarding: boolean) => {
			openOverlay(Overlay.cases.Intro.make({ onboarding }))
			if (onboarding) {
				arcImport.rescan()
				chromiumImport.rescan()
			}
		}

		/**
		 * Brings over what the user chose of a profile of Chrome or its kind: its bookmarks as Pinned tabs,
		 * asleep, in the browser's folder (`placeBookmarks`), skipping addresses the profile has a tab on,
		 * then its history, joined to the profile's own. Importing again adds only what is new. Each part
		 * that fails is a problem the sheet lists; the other still comes over.
		 */
		const importFromChromium = (selection: ChromiumSelection) => {
			const scanned = chromiumImport.progress()
			if (!Predicate.isTagged(scanned, "Ready") || chromiumImport.importing() || profile.private) return
			const source = scanned.profiles.find(({ id }) => id === selection.profileId)
			if (source === undefined) return
			// Everything goes to the profile on screen now, even if another is switched to meanwhile.
			const target = profile
			const progress = (step: ChromiumImportStep) =>
				chromiumImport.setProgress(ChromiumImport.cases.Importing.make({ step }))
			const present = () => !tearingDown() && profiles.includes(target)
			const program = Effect.gen(function* () {
				const problems: Array<string> = []
				let pinned = 0
				let skipped = 0
				let history = 0
				if (selection.bookmarks && source.bookmarks > 0) {
					progress("Bookmarks")
					const bookmarks = yield* chromium.readBookmarks(source.id).pipe(
						Effect.catchTag("ChromiumImportProblem", ({ message }) => {
							problems.push(message)
							return Effect.succeed([])
						}),
					)
					if (present()) {
						const plan = bookmarksPlan(
							bookmarks,
							new Set([...tabs.values()].filter((open) => open.profile === target).map(urlOf)),
						)
						const placed = plan.add.map((bookmark) => ({
							tab: addSleepingTab(target, "Pinned", bookmark),
							folders: bookmark.folders,
						}))
						target.dispatch({
							_tag: "SetPinned",
							tree: placeBookmarks(target.pinnedTree, placed, () =>
								FolderId.make(randomUUID()),
							),
						})
						pinned = plan.add.length
						skipped = plan.skipped
					}
				}
				if (selection.history && source.history) {
					progress("History")
					const imported = yield* chromium.readHistory(source.id).pipe(
						Effect.catchTag("ChromiumImportProblem", ({ message }) => {
							problems.push(message)
							return Effect.succeed([])
						}),
					)
					if (present()) {
						yield* Effect.try(() => {
							if (!target.journal) throw Error("Unavailable history")
							history = target.journal.importVisits(imported)
							changeHistory(target, target.journal.recent(target.history))
						}).pipe(
							Effect.catch(() =>
								Effect.sync(() => {
									problems.push("Could not save the browsing history.")
								}),
							),
						)
					}
				}
				chromiumImport.setProgress(
					ChromiumImport.cases.Done.make({
						browser: source.browser,
						pinned,
						skipped,
						history,
						problems,
					}),
				)
			}).pipe(Effect.withSpan("Browser.importFromChromium"))
			chromiumImport.run(program)
		}

		/**
		 * Brings over what the user chose from Arc, in this order: a profile for each chosen space that has
		 * none (`spaceHomes`), in its name, emoji and Arc theme; the cookies, into each profile a space goes
		 * to, so the tabs open signed in; the extensions, from the Web Store, into each of them; then Arc's
		 * Favorites by Arc profile and each space's pinned tabs as Pinned of its own
		 * profile, in the background, skipping what each already has. Each part that fails is a problem the
		 * sheet lists; the rest still comes over.
		 */
		const importFromArc = (selection: ArcSelection) => {
			const scanned = arcImport.progress()
			if (!Predicate.isTagged(scanned, "Ready") || arcImport.importing() || profile.private) return
			const library: ArcLibrary = scanned.library
			// Remember the profile on screen when import started, even if it changes meanwhile.
			const target = profile
			const chosen = library.spaces.filter(
				(space) =>
					selection.spaceIds.includes(space.id) && arcSpaceHasTabs(space, selection.favorites),
			)
			const homes = spaceHomes(
				chosen,
				profiles.filter((each) => !each.private),
				target,
			)
			const newSpaces = chosen.filter((space) => homes.get(space.id) === null)
			const made = new Map<string, Profile>()
			const homeOf = (spaceId: string): Profile => homes.get(spaceId) ?? made.get(spaceId) ?? target
			const withCookies = selection.cookies && library.cookies !== null
			const extensionsChosen = library.extensions.filter(({ id }) =>
				selection.extensionIds.includes(id),
			)
			// Arc's sign-ins and extensions still come from Default. Sharing Favorites must not
			// add the profiles created for Favorites-only spaces to those destinations.
			const withPins = chosen.filter((space) => space.pinned.length > 0)
			const usesTarget =
				withPins.length === 0 ||
				(selection.favorites &&
					library.favorites.length > 0 &&
					!chosen.some((space) => space.favoriteIds !== undefined))
			const existingHomes = [
				...new Set([
					...(usesTarget ? [target] : []),
					...withPins.flatMap((space) => homes.get(space.id) ?? []),
				]),
			]
			const total =
				(withCookies ? 1 : 0) +
				existingHomes.reduce(
					(count, owner) =>
						count + extensionsChosen.filter(({ id }) => !owner.session.extensions.has(id)).length,
					0,
				) +
				withPins.filter((space) => homes.get(space.id) === null).length * extensionsChosen.length +
				1
			let finished = 0
			const progress = (step: ArcImportStep) =>
				arcImport.setProgress(ArcImport.cases.Importing.make({ step, finished, total }))
			const program = Effect.gen(function* () {
				const problems: Array<string> = []
				if (newSpaces.length > 0) {
					// A new profile wears its space's theme when Arc's file has one, and the next preset when not.
					const sidebar = yield* arc.sidebarFile
					const found = Option.isSome(sidebar)
						? yield* arcThemesIn(sidebar.value).pipe(Effect.orElseSucceed(() => Option.none()))
						: Option.none()
					const wanted = new Set(newSpaces.map((space) => arcThemeId(space.id)))
					const spaceThemes = Option.getOrElse(found, () => []).filter(({ id }) => wanted.has(id))
					// The Private profile's theme is never kept, so its themes are not changed for it.
					const themed = target.private ? [] : spaceThemes
					if (themed.length > 0) {
						themes = addThemes(themes, themed)
						saveThemes()
					}
					const themedIds = new Set(themed.map(({ id }) => id))
					for (const space of newSpaces) {
						if (tearingDown()) break
						const { owner, ready } = yield* Effect.suspend(() =>
							startProfile({
								id: ProfileId.make(randomUUID()),
								name: space.title,
								themeId: themedIds.has(arcThemeId(space.id))
									? arcThemeId(space.id)
									: nextProfileTheme(profiles.map((each) => each.themeId)),
								icon:
									space.icon === null
										? nextProfileIcon(profiles.map((each) => each.icon))
										: ProfileIcon.cases.Emoji.make({ emoji: space.icon }),
							}),
						).pipe(profileStarts.withPermit)
						// Its extensions host must be up before extensions are installed into it.
						yield* Effect.ignore(ready)
						made.set(space.id, owner)
					}
					saveProfiles()
					publish()
				}
				const homesNow = [
					...new Set([
						...(usesTarget ? [target] : []),
						...withPins.map((space) => homeOf(space.id)),
					]),
				]
				let cookies = 0
				if (withCookies) {
					progress("Cookies")
					cookies = yield* arc.importCookies(homesNow.map((owner) => owner.session.setCookie)).pipe(
						Effect.catchTag("ArcImportProblem", ({ message }) => {
							problems.push(message)
							return Effect.succeed(0)
						}),
					)
					finished += 1
				}
				const installed = new Set<string>()
				const failed = new Set<string>()
				for (const owner of homesNow) {
					if (tearingDown()) break
					for (const { id, name } of extensionsChosen) {
						if (tearingDown()) break
						if (owner.session.extensions.has(id)) continue
						progress("Extensions")
						const ok = yield* owner.session.extensions.install(id).pipe(
							Effect.as(true),
							Effect.orElseSucceed(() => false),
						)
						if (ok) installed.add(id)
						else if (!failed.has(id)) {
							failed.add(id)
							problems.push(`${name} couldn't be installed from the Chrome Web Store.`)
						}
						finished += 1
					}
				}
				progress("Tabs")
				// Each profile's URLs, once: a space that goes where the Favorites or another space go
				// skips what they brought too.
				const taken = new Map<Profile, Set<string>>()
				const takenOf = (owner: Profile) => {
					const known = taken.get(owner)
					if (known !== undefined) return known
					const urls = new Set(
						[...tabs.values()].filter((open) => open.profile === owner).map(urlOf),
					)
					taken.set(owner, urls)
					return urls
				}
				const plan = importPlan(library, selection, (spaceId) =>
					takenOf(spaceId === null ? target : homeOf(spaceId)),
				)
				let favorites = 0
				let pinned = 0
				// The window closing, or a profile deleted, while the cookies and extensions came over leaves
				// nowhere to add its tabs.
				if (!tearingDown()) {
					if (profiles.includes(target)) {
						for (const item of plan.favorites) addSleepingTab(target, "Favorite", item)
						favorites = plan.favorites.length
					}
					// Arc's folders come over as folders, each made when its first tab comes.
					const folders = new Map<string, FolderId>()
					for (const { space, favorites: shared, pinned: items } of plan.spaces) {
						const owner = homeOf(space.id)
						if (!profiles.includes(owner)) continue
						for (const item of shared) addSleepingTab(owner, "Favorite", item)
						favorites += shared.length
						for (const item of items) {
							const tab = addSleepingTab(owner, "Pinned", item)
							owner.dispatch({
								_tag: "SetPinned",
								tree: placeInPath(owner.pinnedTree, tab, item.folders, folders, () =>
									FolderId.make(randomUUID()),
								),
							})
						}
						pinned += items.length
					}
				}
				arcImport.setProgress(
					ArcImport.cases.Done.make({
						favorites,
						pinned,
						profiles: made.size,
						skipped: plan.skipped,
						cookies,
						extensions: installed.size,
						problems,
					}),
				)
			})
			arcImport.run(program)
		}

		const showVisits = (command: Extract<ShellCommand, { _tag: "QueryVisits" | "ForgetVisit" }>) => {
			if (!Overlay.guards.History(overlay) || profile.private || command.profile !== profile.id) return
			const { request, filter } = command
			const journal = profile.journal
			let page: VisitPage
			try {
				if (!journal) throw Error("History unavailable")
				if (command._tag === "ForgetVisit") {
					journal.remove(command.id)
					profile.history = journal.recent(profile.history)
					if (!tabPersistence.flushHistory(profile))
						throw Error("Could not clear the history cache")
				}
				page = { profile: profile.id, request, failed: false, ...journal.page(filter) }
			} catch {
				page = { profile: profile.id, request, failed: true, rows: [], total: 0, offset: 0 }
			}
			overlayView.page.send(Channel.visitPage, encodeVisitPage(page))
		}
		const run = (command: ShellCommand) =>
			ShellCommand.match(command, {
				QueryVisits: showVisits,
				ForgetVisit: showVisits,
				OpenTab: ({ input }) => {
					closeIfShowing("History")
					if (openedSettingsPage(input)) return
					const url = resolve(input)
					if (!routeToChromium(url)) openTab(profile, url, true, "Today")
				},
				SelectTab: ({ id }) => select(id),
				CommitTabSwitcher: ({ id }) => finishTabSwitcher(id),
				CloseTab: ({ id }) => closeAsking(id, true),
				RemoveTab: ({ id }) => close(id, true),
				ReloadTab: ({ id }) => {
					const open = tabs.get(id)
					const contents = open === undefined ? undefined : live(open)
					contents?.reload()
				},
				NavigateTab: ({ id, input }) => {
					const open = tabs.get(id)
					if (open === undefined || openedSettingsPage(input)) return
					const url = resolve(input)
					if (open.profile === profile && routeToChromium(url)) return
					if (hybrid && engineOfTab(open) !== engineForAddress(url)) return switchPage(open, url)
					if (open.view === null) {
						// A sleeping tab wakes on the new page rather than where it was.
						open.url = url
						tabPersistence.changed(open.profile)
						open.history = null
						wake(open).page.focus()
					} else {
						open.view.page.load(url)
						open.view.page.focus()
					}
				},
				MoveTab: ({ id, zone, index }) => move(id, zone, index),
				RunAction: ({ id }) => runUserAction(id, "Ui", true),
				MovePinnedTab: ({ id, folder, index }) => movePinnedTab(id, folder, index),
				MoveFolder: ({ id, parent, index }) => moveFolder(id, parent, index),
				CreateFolder: ({ at, add }) => createFolderAt(at, add),
				ToggleFolderCollapsed: ({ id }) => toggleFolderCollapsed(id),
				TogglePinnedSection: ({ id }) => {
					if (profile.private || profile.id !== id) return
					profile.pinnedCollapsed = !profile.pinnedCollapsed
					saveProfiles()
					publish()
				},
				RenameFolder: ({ id, name }) => renameFolder(id, name),
				ShowFolderMenu: ({ id, x, y }) => folderMenu(id, x, y),
				EditFolderName: ({ id }) => {
					if (folderOwner(id) !== undefined) renameFolderLater(id)
				},
				RenameTab: ({ id, name }) => renameTab(id, name),
				EditTabName: ({ id }) => renameTabLater(id),
				OpenPalette: ({ mode }) => openPalette(mode),
				OpenSiteControls: ({ anchor }) => openSiteControls(anchor),
				FindInPage: ({ text, forward }) => findInPage(text, forward),
				CloseOverlay: closeOverlay,
				FinishedOverlayExit: finishOverlayExit,
				StartedIntro: startedIntro,
				ShareSite: ({ x, y }) => shareSite(x, y),
				CaptureSite: () => void runFork(captureSite),
				SubmitFeedback: submitFeedback,
				SetSitePermission: ({ permission, setting }) => setSitePermission(permission, setting),
				AnswerPermissionPrompt: ({ id, answer }) => answerPrompt(id, answer),
				AnswerSignIn: ({ id, credentials }) => {
					signIns.answer(id, credentials)
					syncPrompt()
				},
				ToggleSiteMuted: toggleSiteMuted,
				ToggleTabMuted: ({ id }) => toggleTabMuted(id),
				ControlMedia: ({ id, action }) => controlMedia(id, action),
				SeekMedia: ({ id, position }) => seekMedia(id, position),
				PictureInPictureMedia: ({ id }) => pictureInPictureMedia(id),
				DismissMedia: ({ id }) => dismissMedia(id),
				ZoomSite: ({ direction }) => zoomSite(direction),
				CreateBoost: createBoost,
				ChangeBoost: ({ id, change }) => changeBoost(id, change, profile),
				DeleteBoost: ({ id }) => deleteBoost(id, profile),
				ZapElements: () => void runFork(zapElements),
				ActivateExtension: (action) => {
					if (action.profile !== profile.id || !profile.session.extensions.has(action.id)) return
					closeIfShowing("SiteControls")
					void runFork(
						activateExtension(action).pipe(
							Effect.catch((error) =>
								Effect.logWarning("Extension activation failed", error).pipe(
									// Why it did nothing, which the engine says (a button only Chrome's toolbar can click).
									Effect.andThen(
										notify(
											"The extension did not open",
											typeof error.cause === "string"
												? error.cause
												: "Its button did nothing.",
										),
									),
								),
							),
						),
					)
				},
				ToggleExtensionPinned: ({ id }) => toggleExtensionPinned(id),
				InstallExtension: ({ id }) => installExtensionFromSettings(id),
				UninstallExtension: ({ id }) => profile.session.extensions.uninstall(id),
				BeginSidebarResize: beginResize,
				ResizeSidebar: ({ width }) => resize(width),
				EndSidebarResize: endResize,
				SelectProfile: ({ id }) => {
					const next = profileOf(id)
					if (next !== undefined) selectProfile(next)
				},
				ShowProfileMenu: ({ id, x, y }) => profileMenu(id, x, y),
				SetProfileIcon: ({ id, icon }) => setProfileIcon(id, icon),
				RenameProfile: ({ id, name }) => renameProfile(id, name),
				EditProfile: ({ id, x, y }) => editProfile(id, x, y),
				ShowNewMenu: ({ anchor }) => toggleOverlay(Overlay.cases.NewMenu.make({ anchor })),
				ShowTabMenu: ({ id, x, y }) => tabMenu(id, x, y),
				ShowSiteMenu: ({ x, y }) => siteMenu(x, y),
				SelectTheme: ({ id }) => changeThemes(selectTheme(themes, id)),
				EditTheme: ({ backdrop }) => changeThemes(editActiveTheme(themes, backdrop, newThemeId())),
				PlayHaptic: ({ pattern }) => haptics.play(pattern),
				SetThemeMode: ({ mode }) =>
					changeThemes(setActiveThemeMode(themes, appearance(), mode, newThemeId())),
				DeleteTheme: ({ id }) => {
					// The other profiles in the deleted theme go back to the default one, as the active one does.
					for (const each of profiles) if (each.themeId === id) each.themeId = DEFAULT_THEME_ID
					saveProfiles()
					changeThemes(deleteTheme(themes, id))
				},
				OpenArcImport: openArcImport,
				ImportFromArc: ({ selection }) => importFromArc(selection),
				OpenChromiumImport: openChromiumImport,
				ImportFromChromium: ({ selection }) => importFromChromium(selection),
				OpenDownloads: ({ anchor, expanded }) => openDownloads(anchor, expanded),
				OpenDownload: ({ id }) => {
					closeOverlay()
					downloads.open(id)
				},
				RevealDownload: ({ id }) => downloads.reveal(id),
				CancelDownload: ({ id }) => downloads.cancel(id),
				RetryDownload: ({ id }) => downloads.retry(id),
				DragDownload: ({ id }) => downloads.startDrag(id, overlayView.page),
				ShowDownloadMenu: ({ id, x, y }) => downloads.menu(id, x, y),
				OpenDownloadsFolder: () => {
					closeOverlay()
					downloads.openFolder()
				},
				StopAgents: stopAgents,
				ToggleGroupCollapsed: ({ id }) => toggleGroupCollapsed(id),
				CloseGroup: ({ id }) => closeGroup(id, true),
				SaveMod: ({ profile: id, manifest }) => {
					if (profile.id === id && !profile.private) profile.mods.save(manifest)
				},
				OpenModCommand: ({ profile: owner, id, command, detach }) => {
					const target = profileOf(owner)
					const entry = modCommand(target?.mods.find(id), command)
					if (!target || target.private || !entry) return
					if (detach) {
						if (
							target === profile &&
							Overlay.guards.Palette(overlay) &&
							overlay.mod?.id === id &&
							overlay.mod.command === command
						)
							closeOverlay()
						popOutMod(target, id, command, entry.height)
					} else if (target === profile) {
						const mode = Overlay.guards.Palette(overlay) ? overlay.mode : "NewTab"
						if (mode !== "Split")
							openOverlay(Overlay.cases.Palette.make({ mode, mod: { id, command } }))
					}
				},
				BackModCommand: () => {
					if (Overlay.guards.Palette(overlay) && overlay.mod)
						openOverlay(Overlay.cases.Palette.make({ mode: overlay.mode }))
				},
				SetModState: ({ profile: owner, id, instance, value }) =>
					profileOf(owner)?.mods.share(id, instance, value),
				SetModSurface: ({ profile: owner, id, surface, visible }) => {
					if (profile.id === owner && !profile.private) profile.mods.show(id, surface, visible)
				},
				SetModEnabled: ({ profile: owner, id, enabled }) => {
					if (profile.id === owner && !profile.private) profile.mods.enable(id, enabled)
				},
				RemoveMod: ({ profile: owner, id }) => {
					if (profile.id === owner && !profile.private) profile.mods.remove(id)
				},
				UseModProvider: (request) => {
					const target = providerTarget(
						request,
						profile.id,
						profile.private,
						profile.mods.find(request.id),
						profile.session.extensions,
					)
					if (!target) return
					if (request.action === "Install") return installExtensionFromSettings(target.id)
					if (overlay !== null) closeOverlay()
					// Resume setup in place. The extension opens a new welcome tab on every signed-out click.
					for (const tab of tabs.values()) {
						if (tab.profile === profile && urlOf(tab).split("?")[0] === target.setupPage)
							return select(tab.id)
					}
					// Browser actions require an active tab, even on a profile with no tabs yet.
					if (!active()) openTab(profile, target.helpUrl, true, "Today")
					void runFork(
						clickExtensionButton({ window, activateExtension }, target.id).pipe(
							Effect.catch(() =>
								notify(
									"Could not open the extension",
									"Try opening it from the Extensions menu.",
								),
							),
						),
					)
				},
				RefreshMod: ({ profile: owner, id }) => {
					if (profile.id === owner && !profile.private) profile.mods.refresh(id)
				},
				OpenModLink: ({ profile: owner, id, url }) => {
					const mod = profile.mods.find(id)
					if (profile.id === owner && mod?.enabled && mod.rows.some((row) => row.url === url))
						openTab(profile, url, true, "Today")
				},
				ToggleLiveFolderCollapsed: ({ id }) =>
					changeLiveFolder(id, (folder) => ({ ...folder, collapsed: !folder.collapsed })),
				OpenLiveFolderItem: ({ id, url }) => openLiveFolderItem(id, url),
				ConnectLiveFolder: () => void runFork(connectLiveFolders),
				ShowLiveFolderMenu: ({ id, x, y }) => liveFolderMenu(id, x, y),
				ChooseMenuItem: ({ menu: id, item }) => chooseMenuItem(id, item),
				DismissMenu: ({ menu: id }) => dismissMenu(id),
				RestoreArchivedTab: ({ id }) => restoreArchived(id),
				ForgetArchivedTab: ({ id }) =>
					void runFork(archiveStore.forget(profile.id, id).pipe(Effect.andThen(publishState))),
				SetArchiveAfter: ({ after }) => setArchiveAfter(after),
				OpenPeekInTab: openPeekInTab,
				CloseSidePanel: closeShownSidePanel,
				NavigateLittleArc: ({ id, navigation }) => navigateLittleArc(id, navigation),
				CopyLittleArcUrl: ({ id }) => {
					const little = littleArcs.get(id)
					if (little !== undefined) copyLittleArcUrl(little, "CopiedUrl")
				},
				OpenLittleArcInWindow: ({ id }) => openLittleArcInWindow(id),
				BeganTabDrag: ({ id }) => beginTabDrag(id),
				EndedTabDrag: endTabDrag,
				SplitWithTab: ({ id, side }) => splitWithTab(id, side),
				SplitWithNewTab: ({ input }) => splitWithNewTab(input),
				ResizeSplit: ({ id, sizes }) => resizeSplit(id, sizes),
				ShowAppMenu: ({ menu: shown, x, y }) => desktop.popupAppMenu(shown, window, x, y),
				// As the system's buttons do. In macOS full screen minimize cannot, so the sidebar draws it
				// disabled, and zoom leaves full screen; elsewhere zoom maximizes or restores the window.
				PressWindowButton: ({ button }) =>
					Match.value(button).pipe(
						Match.when("Close", () => window.close()),
						Match.when("Minimize", () => {
							if (!window.isFullScreen()) window.minimize()
						}),
						Match.when("Zoom", () =>
							window.isFullScreen() ? window.setFullScreen(false) : window.toggleMaximized(),
						),
						Match.exhaustive,
					),
				SetUsageSharing: ({ enabled }) => {
					telemetry.setEnabled(enabled)
					publish()
				},
				// Its own window, so it shows over the onboarding as well as over the browser.
				ShowPrivacyPolicy: () => openLittleArc(PRIVACY_URL),
				SetAddressBar: ({ place }) => setAddressBar(place),
				SetWindowOpacity: ({ opacity }) => {
					if (changeLayout({ windowOpacity: clampWindowOpacity(opacity) }))
						window.setTranslucent(prefs.windowOpacity < 1)
				},
				SetConfirmQuit: ({ confirm }) => void changeLayout({ confirmQuit: confirm }),
				SetMemorySaver: ({ mode }) => {
					// A stricter mode applies now rather than at the next check.
					if (changeLayout({ memorySaver: mode })) manageTabs()
				},
				SetBetaUpdates: ({ enabled }) => {
					if (updateBusy(updater.state().status) || !changeLayout({ betaUpdates: enabled })) return
					updater.setBetaUpdates(enabled)
					if (desktop.isPackaged) updater.check()
				},
				// Applied at once: the UI draws the buttons, so the window itself is left as it is.
				SetWindowButtonsShown: ({ shown }) => void changeLayout({ windowButtonsShown: shown }),
				SetSearchEngine: ({ engine }) => {
					const kept = keptSearchEngine(engine)
					if (kept !== undefined) void changeLayout({ searchEngine: kept })
				},
				SetAppIcon: ({ icon }) => {
					if (unsupported.includes("AppIcon")) return
					if (changeLayout({ appIcon: icon })) showAppIcon()
				},
				ClearBrowsingData: ({ data }) => clearBrowsingData(profile, data),
			})

		const {
			changeLiveFolder,
			fetchLiveFolders,
			refreshLiveFoldersIfStale,
			addLiveFolder,
			openLiveFolderItem,
			connectLiveFolders,
			liveFolderMenu,
		} = yield* makeLiveFolderSync({
			window,
			profiles,
			tabs,
			currentProfile: () => profile,
			write,
			publish,
			select,
			openTab,
			showMenu,
			tearingDown,
		})

		/** Every profile's downloads go to the one Downloads folder and the one bucket. */
		const downloads = yield* makeDownloads({
			window,
			onChange: publish,
			// Opening or showing a file takes the user to another app; the bucket has done its job.
			beforeMenuAction: closeOverlay,
			popupMenu: (items, x, y) => popupMenu("Download", items, x, y),
			// A download the session started has no page.
			admission: (contents) =>
				admitDownload === null || contents === undefined || !drivenOrOpenedByDriven(contents)
					? Option.none()
					: Option.some(admitDownload(contents)),
			sessionOf: (id) =>
				id === undefined ? profile.session : profiles.find((each) => each.id === id)?.session,
		})

		/**
		 * Clear Browsing Data, as Settings ▸ Privacy confirmed it, for `owner`: its history and the downloads
		 * list from the range, and its cookies, site storage and cache entirely, since Chromium keeps no times
		 * for them. With All Time its closed tabs and its tabs' Back and Forward go too, for the same reason.
		 * The extensions' own storage stays: their settings and sign-ins are not browsing data.
		 */
		const clearBrowsingData = (owner: Profile, data: BrowsingData) => {
			const since = clearedSince(data.range, clock.currentTimeMillisUnsafe())
			if (data.history) {
				try {
					if (!owner.journal) throw Error("History unavailable")
					owner.journal.clear(since)
					owner.history = owner.journal.recent(owner.history)
					if (!tabPersistence.flushHistory(owner)) throw Error("History cache unavailable")
				} catch {
					void runFork(
						desktop.ask(window, {
							kind: "Warning",
							message: "Browsing history may not be fully cleared",
							detail: "Bark could not update the history database or its cache. Check disk space and try again.",
						}),
					)
				}
				if (data.range === "AllTime") {
					owner.dispatch({ _tag: "ForgetClosed" })
					for (const open of tabs.values()) {
						if (open.profile !== owner) continue
						live(open)?.forgetHistory()
						open.history = null
						open.committed = null
					}
					tabPersistence.changed(owner)
					tabPersistence.save(owner)
				}
			}
			if (data.downloads) downloads.forgetSince(since)

			const clearing = [
				data.cookies ? owner.session.clearSiteData : Effect.void,
				data.cache ? owner.session.clearCache : Effect.void,
			]
			void runFork(
				Effect.all(clearing, { concurrency: "unbounded", discard: true }).pipe(
					Effect.catch((error) => Effect.logWarning("Could not clear browsing data", error)),
					Effect.withSpan("Browser.clearBrowsingData"),
				),
			)
			publish()
		}

		/**
		 * Starts a profile: its session with the Chrome user agent, its extensions host and the Chrome Web
		 * Store, its site permissions, and what it `saved`. Its tabs are opened by the caller, and `ready`
		 * installs the Web Store and loads its extensions.
		 */
		const makeProfile = Effect.fn("Browser.makeProfile")(function* (
			{ id, name, themeId, icon, pinnedCollapsed }: ProfileMeta,
			saved: SavedProfile,
			isPrivate = false,
		) {
			const dir = profileDir(userData, id)

			/**
			 * The Private profile has the extensions of the profile shown before it, and those added in it go
			 * when it closes.
			 */
			const lender = isPrivate ? publicProfile() : undefined
			/** Set once the session is made: its handlers are called only after. */
			let owner!: Profile
			const scope = yield* Scope.fork(browserScope)
			let journal: VisitStore | undefined
			let recentHistory = saved.history
			if (!isPrivate) {
				journal = yield* Effect.acquireRelease(
					Effect.try(() => openVisitStore(dir, saved.history)),
					(store) => Effect.sync(() => store.close()),
				).pipe(
					Scope.provide(scope),
					Effect.tap((store) =>
						Effect.try(() => {
							recentHistory = store.recent(saved.history)
						}),
					),
					Effect.catch(() =>
						Effect.logWarning("Could not open browsing history").pipe(Effect.as(undefined)),
					),
				)
			}
			const signIn = ({ page, host, realm, proxy }: SignInRequest) =>
				Effect.callback<Option.Option<Credentials>>((resume) => {
					const tab = tabIdOf(page)
					// Only a tab can show the prompt; any other page's request is cancelled, as nobody answers it.
					if (tab === undefined) return resume(Effect.succeedNone)
					signIns.add({ tab, host, realm, proxy }, (username, password) =>
						resume(
							Effect.succeed(
								username === undefined || password === undefined
									? Option.none()
									: Option.some({ username, password }),
							),
						),
					)
					syncPrompt()
				})
			const profileSession = yield* engine
				.createSession(
					{
						profile: id,
						storage: isPrivate ? "Memory" : "Persistent",
						profilePath: dir,
						extensionsPath: isPrivate
							? join(privateExtensionsRoot(userData), id)
							: extensionsPathOf({ id, dir }),
						preinstall: isPrivate ? [] : PREINSTALL,
						borrowedExtensionsPath:
							lender === undefined
								? undefined
								: (extensionsPathOf(lender) ?? join(userData, "Extensions")),
					},
					{
						requestPermission: (request) => requestPermission(owner, request),
						/**
						 * A check only reads a permission, and can be answered only yes or no, not "would ask": so a
						 * permission still at Ask reads as not granted until the site requests it and is allowed.
						 */
						checkPermission: ({ page, requestingOrigin, permissions }) => {
							const origin = originOf(requestingOrigin)
							const tab = page === undefined ? undefined : tabIdOf(page)
							return (
								verdictFor(
									owner.decisions,
									origin,
									permissions,
									grantedOnceIn(tab, origin),
								) === "Allow"
							)
						},
						chooseDisplay,
						chooseDevice,
						confirmPairing,
						signIn,
						download: (item) => downloads.track(item, id, isPrivate ? id : null),
						extensions: {
							createTab: (url, active) => {
								const open = openTab(owner, url, active, "Today")
								// The extension acts on the page it gets back, which only a Chromium page can be.
								if (open.view === null) webKitTabs.delete(open)
								return (open.view ?? wake(open)).page
							},
							// Called back too when told which of a background profile's tabs is active; an extension
							// selects a tab only in the profile on screen, so that never switches profiles.
							selectTab: (page) => {
								const tabId = tabIdOf(page)
								if (tabId !== undefined && tabId !== owner.adding && owner === profile)
									select(tabId)
							},
							// Called back too from the page's `destroyed`, ahead of the tab's own: a close the tab
							// started (`closeAsking`) ends as it would, so a Favorite or Pinned tab rests, not goes.
							removeTab: (page) => {
								const tabId = tabIdOf(page)
								if (tabId === undefined) return
								if (unloading.has(tabId)) finishClosing(tabId)
								else close(tabId, true)
							},
							// One window for now: an extension's new window opens as a tab in it.
							createWindow: (urls) => {
								for (const url of urls) openTab(owner, url, true, "Today")
							},
							approveInstall: approveExtensionInstall,
						},
					},
				)
				.pipe(Scope.provide(scope))
			const store = makeBrowserStore((changes) => {
				tabPersistence.changed(owner, changes)
				publish()
			})
			owner = {
				dispatch: store.dispatch,
				get order() {
					return store.state.order
				},
				get pinnedTree() {
					return store.state.pinnedTree
				},
				get activeTabId() {
					return store.state.activeTabId
				},
				get splits() {
					return store.state.splits
				},
				get closed() {
					return store.state.closed
				},
				id,
				private: isPrivate,
				name,
				themeId,
				icon,
				...(pinnedCollapsed !== undefined
					? { pinnedCollapsed }
					: !isPrivate &&
						userData === join(homedir(), "Library/Application Support/Bark") && {
							pinnedCollapsed: true,
						}),
				dir,
				session: profileSession,
				extensionInstall: null,
				scope,
				liveFolders: saved.liveFolders,
				journal,
				history: recentHistory,
				pinned: Option.getOrElse(saved.pinned, (): ReadonlySet<string> => new Set()),
				decisions: saved.decisions,
				mods: yield* makeModHost({
					initial: saved.mods,
					publish,
					storage: isPrivate
						? undefined
						: {
								save: (text) => storage.save(join(dir, savedMods.name), text),
								saveNow: (text) => storage.saveNow(join(dir, savedMods.name), text),
							},
					changed: (before, after) => {
						if (
							before.some((mod) => mod.manifest.content) ||
							after.some((mod) => mod.manifest.content)
						)
							updatePages(owner, owner.boosts, before)
					},
				}).pipe(Scope.provide(scope)),
				boosts: saved.boosts,
				adding: null,
			}
			yield* tabPersistence.register(owner).pipe(Scope.provide(scope))
			if (engine.capabilities.extensions)
				yield* Stream.runForEach(profileSession.extensions.popups, (popup) =>
					Effect.sync(() => {
						showExtensionPopup(popup)
						if (isPrivate) return
						for (const listener of popupListeners) listener(profileSession, popup, scope)
					}),
				).pipe(Effect.forkIn(scope))
			yield* Stream.runForEach(profileSession.extensions.changes, () =>
				Effect.sync(() => {
					// An extension removed or turned off takes its side panel with it.
					const panel = sidePanels.get(owner)
					if (panel !== undefined && !profileSession.extensions.has(panel.extension))
						closeSidePanel(owner)
					publish()
				}),
			).pipe(Effect.forkIn(scope))
			yield* Stream.runForEach(profileSession.extensions.sidePanels, (request) =>
				Effect.sync(() => answerSidePanel(owner, request)),
			).pipe(Effect.forkIn(scope))

			const ready = Effect.gen(function* () {
				owner.mods.start()
				yield* profileSession.ready
				// It pins what the profile it borrows from pins, and keeps nothing.
				if (lender !== undefined) {
					owner.pinned = new Set([...lender.pinned, ...owner.pinned])
					return publish()
				}
				// A profile from before extensions could be pinned keeps them all in the address bar.
				if (Option.isNone(saved.pinned)) {
					owner.pinned = new Set(profileSession.extensions.list().map((each) => each.id))
					yield* storage.save(
						pinnedExtensionsFile(owner),
						savedPinnedExtensions.write(owner.pinned),
					)
				}
			})
			// The Private profile stays last, after any profile made while it is open.
			const privateAt = profiles.findIndex((each) => each.private)
			if (isPrivate || privateAt === -1) profiles.push(owner)
			else profiles.splice(privateAt, 0, owner)
			return { owner, ready }
		})

		/** Makes the profile's directory, reads what it saved there, and starts it. */
		const startProfile = Effect.fn("Browser.startProfile")(function* (meta: ProfileMeta) {
			const dir = profileDir(userData, meta.id)
			yield* storage.makeDirectory(dir)
			yield* archiveStore.open(meta.id, dir)
			return yield* makeProfile(meta, {
				liveFolders: savedLiveFolders.read(
					yield* storage.load(join(dir, savedLiveFolders.name), savedLiveFolders.readable),
				),
				pinned: savedPinnedExtensions.read(
					yield* storage.load(
						join(dir, savedPinnedExtensions.name),
						savedPinnedExtensions.readable,
					),
				),
				decisions: decodeDecisions(
					yield* storage.load(join(dir, "site-permissions.json"), decisionsReadable),
				),
				history: savedHistory.read(
					yield* storage.load(join(dir, savedHistory.name), savedHistory.readable),
				),
				mods: savedMods.read(yield* storage.load(join(dir, savedMods.name), savedMods.readable)),
				boosts: savedBoosts.read(
					yield* storage.load(join(dir, savedBoosts.name), savedBoosts.readable),
				),
			})
		})
		/** How many profiles there are but the Private one. */
		const publicCount = () => profiles.filter((each) => !each.private).length
		/** One profile is made at a time, so the next one's name, theme and icon follow from it. */
		const profileStarts = yield* Semaphore.make(1)

		/** A new profile, after the others, in the next theme: on screen at once, with the palette open. */
		const newProfile = () =>
			void runFork(
				Effect.suspend(() =>
					startProfile({
						id: ProfileId.make(randomUUID()),
						name: nextProfileName(profiles.map((each) => each.name)),
						themeId: nextProfileTheme(profiles.map((each) => each.themeId)),
						icon: nextProfileIcon(profiles.map((each) => each.icon)),
					}),
				).pipe(
					Effect.map(({ owner, ready }) => {
						runFork(ready.pipe(Effect.forkIn(owner.scope)))
						// The window may have started to close while the profile's files were read.
						if (tearingDown()) return
						selectProfile(owner)
						openPalette("NewTab")
					}),
					profileStarts.withPermit,
				),
			)

		/** The Private profile while it is open; there is one at most. */
		const privateProfile = () => profiles.find((each) => each.private)

		/** The Private profile a page or download of `owner`'s belongs to, or `null` for any other. */
		const privateTo = (owner: Profile) => (owner.private ? owner.id : null)

		/**
		 * ⇧⌘N: the Private profile, after the others, on screen with the palette open; the one open already
		 * when there is one. Its directory is sealed before it starts, so nothing can be written there.
		 */
		const newPrivateProfile = () => {
			const open = privateProfile()
			if (open !== undefined) return selectProfile(open)
			void runFork(
				Effect.suspend(() => {
					// Another ⇧⌘N may have made it while this waited its turn.
					const made = privateProfile()
					if (made !== undefined) return Effect.succeed(made)
					const meta = privateProfileMeta(privateProfileId(randomUUID().slice(0, 8)))
					storage.seal(profileDir(userData, meta.id))
					return makeProfile(meta, NOTHING_SAVED, true).pipe(
						Effect.map(({ owner, ready }) => {
							runFork(ready.pipe(Effect.forkIn(owner.scope)))
							return owner
						}),
					)
				}).pipe(
					Effect.map((owner) => {
						if (tearingDown()) return
						selectProfile(owner)
						openPalette("NewTab")
					}),
					profileStarts.withPermit,
				),
			)
		}

		/**
		 * Takes the profile out of the browser, putting `next` on screen in its place when it is the one on
		 * screen. Its tabs close, `reopenable` as `close` has it, and its Peek and Little Arcs go too: moved
		 * into the window later, they would bring it back. Its session's cookies, storage and cache are
		 * cleared, and its scope closes: Electron keeps the session itself for as long as the app runs, but
		 * nothing of the browser's listens to it any more.
		 */
		const retireProfile = Effect.fn("Browser.retireProfile")(function* (
			target: Profile,
			next: Profile | undefined,
			reopenable: boolean,
		) {
			if (Overlay.guards.EditProfile(overlay) && overlay.id === target.id) closeOverlay()
			if (target === profile && next !== undefined) selectProfile(next)
			for (const { id } of target.order) close(id, reopenable)
			if (peek?.owner === target) closeIfShowing("Peek")
			closeSidePanel(target)
			for (const little of Array.from(littleArcs.values()))
				if (little.owner === target) little.window.close()
			for (const panel of modWindows.values()) if (panel.owner === target) panel.window.close()
			profiles.splice(profiles.indexOf(target), 1)
			saveProfiles()
			publish()
			yield* target.session
				.clearData()
				.pipe(Effect.catch((error) => Effect.logWarning("Could not clear a profile's data", error)))
			yield* target.session.clearCache.pipe(
				Effect.catch((error) => Effect.logWarning("Could not clear a profile's cache", error)),
			)
			if (target.private)
				for (const { id } of target.session.extensions.list()) target.session.extensions.uninstall(id)
			yield* Scope.close(target.scope, Exit.void)
		})

		/**
		 * Closes the Private profile without asking: its tabs, Peek and Little Arcs close, its downloads leave
		 * the list, and its session's cookies, storage and cache are cleared, though they were only in memory.
		 * The profile shown before it comes back on screen.
		 */
		const closePrivateProfile = Effect.fn("Browser.closePrivateProfile")(function* () {
			const target = privateProfile()
			if (target === undefined || tearingDown()) return
			downloads.forgetPrivate(target.id)
			// What it did is not the user's to bring back with ⇧⌘T.
			yield* retireProfile(target, publicProfile(), false)
			yield* storage.removeDirectory(join(privateExtensionsRoot(userData), target.id))
		})

		/**
		 * Deletes the profile after asking: its tabs close, and its cookies, history and extensions are
		 * gone from disk. The default profile, whose files are the browser's own, stays, and so does the last
		 * profile but the Private one.
		 */
		const deleteProfile = Effect.fn("Browser.deleteProfile")(function* (target: Profile) {
			if (target.private) return yield* closePrivateProfile()
			if (target.id === DEFAULT_PROFILE_ID || publicCount() === 1) return
			const response = yield* desktop.ask(window, {
				kind: "Warning",
				message: `Delete “${target.name}”?`,
				detail: "Its tabs close, and its cookies, history and extensions are deleted. This cannot be undone.",
				buttons: ["Delete Profile", "Cancel"],
				defaultButton: 1,
				cancelButton: 1,
			})
			if (response !== 0 || !profiles.includes(target) || tearingDown()) return
			const at = profiles.indexOf(target)
			archiveStore.close(target.id)
			yield* retireProfile(target, profiles[at - 1] ?? profiles[at + 1], true)
			yield* storage.removeDirectory(target.dir)
		})

		/** Opens the profile's name and icon editor over its icon at `x`, `y` in the bottom bar. */
		const editProfile = (id: ProfileId, x: number, y: number) => {
			// The Private profile is always called Private, with its own icon.
			if (profileOf(id)?.private !== false) return
			openOverlay(Overlay.cases.EditProfile.make({ id, anchor: { x, y, width: 0, height: 0 } }))
		}

		const renameProfile = (id: ProfileId, name: string) => {
			const target = profileOf(id)
			const trimmed = name.trim().slice(0, PROFILE_NAME_MAX)
			if (target === undefined || target.private || trimmed === "" || trimmed === target.name) return
			target.name = trimmed
			saveProfiles()
			publish()
		}

		const setProfileIcon = (id: ProfileId, icon: ProfileIcon) => {
			const target = profileOf(id)
			if (target === undefined || target.private) return
			target.icon = icon
			saveProfiles()
			publish()
		}

		/** A profile's own menu, from a right click on its icon: its icon and theme, and deleting it. */
		const profileMenu = (id: ProfileId, x: number, y: number) => {
			const target = profileOf(id)
			if (target === undefined) return
			if (target.private)
				return popupMenu(
					"Profile",
					[
						MenuItem.Header({ label: target.name }),
						MenuItem.Separator(),
						MenuItem.Action({
							label: "Close Private Profile",
							run: () => void runFork(closePrivateProfile()),
						}),
					],
					x,
					y,
				)
			popupMenu(
				"Profile",
				[
					MenuItem.Header({ label: target.name }),
					MenuItem.Separator(),
					MenuItem.Action({ label: "Edit Name and Icon…", run: () => editProfile(id, x, y) }),
					MenuItem.Separator(),
					MenuItem.Action({
						label: "Edit Theme…",
						run: () => {
							selectProfile(target)
							if (!Overlay.guards.ThemeEditor(overlay)) runFootAction("EditTheme")
						},
					}),
					MenuItem.Separator(),
					MenuItem.Action({
						label: "Delete Profile…",
						enabled: target.id !== DEFAULT_PROFILE_ID && publicCount() > 1,
						run: () => void runFork(deleteProfile(target)),
					}),
				],
				x,
				y,
			)
		}

		// An adaptive theme follows the system's light and dark mode, and so does Bark's own icon once it is a
		// picture in the Dock (`dockIconFile`).
		showAppIcon()
		yield* Stream.runForEach(desktop.appearanceChanges, () =>
			Effect.sync(() => {
				if (prefs.appIcon === "Default") showAppIcon()
				publish()
			}),
		).pipe(Effect.forkScoped)
		// The update's progress shows at the sidebar's foot.
		const stopUpdates = updater.onChange(publish)
		yield* Effect.addFinalizer(() => Effect.sync(stopUpdates))

		// A Private profile's extensions a crash left behind.
		yield* storage.removeDirectory(privateExtensionsRoot(userData))
		const started = yield* Effect.forEach(savedProfiles.profiles, startProfile)
		const first = profileOf(savedProfiles.active) ?? started[0]?.owner
		if (first === undefined) return yield* Effect.die("readProfiles always gives at least one profile")
		profile = first
		themes = normalize({ ...themes, themeId: first.themeId })
		for (const { ready } of started) yield* ready

		/** Whether a message is the UI's: from one of its views, sent by the UI's own document there. */
		const fromUi = ({ page: sender, fromUiDocument }: PageMessage) =>
			fromUiDocument &&
			(sender === ui.page ||
				sender === overlayView.page ||
				modWindows.has(sender) ||
				[...littleArcs.values()].some((little) => little.toolbar.page === sender))
		/** Handles what pages send on `channel`, for as long as the browser runs. */
		const onMessages = (channel: string, handle: (message: PageMessage) => void) =>
			forEachEvent(
				uiHost.messages(channel),
				(message) => Effect.sync(() => handle(message)),
				channel,
			).pipe(Effect.forkScoped)
		yield* onMessages(Channel.ready, (message) => {
			const { page } = message
			if (!fromUi(message)) return
			// A view that loaded again has nothing yet.
			updates.reset(page)
			if (page === overlayView.page) sentHistory = null
			publish()
		})
		// BOUNDARY: what the UI sent, decoded before use.
		yield* onMessages(Channel.command, (message) => {
			const { page, payload } = message
			if (!fromUi(message)) return
			const command = decodeCommand(payload)
			if (Option.isNone(command)) return
			// Picking a result closes the palette unless the user is navigating inside a mod command.
			// Updates from mounted views leave the current overlay and keyboard focus alone.
			// The site controls stay open while their rows are toggled, and say when to close.
			// The site controls saying they are gone, while the palette opened over them, is not the palette's.
			// So is what the plus menu asks for: a row was chosen, and what it opens takes the menu's place.
			const { value } = command
			if ((value._tag === "QueryVisits" || value._tag === "ForgetVisit") && page !== overlayView.page)
				return
			const panel = modWindows.get(page)
			if (panel && (!Predicate.isTagged(value, "SetModState") || value.id !== panel.id)) return
			if (modCommandFromUi(value)) {
				const owner =
					panel?.owner ??
					[...littleArcs.values()].find((little) => little.toolbar.page === page)?.owner ??
					profile
				if (owner.private || owner.id !== value.profile) return
			}
			if (page === overlayView.page && !keepsPaletteOpen(value)) closeIfShowing("Palette", "NewMenu")
			// What is done in the Private profile is not counted.
			if (!profile.private) Option.map(commandUsage(value), telemetry.record)
			run(value)
		})
		// BOUNDARY: a page's own report of its media, from its main frame (`media-page.ts`), decoded before use.
		yield* onMessages(Channel.media, ({ page, fromMainFrame, payload }) => {
			const id = tabIdOf(page)
			const open = id === undefined ? undefined : tabs.get(id)
			if (open === undefined || !fromMainFrame) return
			const report = decodeMediaReport(payload)
			if (Option.isNone(report)) return
			open.media = report.value
			open.mediaAt = clock.currentTimeMillisUnsafe()
			publish()
		})
		// The Picture in Picture player's back-to-tab button, from any frame of the tab (`media-page.ts`):
		// WebKit only puts the video back in its page, so its tab is selected and Bark comes forward.
		yield* onMessages(Channel.backToTab, ({ page }) => {
			const id = tabIdOf(page)
			if (id === undefined || !tabs.has(id) || tearingDown()) return
			autoPictured.delete(id)
			if (profile.activeTabId !== id || !isShown(id)) select(id)
			window.activate()
		})

		window.setButtonsVisible(buttonsVisible())
		// Saved while the pages still answer, before closing makes them unreadable.
		window.beforeClose(() => {
			tabPersistence.flush()
			for (const each of profiles) each.mods.flush()
			windowClosing = true
			stopAnimation()
			overlayDeadline.cancel()
		})
		/** Leaving Bark floats the video on screen, as leaving its tab does (`floatShownVideos`). */
		const leftOnBlur = !desktop.reportsAppResignation
		window.onResize(layout)
		yield* forEachEvent(
			window.events,
			(event) =>
				Effect.sync(() =>
					WindowEvent.$match(event, {
						// The sidebar draws the window's buttons only in full screen.
						EnteredFullScreen: publish,
						// Out of the window's full screen (the green button, ⌃⌘F), a page is out of its own full
						// screen too.
						LeftFullScreen: () => {
							publish()
							const page = fullScreenTab === null ? undefined : tabs.get(fullScreenTab)
							const contents = page === undefined ? undefined : live(page)
							fullScreenForPage = false
							if (contents !== undefined) void runFork(exitPageFullScreen(contents))
							if (page !== undefined) leavePageFullScreen(page.id)
						},
						Closed: desktop.quit,
						// On macOS, leaving is the app no longer being the active one (`resigned` below), so a Little
						// Arc, a detached DevTools or the floating player itself taking the focus does not count;
						// elsewhere, the focus going to no window of Bark's.
						Blurred: () => {
							cancelTabSwitcher()
							if (leftOnBlur)
								setImmediate(() => {
									if (!windowHost.hasFocus()) floatShownVideos()
								})
						},
						Minimized: floatShownVideos,
						Hidden: floatShownVideos,
						Focused: () => {
							landShownVideos()
							// Back from another app, the folders catch up on what changed meanwhile.
							refreshLiveFoldersIfStale()
							// The user may have changed the default browser in System Settings meanwhile, or
							// confirmed Bark.
							refreshDefaultBrowser()
						},
						Maximized: () => undefined,
					}),
				),
			"The window's event",
		).pipe(Effect.forkScoped)
		if (!leftOnBlur)
			yield* Stream.runForEach(desktop.resigned, () => Effect.sync(floatShownVideos)).pipe(
				Effect.forkScoped,
			)

		/**
		 * A page's own certificate that the engine does not trust (expired, self-signed, for another name).
		 * The engine refuses it silently, leaving the tab blank; Chrome warns and lets the person go on. Here
		 * the person is asked, and a certificate trusted anyway stays trusted for its host until Bark quits.
		 * A frame's or a script's bad certificate is still refused without asking, as Chrome does.
		 */
		const trustedAnyway = new Set<string>()
		const askingTrust = new Map<string, Array<(trusted: boolean) => void>>()
		yield* engine.handleCertificates({
			untrusted: ({ url, error, fingerprint, mainFrame }) => {
				const host = URL.canParse(url) ? new URL(url).host : url
				const key = JSON.stringify([host, fingerprint])
				if (trustedAnyway.has(key)) return Option.some(Effect.succeed(true))
				if (!mainFrame) return Option.none()
				return Option.some(
					Effect.callback<boolean>((resume) => {
						const respond = (trusted: boolean) => resume(Effect.succeed(trusted))
						const waiting = askingTrust.get(key)
						if (waiting !== undefined) return void waiting.push(respond)
						askingTrust.set(key, [respond])
						const settle = (trusted: boolean) => {
							if (trusted) {
								trustedAnyway.add(key)
								untrustedHosts.add(host)
								publish()
							}
							for (const each of askingTrust.get(key) ?? []) each(trusted)
							askingTrust.delete(key)
						}
						runFork(
							desktop
								.ask(window, {
									kind: "Warning",
									message: `Your connection to ${host} is not private`,
									detail: `Its certificate is not trusted (${error}). Someone could be trying to read what you send it, such as passwords or card numbers.`,
									buttons: ["Go Back", "Visit Anyway"],
									defaultButton: 0,
									cancelButton: 0,
								})
								.pipe(Effect.map((response) => settle(response === 1))),
						)
					}),
				)
			},
			/**
			 * A site asks for a certificate to identify the person. The engine would send the first one it
			 * finds without asking; here the person picks one, or sends none.
			 */
			chooseClient: (url, certificates) => {
				const host = URL.canParse(url) ? new URL(url).host : url
				return desktop
					.ask(window, {
						kind: "Question",
						message: `${host} asks for a certificate to identify you`,
						detail: "Choose the certificate to send, or send none.",
						buttons: [
							...certificates.map(({ subject, issuer }) => `${subject} (${issuer})`),
							"Send None",
						],
						defaultButton: 0,
						cancelButton: certificates.length,
					})
					.pipe(
						Effect.map((response) =>
							response < certificates.length ? Option.some(response) : Option.none(),
						),
					)
			},
		})
		layout()

		// The intro's cover hides the browser from the window's first frame, so the window waits for it.
		runFork(
			ui.page.events.pipe(
				Stream.filter(PageEvent.$is("FinishedLoad")),
				Stream.runHead,
				Effect.andThen(
					Effect.sync(() =>
						Overlay.guards.Intro(overlay)
							? introDeadline.restart(INTRO_START_DEADLINE_MS, Effect.sync(showWindow))
							: showWindow(),
					),
				),
			),
		)
		yield* ui.ready
		yield* overlayView.ready
		uiHost.loadUi(ui)
		uiHost.loadUi(
			overlayView,
			desktop.nativeToasts ? { ...OVERLAY_QUERY, nativeToasts: "1" } : OVERLAY_QUERY,
		)

		const incomplete = new Set<ProfileId>()
		for (const each of profiles) {
			if (!(yield* tabPersistence.restore(each))) incomplete.add(each.id)
			// The tab on screen may have come back in a split, whose other panes show with it.
			if (each === profile && each.activeTabId !== null) select(each.activeTabId)
			else publish()
		}
		tabPersistence.finishRestoring()
		// The Electron Bark's sign-ins, once, in the background (`electron-sign-ins.ts`): a Chromium page of a
		// profile that took some, opened before they arrived, loads again with them.
		yield* electronSignIns
			.migrate(
				userData,
				profiles
					.filter((each) => !each.private)
					.map((each) => ({ id: each.id, setCookie: each.session.setCookie })),
			)
			.pipe(
				Effect.tap((signedIn) =>
					Effect.sync(() => {
						for (const open of tabs.values())
							if (
								signedIn.includes(open.profile.id) &&
								usesChromium(open) &&
								open.contents !== null &&
								/^https?:/.test(open.contents.url())
							)
								open.contents.reload()
					}),
				),
				Effect.forkScoped,
			)
		const whenSettingsOpen = (run: () => void) =>
			Match.value(overlay).pipe(Match.tag("Settings", run), Match.orElse(constVoid))
		const sync = yield* makeSync({
			root: userData,
			restored: {
				sidebarsMissing: incomplete,
				profiles: profilesText !== undefined && readableProfiles(profilesText) === "Whole",
				themes: themesText !== undefined && savedThemes.readable(themesText) === "Whole",
				layout: layoutText !== undefined && savedLayout.readable(layoutText) === "Whole",
			},
			available: () => !profile.private && !tearingDown(),
			model: () => ({ profiles, tabs, themes: themes.themes, prefs }),
			addProfile: (meta) =>
				Effect.gen(function* () {
					const { owner, ready } = yield* startProfile(meta)
					runFork(ready.pipe(Effect.forkIn(owner.scope)))
				}).pipe(profileStarts.withPermit),
			apply: ({ metas, themes: custom, sidebars, prefs: settings }) => {
				for (const meta of metas) {
					const owner = profileOf(meta.id)
					if (!owner || owner.private) continue
					owner.name = meta.name
					owner.icon = meta.icon
					owner.themeId = meta.themeId
					applySidebar(owner, tabs, sidebars.get(meta.id), (url) =>
						addTab(owner, "Pinned", { url }),
					)
				}
				const retained = new Set(custom.map((theme) => theme.id))
				themes = normalize(
					addThemes(
						{
							themeId: profile.themeId,
							themes: themes.themes.filter((theme) => retained.has(theme.id)),
						},
						custom,
					),
				)
				if (settings.addressBar !== undefined) setAddressBar(settings.addressBar)
				if (settings.confirmQuit !== undefined) changeLayout({ confirmQuit: settings.confirmQuit })
				publish()
			},
			persist: () =>
				Effect.suspend(() => {
					// Include newly assigned pin ids in ordinary local durability before advancing the checkpoint.
					const writes = [
						storage.save(
							profilesFile,
							encodeSavedProfiles(savedProfilesOf(profiles, profile.id, lastPublic)),
						),
						storage.save(themesFile, savedThemes.write(themes)),
						storage.save(layoutFile, savedLayout.write(prefs)),
					]
					writes.push(tabPersistence.checkpoint)
					return Effect.all(writes).pipe(Effect.map((results) => results.every(Boolean)))
				}),
			publish: (status) => {
				syncStatus = status
				whenSettingsOpen(publish)
			},
		})
		const decodeSync = Schema.decodeUnknownOption(SyncRequest)
		yield* onMessages(Channel.sync, ({ page, fromUiDocument, fromMainFrame, payload }) => {
			if (page !== overlayView.page || !fromUiDocument || !fromMainFrame || profile.private) return
			whenSettingsOpen(() => {
				const request = decodeSync(payload)
				if (Option.isSome(request)) runFork(sync(request.value))
			})
		})
		yield* sync({ _tag: "Now" }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.forkScoped)

		// A page's edge changes without telling anyone (a header that turns solid on scroll, a theme toggled):
		// the tabs on screen are looked at again every so often.
		// Each check waits its interval first: at launch nothing has been on screen long enough to change.
		yield* Effect.suspend(() => Effect.forEach(shownTabs(), sampleEdge, { discard: true })).pipe(
			Effect.schedule(Schedule.spaced(EDGE_CHECK_MS)),
			Effect.forkScoped,
		)
		yield* Effect.sync(manageTabs).pipe(
			Effect.schedule(Schedule.spaced(LIFECYCLE_CHECK_MS)),
			Effect.forkScoped,
		)
		yield* Effect.sync(archiveIdleTabs).pipe(
			Effect.schedule(Schedule.spaced(ARCHIVE_CHECK_MS)),
			Effect.forkScoped,
		)
		// The live folders are read at once, then again every few minutes, for as long as the browser runs.
		yield* fetchLiveFolders.pipe(Effect.repeat(Schedule.spaced(LIVE_FOLDER_REFRESH)), Effect.forkScoped)
		desktop.guardQuit(guardDownloads)
		window.guardClose(guardDownloads)
		// A change saved on a delay is written before the browser quits.
		desktop.beforeQuit(() => {
			tabPersistence.flush()
			for (const each of profiles) each.mods.flush()
		})
		if (profile.order.length === 0) openTab(profile, yield* StartUrl, true, "Today")
		// The first launch's onboarding offers what Arc and Chrome and its kind have, so both are read while
		// the intro plays.
		if (introduces) {
			arcImport.rescan()
			chromiumImport.rescan()
		}
		// Links from other apps, the one that launched Bark first, each in a Little Arc of its own.
		incomingLinks.take(openLittleArc)

		const cycle = (step: number) => {
			const { order, activeTabId } = profile
			if (activeTabId === null || order.length === 0) return
			const at = order.findIndex((placed) => placed.id === activeTabId)
			const next = order[(at + step + order.length) % order.length]
			if (next !== undefined) select(next.id)
		}

		/**
		 * Sends the active tab to `zone`, or back to Today when it is already there. A tab it sends back to
		 * the zone it last took it out of goes back where it was there (and in Pinned, in its folder, while
		 * that folder is still there); anywhere else it goes at the end.
		 */
		const toggleActiveZone = (zone: TabZone) => {
			const placed = profile.activeTabId === null ? undefined : placeOf(profile.activeTabId)
			const owner = placed === undefined ? undefined : tabs.get(placed.id)?.profile
			if (placed === undefined || owner === undefined) return
			const target = placed.zone === zone ? "Today" : zone
			const back = leftPlaces.get(placed.id)
			const lead = splitWith(placed.id)?.tabs[0] ?? placed.id
			const left = placeInZone(owner.order, lead)
			if (left !== undefined) {
				const folder = left.zone === "Pinned" ? (parentOf(owner.pinnedTree, lead) ?? null) : null
				const siblings =
					folder === null
						? owner.pinnedTree
						: (findFolder(owner.pinnedTree, folder)?.children ?? [])
				const inFolder = Math.max(
					0,
					siblings.findIndex((node) => node.id === lead),
				)
				leftPlaces.set(placed.id, { ...left, folder, inFolder })
			}
			if (back?.zone !== target) return move(placed.id, target, Infinity)
			if (
				target === "Pinned" &&
				(back.folder === null || findFolder(owner.pinnedTree, back.folder) !== undefined)
			)
				return movePinnedTab(placed.id, back.folder, back.inFolder)
			move(placed.id, target, back.index)
		}

		/**
		 * The theme editor and the downloads open from the sidebar's foot, so each brings the sidebar back if
		 * it is hidden.
		 */
		const runFootAction = (id: "EditTheme" | "ImportArcThemes" | "ShowDownloads") => {
			const closing = Match.value({ id, overlay }).pipe(
				Match.when({ id: "EditTheme", overlay: { _tag: "ThemeEditor" } }, () => true),
				Match.when(
					{ id: "ShowDownloads", overlay: { _tag: "Downloads", expanded: true } },
					() => true,
				),
				Match.orElse(() => false),
			)
			if (closing) return closeOverlay()
			if (!prefs.sidebarVisible) toggleSidebar()
			Match.value(id).pipe(
				Match.when("EditTheme", () => openOverlay(Overlay.cases.ThemeEditor.make({}))),
				Match.when("ImportArcThemes", () => void runFork(importArcThemes)),
				Match.when("ShowDownloads", () => openDownloads(null, true)),
				Match.exhaustive,
			)
		}

		/**
		 * Runs an action the user asked for, from the app menu, the sidebar or the palette. In a Little Arc a
		 * page's shortcuts act on its page, and any other brings the main window forward; over Peek they act
		 * on the page in Peek, and ⌘W closes it. `reopenable` says whether the tabs it closes are ones ⇧⌘T
		 * brings back: an agent's are not.
		 */
		const runUserAction = (id: ActionId, from: ActionSource, reopenable: boolean): void => {
			if (!actionSupported(id, { unsupported })) return
			if (!profile.private) telemetry.record(actionUsage(id, from))
			const panel = [...modWindows.values()].find((each) => each.window === windowHost.focusedWindow())
			if (panel) {
				if (id === "CloseTab") return panel.window.close()
				if (isPageAction(id)) return
				window.activate()
			}
			const little = focusedLittleArc()
			if (little !== undefined) {
				// ⌘O, as in Arc: the page moves into the main window as a tab.
				if (id === "OpenInTab") return openLittleArcInWindow(little.id)
				if (id === "CopyUrl") return copyLittleArcUrl(little, "CopiedUrl")
				if (id === "CopyMarkdownUrl") return copyLittleArcUrl(little, "CopiedMarkdownUrl")
				if (isPageAction(id))
					return runPageAction(little.view.page, id, () => little.window.close(), little.owner)
				window.show()
				window.focus()
			} else if (Overlay.guards.Peek(overlay) && peek !== null && isPageAction(id)) {
				return runPageAction(peek.view.page, id, closeOverlay, peek.owner)
			}
			runAction(id, reopenable)
		}

		// During wake or the first navigation, the page URL is still empty. Copy the address
		// shown by the sidebar, as the tab's Copy Link menu item does.
		const copyShownUrl = (kind: "CopiedUrl" | "CopiedMarkdownUrl") => {
			const shown = shownTab()
			if (!shown) return
			const url = urlOf(shown)
			if (!url) return
			desktop.writeText(kind === "CopiedUrl" ? url : markdownLink(titleOf(shown), url))
			showToast(kind)
		}

		/**
		 * What each of the browser's actions does on the main window, given its active tab's page `tab`;
		 * `reopenable` says whether a tab it closes is one ⇧⌘T brings back.
		 */
		const actions = {
			NewTab: () => openPalette("NewTab"),
			OpenLocation: () => openPalette("CurrentTab"),
			CloseTab: (_, reopenable) => {
				if (profile.activeTabId !== null) closeAsking(profile.activeTabId, reopenable)
			},
			ReopenClosedTab: reopenClosedTab,
			OpenInTab: openPeekInTab,
			OpenInOtherEngine: () => {
				const page = trialPage()
				if (page) openInOtherEngine(page)
			},
			ToggleSiteEngine: toggleSiteEngine,
			DuplicateTab: (tab) => {
				if (tab !== undefined) openTab(profile, tab.url(), true, "Today")
			},
			CopyUrl: () => copyShownUrl("CopiedUrl"),
			CopyMarkdownUrl: () => copyShownUrl("CopiedMarkdownUrl"),
			Reload: (tab) => tab?.reload(),
			ReloadWithoutCache: (tab) => tab?.reloadIgnoringCache(),
			ClearCache: () => clearCache(profile, undefined),
			ClearCacheAndReload: (tab) => {
				const shown = shownTab()
				const page = tab ?? (shown === undefined ? undefined : wake(shown).page)
				if (page !== undefined) clearCache(profile, page)
			},
			GoBack: (tab) => tab?.goBack(),
			GoForward: (tab) => tab?.goForward(),
			NextTab: () => cycle(1),
			PreviousTab: () => cycle(-1),
			// Cmd+D: pins a Today tab, and sends a Pinned one back to Today.
			TogglePin: () => toggleActiveZone("Pinned"),
			ToggleFavorite: () => toggleActiveZone("Favorite"),
			// Cleared, the Today tabs go to the Archive, where they can be found again, and ⇧⌘T brings them
			// back as it does any other closed tab. As in Arc, the tab in front stays, and with it the rest of
			// its split.
			ClearToday: (_, reopenable) =>
				archive(
					profile,
					clearedToday(profile.order, profile.splits, profile.activeTabId).map(
						(placed) => placed.id,
					),
					"Cleared",
					reopenable,
				),
			ShowHistory: () => {
				if (!profile.private) toggleOverlay(Overlay.cases.History.make({}))
			},
			ShowArchive: () => toggleOverlay(Overlay.cases.Archive.make({})),
			NewProfile: newProfile,
			NextProfile: () => stepProfile(1),
			PreviousProfile: () => stepProfile(-1),
			ToggleSidebar: toggleSidebar,
			SwitchAddressBar: switchAddressBar,
			ResetSidebarWidth: () => {
				resize(SIDEBAR_WIDTH)
				saveLayout()
			},
			EditTheme: () => runFootAction("EditTheme"),
			ImportArcThemes: () => runFootAction("ImportArcThemes"),
			ShowDownloads: () => runFootAction("ShowDownloads"),
			ToggleFullScreen: () => window.setFullScreen(!window.isFullScreen()),
			PictureInPicture: (tab) => {
				if (!engine.capabilities.pictureInPicture) return
				const id = profile.activeTabId
				if (tab === undefined || id === null) return
				autoPictured.delete(id)
				void runFork(togglePictureInPicture(tab))
			},
			OpenDevTools: (tab) => tab?.openDevTools(),
			OpenUiDevTools: () => ui.page.openDevTools(true),
			ImportFromArc: openArcImport,
			ImportArcShortcuts: () => void runFork(importArcShortcuts),
			ImportBookmarks: openChromiumImport,
			ToggleAgentControl: toggleAgentControl,
			InstallCommandLineTool: installCommandLineTool,
			NewPullRequestsFolder: () => addLiveFolder(profile, "GitHubPullRequests"),
			NewFolder: newFolder,
			PlayIntro: () => playIntro(false),
			ShowOnboarding: () => playIntro(true),
			FindInPage: openFind,
			FindNext: () => findAgain(true),
			FindPrevious: () => findAgain(false),
			MakeDefaultBrowser: makeDefaultBrowser,
			// The sidebar's foot says how the check goes, or has Restart to Update, so it shows.
			CheckForUpdates: () => {
				if (!prefs.sidebarVisible) toggleSidebar()
				updater.check()
			},
			// Restarting cancels downloads as quitting does, so it asks about them first.
			RestartToUpdate: () => afterAskingAboutDownloads(updater.restart),
			// ⌃⇧=: the palette picks what opens beside the page, a new tab or an open one.
			SplitView: () => openPalette("Split"),
			SeparateSplit: () => {
				const split = profile.activeTabId === null ? undefined : splitWith(profile.activeTabId)
				if (split !== undefined) separateSplit(profile, split.id)
			},
			ZoomIn: () => zoomShown("In"),
			ZoomOut: () => zoomShown("Out"),
			ActualSize: () => zoomShown("Reset"),
			ViewSource: (tab) => {
				if (tab !== undefined && originOf(tab.url()) !== null)
					openTab(profile, `view-source:${tab.url()}`, true, "Today")
			},
			Print: (tab) => tab?.print(),
			ShowShortcuts: () => toggleOverlay(Overlay.cases.Shortcuts.make({})),
			SendFeedback: () => toggleOverlay(Overlay.cases.Feedback.make({ sending: false, failed: false })),
			NewPrivateProfile: newPrivateProfile,
			ClosePrivateProfile: () => void runFork(closePrivateProfile()),
			ShowSettings: () => toggleOverlay(Overlay.cases.Settings.make({ section: null })),
			ClearBrowsingData: () => openOverlay(Overlay.cases.Settings.make({ section: "Privacy" })),
			ManageExtensions: () => openOverlay(Overlay.cases.Settings.make({ section: "Extensions" })),
			ChangeAppIcon: () => openOverlay(Overlay.cases.Settings.make({ section: "Appearance" })),
			AddExtension: () => void openTab(profile, WEB_STORE_URL, true, "Today"),
			TakeScreenshot: () =>
				void runFork(
					captureSite.pipe(
						Effect.andThen((taken) =>
							taken ? Effect.sync(() => showToast("CopiedScreenshot")) : Effect.void,
						),
					),
				),
		} satisfies Record<ActionId, (tab: Page | undefined, reopenable: boolean) => void>

		/** Runs one of the browser's actions on the main window and its active tab. */
		const runAction = (id: ActionId, reopenable: boolean): void => {
			if (!actionAvailable(id, state())) return
			// Any action but the two that open the palette ends it, as picking the action in it would. The
			// site controls stay, showing what the action did to the site.
			Match.value(id).pipe(
				Match.whenOr("NewTab", "OpenLocation", "SplitView", constVoid),
				Match.orElse(() => closeIfShowing("Palette")),
			)
			actions[id](active(), reopenable)
		}

		shortcutsReady = true
		telemetry.record(launchUsage(state()))
		// What kind of process went and why, and nothing of what it showed.
		yield* forEachEvent(
			engine.processesGone,
			(gone) =>
				Effect.logWarning(`A ${gone.process} process went: ${gone.reason}`).pipe(
					Effect.andThen(
						Effect.sync(() => telemetry.record(processGoneUsage(gone.process, gone.reason))),
					),
				),
			"A process going",
		).pipe(Effect.forkScoped)

		return {
			stepTabSwitcher,
			finishTabSwitcher,
			cancelTabSwitcher,
			switchingTabs: () => Overlay.guards.TabSwitcher(overlay),
			reloadShortcuts,
			/** Runs an action from the app menu: on a Little Arc's or Peek's page when that is in front. */
			runUserAction: (id: ActionId, from: ActionSource) => runUserAction(id, from, true),
			/**
			 * Runs an action an agent asked for, as the UI's would run. The tabs it closes stay out of the ones
			 * ⇧⌘T brings back, which are the user's.
			 */
			runAgentAction: (id: ActionId) => runUserAction(id, "Ui", false),
			/** ⌘Q from the app menu: asks first unless Settings says not to. */
			requestQuit: () => void runFork(requestQuit),
			/** Says something the host has to say in a toast, such as a part of its window that failed. */
			showToast: (kind: ToastKind) => showToast(kind),
			run,
			state,
			/** The state as agents see it: none of the Private profile (`private.ts`). */
			agentState: () =>
				agentView(state(), {
					tabs: new Set(
						[...tabs.values()].flatMap((open) => (open.profile.private ? [open.id] : [])),
					),
					downloads: downloads.privateIds(),
				}),
			/** Whether the Private profile is on screen, where agents do not act. */
			privateOnScreen: () => profile.private,
			/** Whether the tab is the Private profile's, which agents cannot see. */
			isPrivateTab: (id: TabId) => tabs.get(id)?.profile.private === true,
			window,
			activateExtension,
			/** Where the extension popup on screen is in the window, in points: nothing when none is. */
			extensionPopupBounds: (): Rect | undefined => extensionPopup?.bounds,
			onPopup: (listener: (session: Session, popup: ExtensionPopup, scope: Scope.Scope) => void) => {
				popupListeners.add(listener)
				return () => popupListeners.delete(listener)
			},
			/** The session of the profile on screen. */
			session: () => profile.session,
			/**
			 * The session of the tab's profile, or of the profile on screen, for an agent: never the Private
			 * profile's, whose cookies are not the agent's to use.
			 */
			sessionOf: (id: TabId | undefined) => {
				const owner = (id === undefined ? undefined : tabs.get(id)?.profile) ?? profile
				return (owner.private ? publicProfile() : owner).session
			},
			/** A tab's page for an agent; the Private profile's tabs have none. */
			contentsOf: (id: TabId) => (tabs.get(id)?.profile.private === true ? undefined : contentsOf(id)),
			/** Includes sleeping tabs and tabs in profiles other than the one on screen. */
			hasTabs: () => tabs.size > 0,
			/** The active tab for an agent: none while the Private profile is on screen. */
			activeTabId: () => (profile.private ? null : profile.activeTabId),
			/** Opens a tab in the profile on screen and gives its id; `run(OpenTab)` cannot. */
			openTab: (url: string, activate: boolean, zone: TabZone) =>
				openTab(profile, url, activate, zone).id,
			select,
			selectTabAt,
			selectProfileAt,
			/** An agent's close: its tabs stay out of the ones ⇧⌘T brings back. */
			close: (id: TabId) => close(id, false),
			move,
			setSitePermission,
			zoomSite,
			setSiteMuted,
			mods: () => profile.mods,
			/** The boosts of the profile on screen. */
			boosts: () => profile.boosts,
			saveBoost: (boost: Boost) => saveBoost(boost, profile),
			/** The boost for exactly `host` in the profile on screen, or a new, unsaved one. */
			boostForHost: (host: string) => boostForHost(host, profile),
			deleteBoost: (id: BoostId) => deleteBoost(id, profile),
			clearSiteData,
			setExtensionPinned,
			installExtension: (id: string) => publicProfile().session.extensions.install(id),
			uninstallExtension: (id: string) => profile.session.extensions.uninstall(id),
			/** What an extension of the profile on screen logged, after entry `since`. */
			extensionLogs: (id: string, since: number) => profile.session.extensions.logs(id, since),
			/** Whether a download from this page may go ahead; see `admitDownload`. */
			onDownload: (gate: (contents: Page) => Effect.Effect<boolean>) => {
				admitDownload = gate
			},
			setAgent,
			createGroup,
			addToGroup,
			ungroup,
			/** An agent's close of a group: its tabs stay out of the ones ⇧⌘T brings back. */
			closeGroup: (id: GroupId) => closeGroup(id, false),
			groupOf,
			/** Calls `listener` after every change to the state; gives back how to stop. */
			onChange: (listener: () => void) => {
				listeners.add(listener)
				return () => listeners.delete(listener)
			},
			/** Calls `listener` when the user presses Stop on the agents. */
			onStopAgents: (listener: () => void) => {
				stopListeners.add(listener)
				return () => stopListeners.delete(listener)
			},
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
