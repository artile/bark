/**
 * Live page & engine lifecycle: waking sleeping tabs into native `View`s, attaching page event streams
 * (`attach`), engine switching (`switchPage` + cookie/storage carry), `beforeunload` and quit negotiation
 * (`closeAsking` / `letPagesGoForQuit`), hangs, untrusted/client certificates, device/display/pairing
 * choosers, context menus, snapshots, edge colour sampling, favicon tints, and page fullscreen.
 */
import { withoutTab } from "@bark/browser-state/tabs"
import {
	type ContextMenuRequest,
	type DeviceRequest,
	type DisplayRequest,
	type EngineName,
	forEachEvent,
	type Frame,
	type Page,
	PageEvent,
	type PageMenu,
	type PageMenuContext,
	type PressKeys,
	type StorageTransfer,
	type View,
} from "@bark/engine"
import { Desktop, MenuItem } from "@bark/engine/desktop"
import {
	type BrowserState,
	DEFAULT_PROFILE_ID,
	Overlay,
	PageProblem,
	type TabId,
	type ThemeColor,
} from "@bark/protocol"
import { Context, Deferred, Effect, Exit, type Fiber, Layer, Match, Option, Semaphore, Stream } from "effect"
import { join } from "node:path"
import { historyOf, live, type OpenTab, type Profile, thaw, titleOf, urlOf } from "../browser-model.ts"
import { tintOfIcon } from "../favicon-tint.ts"
import { isWebLink, opensFromPage, sameSite } from "../link-sites.ts"
import { edgeColorOf, PAGE_EDGE_HEIGHT } from "../page-color.ts"
import { pinOnPage, previousTab, samePage } from "../pinned-page.ts"
import { keepsSnapshot, SNAPSHOT_DIR, SNAPSHOT_MAX_WIDTH, snapshotName } from "../snapshots.ts"
import { Storage } from "../storage.ts"
import { nextEngine, toggledEngine } from "../site-engines.ts"
import { switchedHistory, webAddress } from "../web-address.ts"
import { BrowserPrefs } from "./BrowserPrefs.ts"
import { BrowserRuntime } from "./BrowserRuntime.ts"
import { makeEngineAsks } from "./engine-asks.ts"
import { makeHangQuestions } from "./hang-questions.ts"
import { ProfileRegistry } from "./ProfileRegistry.ts"
import { TabStore } from "./TabStore.ts"
import { WindowChrome } from "./WindowChrome.ts"

const MOD_MENU = "Bark mods"
const UNLOAD_DEADLINE_MS = 3_000
const WAKING_DEADLINE_MS = 4_000
const WAKING_AFTER_DOM_READY_MS = 250
const SNAPSHOT_AFTER_LOAD_MS = 1_500
const EDGE_SAMPLE_DELAY_MS = 120
const PAGE_BACKGROUND = "#ffffff"
const CLEAR_BACKGROUND = "#00000000"
const CARRY_STORAGE_TIMEOUT = "2 seconds"

const shownAt = (context: PageMenuContext, params: ContextMenuRequest) =>
	Match.value(context).pipe(
		Match.when("page", () => true),
		Match.when("link", () => params.linkUrl !== ""),
		Match.when("image", () => params.image),
		Match.when("selection", () => params.selection !== ""),
		Match.exhaustive,
	)

interface PageLifecycleHooks {
	readonly remember?: (
		open: OpenTab,
		url: string,
		title: string,
		inPage: boolean,
		replace?: boolean,
	) => void
	readonly describePage?: (
		open: OpenTab,
		page: { readonly url: string; readonly title: string; readonly favicon: string | null },
	) => void
	readonly darken?: (owner: Profile, contents: Page) => void
	readonly openPeek?: (owner: Profile, url: string, opener: TabId) => void
	readonly peekOpener?: () => TabId | undefined
	readonly dismissPermissionPrompt?: (tab: TabId) => boolean
	readonly forgetSitePermissions?: (tab: TabId) => void
	readonly dropLeftFrames?: (tab: TabId) => void
	readonly forgetSignIns?: (tab: TabId) => void
	readonly syncPrompt?: () => void
	readonly linkRoutingSettled?: (open: OpenTab) => void
	readonly linkRoutingStopWatching?: (open: OpenTab) => void
	readonly linkRoutingRouteRedirect?: (open: OpenTab, url: string) => boolean
	readonly clearLinkHover?: (tab: TabId, fit?: boolean) => void
	readonly deleteBlockedCount?: (tab: TabId) => void
	readonly incrementBlockedCount?: (tab: TabId) => void
	readonly findTab?: () => TabId | null
	readonly stopFinding?: () => void
	readonly foundInPage?: (tab: TabId, result: Extract<PageEvent, { readonly _tag: "FoundInPage" }>) => void
	readonly boostFrame?: (owner: Profile, frame: Frame) => Effect.Effect<void>
	readonly hasPageModsOrBoost?: (owner: Profile, url: string) => boolean
	readonly pressed?: (page: Page, keys: PressKeys | undefined) => void
	readonly isDriven?: (tab: TabId) => boolean
	readonly dismissExtensionPopup?: () => void
	readonly forgetFloatingVideo?: (tab: TabId) => void
	readonly modMenuOf?: (owner: Profile) => PageMenu
	readonly seekMedia?: (id: TabId, position: number) => void
}

