import { actionAvailable, ACTIONS, type ActionId, actionOf, type BrowserState } from "@bark/protocol"
import { Effect } from "effect"
import { app, dialog, Menu, type MenuItemConstructorOptions, nativeImage } from "electron"
import { join } from "node:path"
import { appShortcuts, planShortcutImport } from "./arc-shortcut-file.ts"
import { macShortcuts } from "./shortcuts.ts"
import { nativeWindow } from "./engine/electron/natives.ts"
import { controlDown } from "./engine/electron/floating-pip.ts"
import { onPageShortcut } from "./engine/electron/pages.ts"
import { Browser } from "./browser.ts"
import { clickExtensionButton } from "./extension-button.ts"

/**
 * The browser's keyboard shortcuts, as Electron accelerators. The actions themselves, with their names
 * and how each shortcut is written for the user, are `ACTIONS` in `@bark/protocol`.
 */
const ACCELERATORS = {
	NewTab: "CmdOrCtrl+T",
	OpenLocation: "CmdOrCtrl+L",
	CloseTab: "CmdOrCtrl+W",
	ReopenClosedTab: "CmdOrCtrl+Shift+T",
	DuplicateTab: undefined,
	CopyUrl: "CmdOrCtrl+Shift+C",
	CopyMarkdownUrl: "Alt+Shift+CmdOrCtrl+C",
	OpenInTab: "CmdOrCtrl+O",
	OpenInOtherEngine: undefined,
	ToggleSiteEngine: undefined,
	Reload: "CmdOrCtrl+R",
	ReloadWithoutCache: "CmdOrCtrl+Shift+R",
	ClearCache: undefined,
	ClearCacheAndReload: "Alt+Shift+CmdOrCtrl+R",
	GoBack: "CmdOrCtrl+[",
	GoForward: "CmdOrCtrl+]",
	// ⌘= is the key under +, which macOS matches the menu's shortcut on; ⌘+ (with ⇧) is a hidden item in the View menu.
	ZoomIn: "CmdOrCtrl+=",
	ZoomOut: "CmdOrCtrl+-",
	ActualSize: "CmdOrCtrl+0",
	ViewSource: "Alt+CmdOrCtrl+U",
	Print: "CmdOrCtrl+P",
	TakeScreenshot: "CmdOrCtrl+Shift+2",
	NextTab: "Ctrl+Tab",
	PreviousTab: "Ctrl+Shift+Tab",
	TogglePin: "CmdOrCtrl+D",
	ToggleFavorite: undefined,
	ClearToday: undefined,
	ShowArchive: undefined,
	ShowHistory: "CmdOrCtrl+Y",
	NewProfile: undefined,
	NewPrivateProfile: "Shift+CmdOrCtrl+N",
	ClosePrivateProfile: undefined,
	NextProfile: "Alt+CmdOrCtrl+Right",
	PreviousProfile: "Alt+CmdOrCtrl+Left",
	ToggleSidebar: "CmdOrCtrl+S",
	ResetSidebarWidth: undefined,
	SwitchAddressBar: undefined,
	EditTheme: undefined,
	ImportArcThemes: undefined,
	ShowDownloads: "CmdOrCtrl+Shift+J",
	PlayIntro: undefined,
	ShowOnboarding: undefined,
	ShowShortcuts: "CmdOrCtrl+/",
	SendFeedback: "Alt+CmdOrCtrl+F",
	ShowSettings: "CmdOrCtrl+,",
	ClearBrowsingData: "Shift+CmdOrCtrl+Backspace",
	ToggleFullScreen: process.platform === "darwin" ? "Ctrl+Cmd+F" : "F11",
	PictureInPicture: "Alt+CmdOrCtrl+P",
	OpenDevTools: "Alt+CmdOrCtrl+I",
	OpenUiDevTools: "Alt+Shift+CmdOrCtrl+I",
	ImportFromArc: undefined,
	ImportBookmarks: undefined,
	ToggleAgentControl: undefined,
	InstallCommandLineTool: undefined,
	NewPullRequestsFolder: undefined,
	FindInPage: "CmdOrCtrl+F",
	FindNext: "CmdOrCtrl+G",
	FindPrevious: "Shift+CmdOrCtrl+G",
	MakeDefaultBrowser: undefined,
	NewFolder: "Alt+CmdOrCtrl+N",
	// ⌃⇧= types "+", which is the key macOS matches the menu's shortcut on.
	SplitView: "Ctrl+Plus",
	SeparateSplit: undefined,
	CheckForUpdates: undefined,
	RestartToUpdate: undefined,
	AddExtension: undefined,
	ManageExtensions: undefined,
	ChangeAppIcon: undefined,
} satisfies Record<ActionId, string | undefined>

const separator: MenuItemConstructorOptions = { type: "separator" }

/** As in Arc: ⌘1 to ⌘8 go to the tab at that place in the sidebar, and ⌘9 to the last one. */
const TAB_SHORTCUTS = 8
/** And ⌃1 to ⌃9 go to the profile at that place, as Arc's do to its spaces. */
const PROFILE_SHORTCUTS = 9
const places = (count: number) => Array.from({ length: count }, (_, index) => index)

/** An extension's icon in the Extensions menu, in points; it is drawn from one twice that in pixels. */
const EXTENSION_ICON_POINTS = 16

/** What the app menu shows, which it is built again for when any of it changes. */
const menuKey = (state: BrowserState) =>
	JSON.stringify([
		state.activeProfileId,
		state.profiles.map(({ id, name }) => [id, name]),
		state.extensions.map(({ id, name }) => [id, name]),
		ACTIONS.map(({ id }) => (actionAvailable(id, state) ? 1 : 0)),
	])

/** Escapes `&` in menu labels off macOS, where Windows and Linux read it as a mnemonic. */
const menuLabel = (text: string, mac: boolean) => (mac ? text : text.replaceAll("&", "&&"))

/**
 * The app menu. Its accelerators are the browser's keyboard shortcuts, and they work wherever focus is:
 * in the UI, in a tab or in the command palette.
 */