interface MutablePageHooks {
	remember: (open: OpenTab, url: string, title: string, inPage: boolean, replace?: boolean) => void
	describePage: (
		open: OpenTab,
		page: { readonly url: string; readonly title: string; readonly favicon: string | null },
	) => void
	darken: (owner: Profile, contents: Page) => void
	openPeek: (owner: Profile, url: string, opener: TabId) => void
	peekOpener: () => TabId | undefined
	dismissPermissionPrompt: (tab: TabId) => boolean
	forgetSitePermissions: (tab: TabId) => void
	dropLeftFrames: (tab: TabId) => void
	forgetSignIns: (tab: TabId) => void
	syncPrompt: () => void
	linkRoutingSettled: (open: OpenTab) => void
	linkRoutingStopWatching: (open: OpenTab) => void
	linkRoutingRouteRedirect: (open: OpenTab, url: string) => boolean
	clearLinkHover: (tab: TabId, fit?: boolean) => void
	deleteBlockedCount: (tab: TabId) => void
	incrementBlockedCount: (tab: TabId) => void
	findTab: () => TabId | null
	stopFinding: () => void
	foundInPage: (tab: TabId, result: Extract<PageEvent, { readonly _tag: "FoundInPage" }>) => void
	boostFrame: (owner: Profile, frame: Frame) => Effect.Effect<void>
	hasPageModsOrBoost: (owner: Profile, url: string) => boolean
	pressed: (page: Page, keys: PressKeys | undefined) => void
	isDriven: (tab: TabId) => boolean
	dismissExtensionPopup: () => void
	forgetFloatingVideo: (tab: TabId) => void
	modMenuOf: (owner: Profile) => PageMenu
	seekMedia: (id: TabId, position: number) => void
}