export const installMenu = Effect.gen(function* () {
	const browser = yield* Browser
	const runFork = Effect.runForkWith(yield* Effect.context<never>())
	const mac = process.platform === "darwin"
	let bindings = browser.state().shortcuts
	let shortcuts = mac ? macShortcuts(bindings) : undefined
	// AppKit can handle a menu equivalent before Chromium receives its keyDown. Both
	// paths enter here. A consumed before-input-event suppresses the native menu action.
	const focused = () => !browser.window.isDestroyed() && nativeWindow(browser.window).isFocused()
	let watch: ReturnType<typeof setInterval> | undefined
	const stopWatching = () => {
		if (watch !== undefined) clearInterval(watch)
		watch = undefined
	}
	const step = (direction: 1 | -1) => {
		// AppKit can dispatch a completed key equivalent after Control is already up.
		// In that case select directly, without opening a view or leaking through to cycle().
		if (!browser.switchingTabs() && (controlDown() === false || !focused()))
			return browser.stepTabSwitcher(direction, true)
		if (!focused() || !browser.stepTabSwitcher(direction)) return false
		if (watch === undefined) {
			watch = setInterval(() => {
				if (!browser.switchingTabs()) return stopWatching()
				if (!focused()) browser.cancelTabSwitcher()
				else if (controlDown() === false) browser.finishTabSwitcher()
			}, 16)
		}
		return true
	}
	if (shortcuts) {
		const clear = onPageShortcut((input) => {
			const open = browser.switchingTabs()
			if (open && input.type === "keyUp" && input.key === "Control" && !input.control) {
				if (focused()) browser.finishTabSwitcher()
				else browser.cancelTabSwitcher()
				return true
			}
			if (open && input.type === "keyDown" && input.key === "Escape") {
				browser.cancelTabSwitcher()
				return true
			}
			if (
				open &&
				input.type === "keyDown" &&
				input.code === "KeyW" &&
				input.control &&
				!input.meta &&
				!input.shift &&
				!input.alt &&
				!shortcuts?.match(input)
			) {
				if (!input.isAutoRepeat && !input.isComposing) browser.closeSwitchTarget()
				return true
			}
			const direction = shortcuts?.switchStep(input, open)
			if (direction) return step(direction)
			const id = shortcuts?.match(input)
			if (!id || !actionAvailable(id, browser.state())) return false
			browser.runUserAction(id, "Menu")
			return true
		})
		yield* Effect.addFinalizer(() =>
			Effect.sync(() => {
				clear()
				stopWatching()
			}),
		)
	}
	const importKeys = async () => {
		try {
			const system = await appShortcuts(
				join(app.getPath("home"), "Library/Preferences/company.thebrowser.Browser.plist"),
			)
			const plan = await planShortcutImport(
				join(app.getPath("appData"), "Arc"),
				app.getPath("userData"),
				system,
			)
			const changed = plan.changes.length
			const detail = [
				changed
					? `${changed} actions across all profiles. Bark backs up existing shortcuts first.`
					: "No bindings will change.",
			]
			if (plan.unsupported.length)
				detail.push("Partial or unavailable in Bark", plan.unsupported.join(", "))
			const choice = await dialog.showMessageBox({
				message: changed
					? "Import keyboard shortcuts from Arc?"
					: "Arc keyboard shortcuts are up to date",
				detail: detail.join("\n\n"),
				buttons: changed ? ["Import", "Cancel"] : ["OK"],
				cancelId: changed ? 1 : 0,
			})
			if (choice.response !== 0 || !changed) return
			await plan.apply()
			void runFork(browser.reloadShortcuts)
		} catch (error) {
			dialog.showErrorBox(
				"Could not import Arc shortcuts",
				error instanceof Error
					? error.message
					: "Check the Arc profile and your Bark shortcuts file.",
			)
		}
	}
	const tabItems: Array<MenuItemConstructorOptions> = [
		...places(TAB_SHORTCUTS).map((index) => ({
			label: `Tab ${index + 1}`,
			accelerator: `CmdOrCtrl+${index + 1}`,
			click: () => browser.selectTabAt(index),
		})),
		{ label: "Last Tab", accelerator: "CmdOrCtrl+9", click: () => browser.selectTabAt(-1) },
	]
	const build = (state: BrowserState) => {
		const item = (id: ActionId, label = actionOf(id).title): MenuItemConstructorOptions => ({
			label: menuLabel(label, mac),
			accelerator: shortcuts?.accelerators.has(id)
				? shortcuts.accelerators.get(id)?.[0]
				: ACCELERATORS[id],
			enabled: actionAvailable(id, state),
			click: (entry, _window, event) => {
				if (
					mac &&
					(event.triggeredByAccelerator || !entry.visible) &&
					(id === "NextTab" || id === "PreviousTab") &&
					(entry.accelerator === "Ctrl+Tab" || entry.accelerator === "Ctrl+Shift+Tab") &&
					step(id === "NextTab" ? 1 : -1)
				)
					return
				browser.runUserAction(id, "Menu")
			},
		})
		// Secondary shortcuts remain active when no Chromium view has focus. These three
		// actions are palette-only, so all their configured equivalents need hidden items.
		const aliases: MenuItemConstructorOptions[] = []
		for (const [id, keys] of shortcuts?.accelerators ?? []) {
			const paletteOnly = id === "ClearCache" || id === "OpenInOtherEngine" || id === "ToggleSiteEngine"
			for (const accelerator of keys.slice(paletteOnly ? 0 : 1)) {
				// AppKit matches NSUserKeyEquivalents by title, including hidden menu items.
				// Give each alias a distinct title so a system override cannot replace it.
				aliases.push({
					...item(id, `${actionOf(id).title} (${accelerator})`),
					accelerator,
					visible: false,
					acceleratorWorksWhenHidden: true,
				})
			}
		}
		const profileItems: Array<MenuItemConstructorOptions> = state.profiles
			.slice(0, PROFILE_SHORTCUTS)
			.map((each, index) => ({
				label: menuLabel(each.name, mac),
				type: "checkbox",
				checked: each.id === state.activeProfileId,
				accelerator: `Ctrl+${index + 1}`,
				click: () => browser.selectProfileAt(index),
			}))
		/**
		 * As in Arc: the profile on screen's extensions by name, each with its icon, which click its toolbar
		 * button (its popup opens at the top right of the tab), then adding and managing them.
		 */
		const session = browser.session()
		const installed = state.extensions
			.toSorted((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
			.map(({ id, name }): MenuItemConstructorOptions => {
				const png = session.extensions.icon(id, EXTENSION_ICON_POINTS * 2)
				const clicked: MenuItemConstructorOptions = {
					label: menuLabel(name, mac),
					click: () => {
						browser.window.show()
						browser.window.focus()
						void runFork(
							clickExtensionButton(browser, id).pipe(
								Effect.tapError(({ cause }) =>
									Effect.logWarning(`Could not click ${name}'s button`, cause),
								),
								Effect.ignore,
							),
						)
					},
				}
				return png === undefined
					? clicked
					: {
							...clicked,
							icon: nativeImage.createFromBuffer(Buffer.from(png), { scaleFactor: 2 }),
						}
			})
		const extensionsSubmenu: MenuItemConstructorOptions = {
			label: "Extensions",
			submenu: [
				...(installed.length > 0 ? installed : [{ label: "No Extensions", enabled: false }]),
				separator,
				item("AddExtension"),
				item("ManageExtensions"),
			],
		}
		// Not the `quit` role: ⌘Q / Ctrl+Q asks first, as Arc and Dia do (`requestQuit`).
		const quitItem: MenuItemConstructorOptions = {
			label: "Quit Bark",
			accelerator: "CmdOrCtrl+Q",
			click: () => browser.requestQuit(),
		}
		const appMenu: ReadonlyArray<MenuItemConstructorOptions> = mac
			? [
					// The standard app menu, written out to hold Check for Updates… under About and Settings… under
					// those, as macOS apps do.
					{
						role: "appMenu",
						submenu: [
							{ role: "about" },
							item("CheckForUpdates"),
							separator,
							item("ShowSettings"),
							item("ChangeAppIcon"),
							item("ClearBrowsingData"),
							separator,
							{ role: "services" },
							separator,
							{ role: "hide" },
							{ role: "hideOthers" },
							{ role: "unhide" },
							separator,
							quitItem,
						],
					},
				]
			: []
		return Menu.buildFromTemplate([
			...appMenu,
			{
				label: "File",
				submenu: [
					item("NewTab"),
					item("NewPrivateProfile"),
					item("OpenLocation"),
					separator,
					item("CloseTab"),
					item("ReopenClosedTab"),
					item("DuplicateTab"),
					item("CopyUrl"),
					item("CopyMarkdownUrl"),
					...aliases,
					item("TakeScreenshot"),
					item("OpenInTab"),
					separator,
					item("Print"),
					separator,
					item("ImportFromArc"),
					...(mac
						? [{ label: "Import Keyboard Shortcuts from Arc…", click: () => void importKeys() }]
						: []),
					item("ImportBookmarks"),
					item("MakeDefaultBrowser"),
					...(mac
						? []
						: [separator, item("ShowSettings"), item("ClearBrowsingData"), separator, quitItem]),
				],
			},
			// The standard Edit menu, written out to hold Find as macOS apps do.
			{
				label: "Edit",
				submenu: [
					{ role: "undo" },
					{ role: "redo" },
					separator,
					{ role: "cut" },
					{ role: "copy" },
					{ role: "paste" },
					...(mac
						? [
								{
									role: "pasteAndMatchStyle",
									accelerator: bindings ? "Shift+Cmd+V" : undefined,
								} satisfies MenuItemConstructorOptions,
							]
						: []),
					{ role: "delete" },
					{ role: "selectAll" },
					separator,
					{ label: "Find", submenu: [item("FindInPage"), item("FindNext"), item("FindPrevious")] },
					...(mac
						? [
								separator,
								{
									label: "Speech",
									submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
								} satisfies MenuItemConstructorOptions,
							]
						: []),
				],
			},
			{
				label: "View",
				submenu: [
					item("ToggleSidebar"),
					item("ResetSidebarWidth"),
					item("SwitchAddressBar"),
					separator,
					item("EditTheme"),
					item("ImportArcThemes"),
					separator,
					item("ShowDownloads"),
					separator,
					item("Reload"),
					item("ReloadWithoutCache"),
					item("ClearCacheAndReload"),
					item("GoBack"),
					item("GoForward"),
					separator,
					item("ActualSize"),
					item("ZoomIn"),
					// ⌘+ typed with ⇧ zooms in too, as in every browser; the menu shows ⌘= once.
					...(shortcuts?.accelerators.has("ZoomIn")
						? []
						: [
								{
									...item("ZoomIn"),
									accelerator: "CmdOrCtrl+Plus",
									visible: false,
									acceleratorWorksWhenHidden: true,
								},
							]),
					item("ZoomOut"),
					separator,
					item("ViewSource"),
					item("OpenDevTools"),
					item("OpenUiDevTools"),
					item("ToggleAgentControl"),
					...(mac ? [item("InstallCommandLineTool")] : []),
					separator,
					item("PictureInPicture"),
					item("ToggleFullScreen"),
				],
			},
			// Arc's order: its spaces, which are Bark's profiles, then its tabs, Archive and extensions.
			{
				label: "Profiles",
				submenu: [
					item("NextProfile"),
					item("PreviousProfile"),
					{ label: "Go to Profile", submenu: profileItems },
					separator,
					item("NewProfile"),
					item("NewPrivateProfile"),
					item("ClosePrivateProfile"),
				],
			},
			{
				label: "Tabs",
				submenu: [
					item("NextTab"),
					item("PreviousTab"),
					{ label: "Go to Tab", submenu: tabItems },
					separator,
					item("TogglePin"),
					item("ToggleFavorite"),
					separator,
					item("NewFolder"),
					item("SplitView"),
					item("SeparateSplit"),
					separator,
					item("NewPullRequestsFolder"),
				],
			},
			{
				label: "Archive",
				submenu: [
					item("ShowHistory"),
					item("ShowArchive", "Show Archive"),
					separator,
					item("ClearToday"),
				],
			},
			extensionsSubmenu,
			// Labelled, as every menu here is, for the unified top bar to open it by name (`popupAppMenu`).
			{ role: "windowMenu", label: "Window" },
			{
				role: "help",
				label: "Help",
				submenu: [
					item("ShowShortcuts"),
					item("SendFeedback"),
					separator,
					item("ShowOnboarding"),
					item("PlayIntro"),
					...(mac
						? []
						: [
								separator,
								item("CheckForUpdates"),
								{ role: "about" } satisfies MenuItemConstructorOptions,
							]),
				],
			},
		])
	}
	let shown = menuKey(browser.state())
	Menu.setApplicationMenu(build(browser.state()))
	// The menu follows the profile on screen, its extensions, and which actions are available.
	const stop = browser.onChange(() => {
		const state = browser.state()
		const key = menuKey(state)
		if (key === shown && state.shortcuts === bindings) return
		if (mac && state.shortcuts !== bindings) {
			bindings = state.shortcuts
			shortcuts = macShortcuts(bindings)
		}
		shown = key
		Menu.setApplicationMenu(build(state))
	})
	yield* Effect.addFinalizer(() => Effect.sync(stop))
})