export class PageLifecycle extends Context.Service<PageLifecycle>()("bark/browser/PageLifecycle", {
	make: Effect.gen(function* () {
		const runtime = yield* BrowserRuntime
		const browserPrefs = yield* BrowserPrefs
		const chrome = yield* WindowChrome
		const profileRegistry = yield* ProfileRegistry
		const tabStore = yield* TabStore
		const desktop = yield* Desktop
		const storage = yield* Storage

		const {
			engine,
			routes,
			handoff,
			trial,
			chromiumSites,
			tabEngines,
			clock,
			runFork,
			tearingDown,
			publish,
		} = runtime
		const { prefs } = browserPrefs
		const { window, snapshots, tints, toasts, overlays } = chrome
		const { current, siteEngine, saveSiteEngines } = profileRegistry
		const {
			tabs,
			tabOfContents,
			departing,
			openers,
			windowOpeners,
			backingTo,
			tabPersistence,
			views,
			floatingSidebar,
			splitView,
			placeOf,
			tabIdOf,
			shownTab,
			active,
			splitWith,
			isShown,
			shownOrder,
			candidatesOf,
			keepsPlace,
			goHome,
			drivenOrOpenedByDriven,
			layout,
			openTab,
			openLink,
			select,
			focusPane,
			close,
		} = tabStore

		const hooks: MutablePageHooks = {
			remember: () => {},
			describePage: () => {},
			darken: () => {},
			openPeek: () => {},
			peekOpener: () => undefined,
			dismissPermissionPrompt: () => false,
			forgetSitePermissions: () => {},
			dropLeftFrames: () => {},
			forgetSignIns: () => {},
			syncPrompt: () => {},
			linkRoutingSettled: () => {},
			linkRoutingStopWatching: () => {},
			linkRoutingRouteRedirect: () => false,
			clearLinkHover: () => {},
			deleteBlockedCount: () => {},
			incrementBlockedCount: () => {},
			findTab: () => null,
			stopFinding: () => {},
			foundInPage: () => {},
			boostFrame: () => Effect.void,
			hasPageModsOrBoost: () => false,
			pressed: () => {},
			isDriven: () => false,
			dismissExtensionPopup: () => {},
			forgetFloatingVideo: () => {},
			modMenuOf: () => ({ label: MOD_MENU, items: [] }),
			seekMedia: () => {},
		}

		const REQUIRED_HOOKS: ReadonlyArray<keyof PageLifecycleHooks> = [
			"remember",
			"describePage",
			"darken",
			"openPeek",
			"peekOpener",
			"dismissPermissionPrompt",
			"forgetSitePermissions",
			"dropLeftFrames",
			"forgetSignIns",
			"syncPrompt",
			"linkRoutingSettled",
			"linkRoutingStopWatching",
			"linkRoutingRouteRedirect",
			"clearLinkHover",
			"deleteBlockedCount",
			"incrementBlockedCount",
			"findTab",
			"stopFinding",
			"foundInPage",
			"boostFrame",
			"hasPageModsOrBoost",
			"pressed",
			"isDriven",
			"dismissExtensionPopup",
			"forgetFloatingVideo",
			"modMenuOf",
			"seekMedia",
		]
		const registered = new Set<string>()
		const registerHooks = (next: PageLifecycleHooks) => {
			for (const [key, value] of Object.entries(next)) if (value !== undefined) registered.add(key)
			if (next.remember) hooks.remember = next.remember
			if (next.describePage) hooks.describePage = next.describePage
			if (next.darken) hooks.darken = next.darken
			if (next.openPeek) hooks.openPeek = next.openPeek
			if (next.peekOpener) hooks.peekOpener = next.peekOpener
			if (next.dismissPermissionPrompt) hooks.dismissPermissionPrompt = next.dismissPermissionPrompt
			if (next.forgetSitePermissions) hooks.forgetSitePermissions = next.forgetSitePermissions
			if (next.dropLeftFrames) hooks.dropLeftFrames = next.dropLeftFrames
			if (next.forgetSignIns) hooks.forgetSignIns = next.forgetSignIns
			if (next.syncPrompt) hooks.syncPrompt = next.syncPrompt
			if (next.linkRoutingSettled) hooks.linkRoutingSettled = next.linkRoutingSettled
			if (next.linkRoutingStopWatching) hooks.linkRoutingStopWatching = next.linkRoutingStopWatching
			if (next.linkRoutingRouteRedirect) hooks.linkRoutingRouteRedirect = next.linkRoutingRouteRedirect
			if (next.clearLinkHover) hooks.clearLinkHover = next.clearLinkHover
			if (next.deleteBlockedCount) hooks.deleteBlockedCount = next.deleteBlockedCount
			if (next.incrementBlockedCount) hooks.incrementBlockedCount = next.incrementBlockedCount
			if (next.findTab) hooks.findTab = next.findTab
			if (next.stopFinding) hooks.stopFinding = next.stopFinding
			if (next.foundInPage) hooks.foundInPage = next.foundInPage
			if (next.boostFrame) hooks.boostFrame = next.boostFrame
			if (next.hasPageModsOrBoost) hooks.hasPageModsOrBoost = next.hasPageModsOrBoost
			if (next.pressed) hooks.pressed = next.pressed
			if (next.isDriven) hooks.isDriven = next.isDriven
			if (next.dismissExtensionPopup) hooks.dismissExtensionPopup = next.dismissExtensionPopup
			if (next.forgetFloatingVideo) hooks.forgetFloatingVideo = next.forgetFloatingVideo
			if (next.modMenuOf) hooks.modMenuOf = next.modMenuOf
			if (next.seekMedia) hooks.seekMedia = next.seekMedia
		}
		const verifyHooks = () => {
			const missing = REQUIRED_HOOKS.filter((name) => !registered.has(name))
			if (missing.length > 0)
				throw new Error(`PageLifecycle missing required hooks: ${missing.join(", ")}`)
		}

		const untrustedHosts = new Set<string>()
		const certificateErrorOf = (url: string) =>
			/^https:\/\//i.test(url) && URL.canParse(url) && untrustedHosts.has(new URL(url).host)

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

		const tintOf = (open: OpenTab): ThemeColor | null => {
			const src = open.pin?.favicon ?? open.favicon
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

		const sampleEdge = (open: OpenTab): Effect.Effect<void> => {
			const view = open.view
			if (
				prefs().addressBar !== "TopBar" ||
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

		const loadEnded = (contents: Page) =>
			contents.events.pipe(
				Stream.filter((event) => event._tag === "FinishedLoad" || event._tag === "StoppedLoading"),
				Stream.runHead,
				Effect.asVoid,
			)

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

		const enterPageFullScreen = (open: OpenTab) => {
			if (tearingDown() || !isShown(open.id)) return
			chrome.setFullScreenTab(open.id)
			floatingSidebar.dock()
			publish()
			if (!window.isFullScreen()) {
				chrome.setFullScreenForPage(true)
				window.setFullScreen(true)
			}
			layout()
		}

		const leavePageFullScreen = (id: TabId) => {
			if (chrome.fullScreenTab() !== id) return
			chrome.setFullScreenTab(null)
			if (tearingDown()) return
			publish()
			if (chrome.fullScreenForPage() && window.isFullScreen()) window.setFullScreen(false)
			chrome.setFullScreenForPage(false)
			layout()
		}

		const engineAsks = makeEngineAsks({
			supportsHandoff: routes?.names.includes("WebKit") === true && routes.names.includes("Chromium"),
			tabs,
			profile: current,
			shownTab,
			closing: (id) => unloading.has(id),
			now: () => clock.currentTimeMillisUnsafe(),
			switchPage: (open, url, swapped) => switchPage(open, url, "WebKit", swapped),
			syncPrompt: () => hooks.syncPrompt(),
			saveSiteEngines,
			seekMedia: (id, position) => hooks.seekMedia(id, position),
		})

		const canHandoff = () => {
			const cur = current()
			return !cur.private && (routes !== undefined || cur.id === DEFAULT_PROFILE_ID)
		}
		const trialPage = () => (trial && canHandoff() ? webAddress(active()?.url() ?? "") : undefined)

		const trialState = (): Pick<BrowserState, "engineTrial"> => {
			if (!trial) return {}
			const page = trialPage()
			const shown = shownTab()
			const cur = handoff?.current ?? (shown ? shown.engine : engine.name)
			const site = page === undefined ? null : siteEngine(page)
			const available = routes?.names ?? (["WebKit", "Chromium"] as const)
			return {
				engineTrial: {
					current: cur,
					next: nextEngine(available, cur),
					nextSite: handoff?.current === "Chromium" || !site ? null : nextEngine(available, site),
					sameWindow: routes !== undefined,
					origin: page?.origin ?? null,
					siteEngine: site,
				},
			}
		}

		const openInOtherEngine = (url: URL) => {
			overlays.closeIfShowing("Settings")
			if (handoff) {
				Match.value(handoff.current).pipe(
					Match.when("WebKit", () => toasts.show("OpeningChromium")),
					Match.when("Chromium", () => toasts.show("OpeningWebKit")),
					Match.exhaustive,
				)
				return handoff.open(url.href)
			}
			const open = shownTab()
			if (routes && open) {
				const destination = nextEngine(routes.names, open.engine)
				engineAsks.movedByPerson(open, url.href, destination)
				switchPage(open, url.href, destination)
			}
		}

		const routeToChromium = (input: string) => {
			if (handoff?.current !== "WebKit" || !canHandoff()) return false
			const url = webAddress(input)
			if (!url || !chromiumSites.has(url.origin)) return false
			openInOtherEngine(url)
			return true
		}

		const toggleSiteEngine = () => {
			const page = trialPage()
			if (!page || handoff?.current === "Chromium") return
			if (!routes) {
				if (!chromiumSites.delete(page.origin)) chromiumSites.add(page.origin)
				return publish()
			}
			const cur = current()
			cur.siteEngines = toggledEngine(cur.siteEngines, page.href, routes.names)
			saveSiteEngines(cur)
			const open = shownTab()
			if (open && open.engine !== siteEngine(page)) switchPage(open, page.href, siteEngine(page))
			else publish()
		}

		const enginePromptState = (): Pick<BrowserState, "enginePrompt"> => {
			const enginePrompt = engineAsks.shown()
			return enginePrompt === null ? {} : { enginePrompt }
		}

		const hangQuestions = yield* makeHangQuestions({
			window: () => window,
			isShown,
			tearingDown,
			runFork,
		})

		const unloading = new Map<TabId, Fiber.Fiber<void>>()
		const resting = new Set<TabId>()
		const closingWaits = new Map<TabId, Deferred.Deferred<boolean>>()
		const leavingForQuit = new Map<
			TabId,
			{ readonly went: Deferred.Deferred<boolean>; deadline: Fiber.Fiber<void> | undefined }
		>()
		let quitCalledOff = false
		let askingToLeave = false
		const leaveQuestions = Semaphore.makeUnsafe(1)

		yield* Effect.addFinalizer(() =>
			Effect.sync(() => {
				for (const deadline of unloading.values()) deadline.interruptUnsafe()
				unloading.clear()
				departing.clear()
			}),
		)

		const settleClosing = (id: TabId, went: boolean) => {
			const wait = closingWaits.get(id)
			if (wait === undefined) return
			closingWaits.delete(id)
			Deferred.doneUnsafe(wait, Exit.succeed(went))
		}

		const setProblem = (open: OpenTab, problem: PageProblem | null) => {
			if (open.problem === null && problem === null) return
			open.problem = problem
			if (problem !== null) hooks.clearLinkHover(open.id, false)
			layout()
			publish()
		}

		const closePage = (open: OpenTab) => {
			const { view, contents, watcher } = open
			if (view === null || contents === null) return
			const leaving = leavingForQuit.get(open.id)
			if (leaving !== undefined) {
				leavingForQuit.delete(open.id)
				leaving.deadline?.interruptUnsafe()
				Deferred.doneUnsafe(leaving.went, Exit.succeed(true))
			}
			hooks.clearLinkHover(open.id, false)
			open.view = null
			open.contents = null
			open.watcher = null
			open.heardAt = null
			open.media = null
			open.frameMedia.clear()
			open.waking = null
			watcher?.interruptUnsafe()
			tabOfContents.delete(contents.id)
			hangQuestions.stop(open.id)
			hooks.forgetSitePermissions(open.id)
			open.problem = null
			hooks.forgetSignIns(open.id)
			leavePageFullScreen(open.id)
			hooks.forgetFloatingVideo(open.id)
			views.detach(view)
			open.profile.session.extensions.tabRemoved(contents)
			if (!contents.isDestroyed()) contents.close("Unload")
		}

		const rest = (open: OpenTab) => {
			const id = open.id
			unloading.get(id)?.interruptUnsafe()
			unloading.delete(id)
			resting.delete(id)
			const owner = open.profile
			const wasActive = owner.activeTabId === id
			owner.dispatch({
				_tag: "Close",
				id,
				keep: true,
				next: previousTab(candidatesOf(owner), id) ?? null,
			})
			const nextActive = owner.activeTabId
			closePage(open)
			goHome(open)
			if (hooks.peekOpener() === id) overlays.closeIfShowing("Peek")
			const cur = current()
			if (wasActive) {
				if (nextActive !== null && owner === cur) select(nextActive)
				else if (owner === cur) {
					overlays.closeIfShowing("SiteControls", "Find")
					layout()
				}
			} else if (owner === cur) layout()
			hooks.syncPrompt()
			publish()
		}

		const finishClosing = (id: TabId) => {
			settleClosing(id, true)
			const open = tabs.get(id)
			const resume = open?.switching
			if (open && resume) {
				open.switching = null
				unloading.get(id)?.interruptUnsafe()
				unloading.delete(id)
				return resume()
			}
			if (open !== undefined && resting.has(id)) rest(open)
			else close(id, true)
		}

		const unloadDeadline = (id: TabId) =>
			runFork(
				Effect.sleep(UNLOAD_DEADLINE_MS).pipe(
					Effect.map(() => {
						unloading.delete(id)
						finishClosing(id)
					}),
				),
			)

		const leaveClosing = (open: OpenTab, keeps: boolean) => {
			const owner = open.profile
			if (splitWith(open.id) !== undefined) return
			if (owner.activeTabId === open.id) {
				const next = keeps
					? previousTab(candidatesOf(owner), open.id)
					: withoutTab(shownOrder(owner), owner.activeTabId, open.id).activeTabId
				if (next === undefined || next === null) return
				if (!keeps) departing.add(open.id)
				if (owner === current()) select(next)
				else owner.dispatch({ _tag: "Select", id: next })
				return
			}
			if (keeps) return
			departing.add(open.id)
			if (owner === current()) publish()
		}

		const closeAsking = (id: TabId, reopenable: boolean) => {
			const open = tabs.get(id)
			if (open === undefined || unloading.has(id) || leavingForQuit.has(id)) return
			const keeps = open.switching === null && keepsPlace(id)
			const contents = live(open)
			if (contents === undefined) return keeps ? rest(open) : close(id, reopenable)
			thaw(contents)
			if (keeps) {
				open.url = urlOf(open)
				open.title = titleOf(open)
				open.history = historyOf(open)
				tabPersistence.changed(open.profile)
				resting.add(id)
			}
			unloading.set(id, unloadDeadline(id))
			if (open.switching === null) leaveClosing(open, keeps)
			contents.close("Ask")
		}

		const askToLeave = (open: OpenTab) =>
			leaveQuestions.withPermits(1)(
				Effect.gen(function* () {
					if (tabs.get(open.id) !== open || live(open) === undefined) return true
					if (quitCalledOff && (leavingForQuit.has(open.id) || closingWaits.has(open.id)))
						return false
					if (!isShown(open.id) && !tearingDown()) select(open.id)
					window.show()
					askingToLeave = true
					desktop.releaseQuit()
					const button = yield* desktop
						.ask(window, {
							kind: "Question",
							message: "Leave this site?",
							detail: "Changes you made may not be saved.",
							buttons: ["Leave", "Stay"],
							defaultButton: 0,
							cancelButton: 1,
						})
						.pipe(Effect.ensuring(Effect.sync(() => (askingToLeave = false))))
					return button === 0
				}),
			)

		const wentForQuit = (open: OpenTab) => {
			const leaving = leavingForQuit.get(open.id)
			if (leaving === undefined) return
			leavingForQuit.delete(open.id)
			leaving.deadline?.interruptUnsafe()
			open.switching = null
			closePage(open)
			tabPersistence.changed(open.profile)
			Deferred.doneUnsafe(leaving.went, Exit.succeed(true))
			publish()
		}

		const quitDeadline = (open: OpenTab) =>
			runFork(Effect.sleep(UNLOAD_DEADLINE_MS).pipe(Effect.map(() => wentForQuit(open))))

		const letPagesGoForQuit: Effect.Effect<boolean> = Effect.suspend(() => {
			quitCalledOff = false
			if (askingToLeave) desktop.releaseQuit()
			const pages = [...tabs.values()].filter(
				(open) => live(open) !== undefined && !leavingForQuit.has(open.id),
			)
			return Effect.forEach(
				pages,
				(open) =>
					Effect.suspend(() => {
						const contents = live(open)
						if (contents === undefined) return Effect.succeed(true)
						if (unloading.has(open.id)) {
							const wait = closingWaits.get(open.id) ?? Deferred.makeUnsafe<boolean>()
							closingWaits.set(open.id, wait)
							return Deferred.await(wait)
						}
						const went = Deferred.makeUnsafe<boolean>()
						open.url = urlOf(open)
						open.title = titleOf(open)
						open.history = historyOf(open)
						leavingForQuit.set(open.id, { went, deadline: quitDeadline(open) })
						thaw(contents)
						contents.close("Ask")
						return Deferred.await(went)
					}),
				{ concurrency: "unbounded" },
			).pipe(
				Effect.map((went) => went.every(Boolean)),
				Effect.withSpan("Browser.letPagesGoForQuit"),
			)
		})

		const contextMenu = (contents: Page, params: ContextMenuRequest, pageOwner?: Profile) => {
			const contentsTab = tabIdOf(contents)
			const owner =
				pageOwner ??
				(contentsTab === undefined ? undefined : tabs.get(contentsTab)?.profile) ??
				current()
			const items: Array<MenuItem> = []
			if (params.linkUrl !== "") {
				items.push(
					MenuItem.Action({
						label: "Open Link in New Tab",
						run: () => void openLink(owner, params.linkUrl, false),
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
			const modItems = hooks
				.modMenuOf(owner)
				.items.flatMap(({ label, context, run }) =>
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

		const chooseDisplay = ({ screens, windows }: DisplayRequest) =>
			desktop.choose(window, [
				{ title: "Share Your Screen", choices: screens },
				...(windows.length === 0 ? [] : [{ title: "Share a Window", choices: windows }]),
			])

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

		const watch = (contents: Page, handle: (event: PageEvent) => Effect.Effect<void>) =>
			runFork(forEachEvent(contents.events, handle, "A page's event"))

		const hearPresses = (contents: Page) =>
			watch(contents, (event) =>
				Effect.sync(() => {
					if (event._tag === "MouseDown") hooks.pressed(contents, event.keys)
				}),
			)

		const transfers = new WeakMap<OpenTab, StorageTransfer>()

		const loadCarrying = (page: Page, carry: Effect.Effect<void> | undefined, load: () => void) => {
			if (carry === undefined) return load()
			runFork(
				carry.pipe(
					Effect.timeout(CARRY_STORAGE_TIMEOUT),
					Effect.catch((error) =>
						Effect.logWarning("Could not carry site data between engines", error),
					),
					Effect.ensuring(
						Effect.sync(() => {
							if (page.url() === "" && !page.isLoading()) load()
						}),
					),
				),
			)
		}

		const syncCookies = (open: OpenTab, url: string) => {
			const source = open.signInSource ?? open.engine
			open.signInSource = null
			return tabEngines.syncCookies(open.profile.session, url, source)
		}

		const woke = (open: OpenTab, view: View) => {
			if (open.view !== view || open.waking === null) return
			open.waking = null
			view.setBackgroundColor(PAGE_BACKGROUND)
			publish()
		}

		const peeks = (open: OpenTab, contents: Page, target: string) => {
			const zone = placeOf(open.id)?.zone
			const cur = current()
			return (
				(zone === "Favorite" || zone === "Pinned") &&
				open.profile === cur &&
				cur.activeTabId === open.id &&
				overlays.current() === null &&
				isWebLink(target) &&
				!drivenOrOpenedByDriven(contents)
			)
		}

		const attach = (open: OpenTab, view: View) => {
			const owner = open.profile
			view.setBorderRadius(10)
			const contents = view.page
			open.engine = tabEngines.engineOfView(view)
			open.view = view
			open.contents = contents
			tabOfContents.set(contents.id, open.id)
			owner.adding = open.id
			owner.session.extensions.tabAdded(contents, window)
			owner.adding = null
			const currentActive = owner.activeTabId === null ? undefined : tabs.get(owner.activeTabId)?.view
			if (currentActive !== undefined && currentActive !== null && currentActive !== view) {
				owner.session.extensions.tabSelected(currentActive.page)
			}
			if (contents.url() !== "") hooks.remember(open, contents.url(), contents.title(), false)
			hooks.darken(owner, contents)

			contents.handle({
				openWindow: (target, disposition) => {
					if (!opensFromPage(target)) return "Deny"
					if (disposition === "NewWindow") return "Allow"
					if (disposition === "ForegroundTab" && peeks(open, contents, target)) {
						hooks.openPeek(owner, target, open.id)
						return "Deny"
					}
					const opened = openLink(owner, target, disposition !== "BackgroundTab")
					openers.set(opened.id, open.id)
					return "Deny"
				},
				keyDown: (key) => {
					if (key !== "Escape") return false
					if (!Overlay.guards.PermissionPrompt(overlays.current()) || shownTab() !== open)
						return false
					return hooks.dismissPermissionPrompt(open.id)
				},
				beforeUnload: () =>
					Effect.gen(function* () {
						unloading.get(open.id)?.interruptUnsafe()
						if (departing.delete(open.id)) publish()
						const quitting = leavingForQuit.get(open.id)
						quitting?.deadline?.interruptUnsafe()
						if (yield* askToLeave(open)) {
							if (unloading.has(open.id)) unloading.set(open.id, unloadDeadline(open.id))
							if (quitting !== undefined) quitting.deadline = quitDeadline(open)
							return true
						}
						if (closingWaits.has(open.id)) {
							quitCalledOff = true
							settleClosing(open.id, false)
						}
						unloading.delete(open.id)
						resting.delete(open.id)
						open.switching = null
						backingTo.delete(open.id)
						engineAsks.stayed(open.id)
						if (quitting !== undefined) {
							quitCalledOff = true
							leavingForQuit.delete(open.id)
							Deferred.doneUnsafe(quitting.went, Exit.succeed(false))
						}
						return false
					}),
			})

			const handle = (event: PageEvent): Effect.Effect<void> =>
				PageEvent.$match(event, {
					StartedLoading: () => Effect.sync(publish),
					StoppedLoading: () =>
						Effect.gen(function* () {
							woke(open, view)
							publish()
							yield* sampleEdgeSoon(open)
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
					FinishedLoad: () =>
						Effect.sync(() => {
							woke(open, view)
							hooks.linkRoutingSettled(open)
						}),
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
							if (explicit)
								open.pin = pinOnPage(open.pin, { url: urlOf(open), title, favicon: null })
							tabPersistence.cosmetic(owner)
							if (explicit)
								hooks.describePage(open, { url: contents.url(), title, favicon: null })
							publish()
						}),
					Navigated: ({ url, traversal }) =>
						Effect.gen(function* () {
							setProblem(open, null)
							if (open.waking !== null)
								yield* Effect.forkChild(
									loadEnded(contents).pipe(
										Effect.timeoutOption(WAKING_DEADLINE_MS),
										Effect.andThen(Effect.sync(() => woke(open, view))),
									),
								)
							if (traversal === true) hooks.linkRoutingStopWatching(open)
							if (!hooks.linkRoutingRouteRedirect(open, url))
								hooks.remember(open, url, "", false)
							engineAsks.navigated(open.id, url)
							hooks.clearLinkHover(open.id, true)
							hooks.deleteBlockedCount(open.id)
							splitView.newDocument(open.id)
							publish()
							hooks.forgetSitePermissions(open.id)
							hooks.syncPrompt()
							if (hooks.findTab() === open.id) overlays.close()
							open.media = null
							open.frameMedia.clear()
							open.heardAt = contents.isAudible() ? performance.now() : null
							publish()
						}),
					NavigatedInPage: ({ url, mainFrame, replace }) =>
						Effect.gen(function* () {
							const title = contents.title()
							if (mainFrame)
								hooks.remember(open, url, title === url ? "" : title, true, replace)
							publish()
							if (mainFrame) yield* sampleEdgeSoon(open)
						}),
					StartedNavigation: ({ mainFrame, sameDocument }) =>
						Effect.sync(() => {
							if (mainFrame && !sameDocument) setProblem(open, null)
						}),
					FrameNavigated: ({ url, mainFrame, frame }) =>
						Effect.gen(function* () {
							if (!mainFrame) hooks.dropLeftFrames(open.id)
							if (frame !== undefined && hooks.hasPageModsOrBoost(owner, url))
								yield* Effect.forkChild(hooks.boostFrame(owner, frame))
						}),
					LoadFailed: ({ code, description, mainFrame, aborted }) =>
						Effect.sync(() => {
							if (mainFrame) open.homing = false
							if (mainFrame && !aborted) {
								hooks.linkRoutingStopWatching(open)
								woke(open, view)
								setProblem(open, PageProblem.cases.LoadFailed.make({ code, description }))
							}
						}),
					Unresponsive: () => Effect.sync(() => hangQuestions.ask(open, contents)),
					Responsive: () => Effect.sync(() => hangQuestions.stop(open.id)),
					RendererGone: ({ crashed }) =>
						Effect.sync(() => {
							hangQuestions.stop(open.id)
							hooks.forgetSitePermissions(open.id)
							hooks.forgetSignIns(open.id)
							hooks.syncPrompt()
							if (leavingForQuit.has(open.id)) return wentForQuit(open)
							if (unloading.has(open.id)) {
								unloading.get(open.id)?.interruptUnsafe()
								unloading.delete(open.id)
								return finishClosing(open.id)
							}
							woke(open, view)
							open.media = null
							open.frameMedia.clear()
							open.heardAt = null
							if (crashed && !contents.isDestroyed())
								setProblem(open, PageProblem.cases.Crashed.make({}))
							hooks.clearLinkHover(open.id, true)
						}),
					AudioChanged: ({ audible }) =>
						Effect.sync(() => {
							if (audible) open.heardAt = performance.now()
							publish()
						}),
					FaviconsChanged: ({ favicons }) =>
						Effect.sync(() => {
							open.favicon = favicons[0] ?? null
							open.pin = pinOnPage(open.pin, {
								url: urlOf(open),
								title: "",
								favicon: open.favicon,
							})
							tabPersistence.cosmetic(owner)
							hooks.describePage(open, {
								url: contents.url(),
								title: "",
								favicon: open.favicon,
							})
							publish()
						}),
					FoundInPage: (result) => Effect.sync(() => hooks.foundInPage(open.id, result)),
					ContextMenu: ({ request }) => Effect.sync(() => contextMenu(contents, request)),
					OpenedWindow: ({ popup }) => Effect.sync(() => windowOpeners.set(popup.id, open.id)),
					MouseDown: ({ keys }) =>
						Effect.sync(() => {
							hooks.pressed(contents, keys)
							hooks.linkRoutingStopWatching(open)
							if (hooks.isDriven(open.id)) return
							hooks.dismissExtensionPopup()
							focusPane(open.id)
						}),
					Focused: () => Effect.sync(() => focusPane(open.id)),
					RequestBlocked: () =>
						Effect.sync(() => {
							hooks.incrementBlockedCount(open.id)
							if (shownTab() === open) publish()
						}),
					EnteredFullScreen: () => Effect.sync(() => enterPageFullScreen(open)),
					LeftFullScreen: () => Effect.sync(() => leavePageFullScreen(open.id)),
					Destroyed: () =>
						Effect.sync(() => {
							hangQuestions.stop(open.id)
							if (open.contents !== contents) return
							if (leavingForQuit.has(open.id)) wentForQuit(open)
							else finishClosing(open.id)
						}),
				})
			open.watcher = watch(contents, handle)
		}

		const wake = (open: OpenTab): View => {
			const view = tabEngines.createView(open.profile.session, open.engine)
			attach(open, view)
			view.setBackgroundColor(CLEAR_BACKGROUND)
			open.waking = { snapshot: snapshots.url(open.profile.dir, open.url) }
			const { history } = open
			open.history = null
			if (history !== null) open.committed = history
			const url = history?.entries[history.index]?.url ?? open.url
			open.homing = open.pin !== null && samePage(url, open.pin.url)
			const load = () => {
				if (open.view !== view || view.page.isDestroyed()) return
				if (history === null) view.page.load(url)
				else view.page.restore(history)
			}
			const transfer = transfers.get(open)
			transfers.delete(open)
			const carryStorage = transfer
				? transfer(view.page)
				: routes?.prepareStorage?.(open.profile.session, view.page, url, open.engine)
			const cookies = syncCookies(open, url)
			const carry = carryStorage
				? Effect.all([carryStorage, cookies ?? Effect.void], { concurrency: 2, discard: true })
				: cookies
			loadCarrying(view.page, carry, load)
			return view
		}

		const switchPage = (open: OpenTab, url: string, destination: EngineName, swapped?: () => void) => {
			if (unloading.has(open.id) || leavingForQuit.has(open.id)) return
			const history = switchedHistory(historyOf(open), url)
			const carriesSignIn = sameSite(urlOf(open), url)
			let transfer: StorageTransfer | undefined
			const swap = () => {
				if (hooks.findTab() === open.id) hooks.stopFinding()
				closePage(open)
				if (transfer) transfers.set(open, transfer)
				open.signInSource = carriesSignIn ? open.engine : null
				open.engine = destination
				open.url = url
				open.committed = null
				open.history = history
				if (isShown(open.id)) select(open.id)
				else wake(open)
				swapped?.()
			}
			const page = open.contents
			const leave = () => {
				if (open.contents !== page || tabs.get(open.id) !== open || unloading.has(open.id)) return
				if (tabEngines.asksToLeave(open.engine) && live(open)) {
					open.switching = swap
					closeAsking(open.id, false)
				} else swap()
			}
			const capture = page && routes?.captureStorage(open.profile.session, page, url, destination)
			if (capture)
				runFork(
					capture.pipe(
						Effect.map((send) => {
							transfer = send
							leave()
						}),
					),
				)
			else leave()
		}

		const loosePage = (owner: Profile) => {
			const view = tabEngines.createView(owner.session, engine.name)
			view.setBorderRadius(10)
			hooks.darken(owner, view.page)
			return view
		}

		const closeLoosePage = (view: View) => view.page.close()

		// Register PageLifecycle's hooks into TabStore and ProfileRegistry.
		tabStore.registerHooks({
			wake,
			closePage,
			closeAsking,
			switchPage,
			takeSnapshot,
			sampleEdge,
			onTabClosing: (id) => {
				settleClosing(id, true)
				unloading.get(id)?.interruptUnsafe()
				unloading.delete(id)
				resting.delete(id)
			},
			onTabClosed: (id) => {
				engineAsks.forget(id)
				hooks.deleteBlockedCount(id)
			},
		})

		profileRegistry.registerHooks({
			chooseDisplay,
			chooseDevice,
			confirmPairing,
			createExtensionTab: (owner, url, isActive, source) => {
				const open = openTab(
					owner,
					url,
					isActive,
					"Today",
					source ?? routes?.extensionEngine ?? engine.name,
				)
				return (open.view ?? wake(open)).page
			},
			removeExtensionTab: (page) => {
				const tabId = tabIdOf(page)
				if (tabId === undefined) return
				if (unloading.has(tabId)) finishClosing(tabId)
				else close(tabId, true)
			},
			createExtensionWindow: (owner, urls, source) => {
				for (const url of urls) openTab(owner, url, true, "Today", source)
			},
		})

		return {
			registerHooks,
			verifyHooks,
			unloading,
			leavingForQuit,
			isClosing: (id: TabId) => unloading.has(id) || leavingForQuit.has(id),
			askingToLeave: () => askingToLeave,
			certificateErrorOf,
			tintOf,
			sampleEdge,
			sampleEdgeSoon,
			takeSnapshot,
			enterPageFullScreen,
			leavePageFullScreen,
			engineAsks,
			enginePromptState,
			canHandoff,
			trialPage,
			trialState,
			openInOtherEngine,
			routeToChromium,
			toggleSiteEngine,
			hangQuestions,
			setProblem,
			closePage,
			closeAsking,
			finishClosing,
			letPagesGoForQuit,
			contextMenu,
			chooseDevice,
			chooseDisplay,
			confirmPairing,
			watch,
			hearPresses,
			loadCarrying,
			peeks,
			attach,
			wake,
			switchPage,
			loosePage,
			closeLoosePage,
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
