/**
 * The control server: `@bark/control`'s `ControlRpcs`, served on a Unix socket in the profile for the
 * `bark` CLI and its MCP server. It is off until the user turns agent control on (an action, saved in
 * `agent.json`), and turning it off again closes the socket.
 *
 * Agents may do anything the user can, in any tab. A few things still ask the user first, in a dialog
 * on the window: running JavaScript, uploading files, typing into password or card fields, clearing a
 * site's data, installing or removing extensions, and making, changing or deleting a boost. A boost
 * whose JavaScript changes is asked about every time. Every request is logged to `agent-log.ndjson`, and
 * the sidebar shows while an agent is connected, with a Stop button.
 */
import {
	ACTIONS,
	actionAvailable,
	type Boost,
	boostHostOf,
	type BrowserState,
	changedBoost,
	isBoostableHost,
	type ModManifest,
	modProblem,
	resolveInput,
	type TabId,
} from "@bark/protocol"
import {
	atLeastLevel,
	ControlError,
	ControlRpcs,
	type ControlTag,
	DEFAULT_DEVICES,
	type Device,
	DEVICES,
	MAX_MESSAGE_CHARS,
	MAX_PICTURE_BYTES,
	presetOf,
	PROTOCOL_VERSION,
} from "@bark/control"
import { NOT_IN_CODE } from "@bark/control/reference"
import { boostJsOf } from "@bark/protocol/boost"
import {
	DiscoveryJson,
	discoveryFile,
	socketDirProblem,
	type SocketDirProblem,
	socketPath,
	socketPid,
} from "@bark/control/paths"
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer"
import {
	Cause,
	Data,
	Effect,
	FiberHandle,
	FileSystem,
	Layer,
	Option,
	Predicate,
	Queue,
	Result,
	Schema,
	Semaphore,
	Stream,
} from "effect"
import { RpcSerialization, RpcServer } from "effect/rpc"
import { SocketServer } from "effect/socket"
import { Desktop } from "@bark/engine/desktop"
import { Engine } from "@bark/engine"
import { lstatSync, readFileSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { Browser } from "../browser.ts"
import { type CallAnswer, runCode } from "./code.ts"
import { captureDevices } from "./devices.ts"
import { fail } from "./errors.ts"
import { pictureOut } from "./pictures.ts"
import { dataUrlOf, makeShotRenderer } from "./shot/render.ts"
import { deviceNamed, kindOn, type Pictured, type Resolved, styleOf } from "./shot/style.ts"
import { makePages } from "./pages.ts"
import { makePopups } from "./popups.ts"
import { hostOf, isPasswordManager, readAgentSites, sensitiveHost } from "./sites.ts"
import { Storage } from "../storage.ts"

/** Whether a process is running: signal 0 only checks. */
const alive = (pid: number) => {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

const encodeDiscovery = Schema.encodeSync(DiscoveryJson)
const decodeDiscovery = Schema.decodeUnknownOption(DiscoveryJson)

/**
 * Removes `control.json` only while it names this process: a Bark still shutting down must not remove
 * the file of the one that replaced it. Synchronous, as it also runs while the app quits, when nothing
 * asynchronous would finish.
 */
const removeOwnDiscovery = (file: string) => {
	let text: string | undefined
	try {
		text = readFileSync(file, "utf8")
	} catch {
		return
	}
	const discovery = decodeDiscovery(text)
	if (Option.isSome(discovery) && discovery.value.pid === process.pid) rmSync(file, { force: true })
}
/** How long a question to the user waits before it counts as a no. */
const ASK_TIMEOUT_MS = 60_000
const DEFAULT_TIMEOUT_MS = 10_000
/** How long a `run_code` script may run unless it says otherwise. */
const CODE_TIMEOUT_MS = 60_000
/** The requests a script may make: all but a stream that never ends and starting another script. */
const CODE_TAGS: ReadonlyArray<string> = [...ControlRpcs.requests.keys()].filter(
	(tag) => !NOT_IN_CODE.has(tag as ControlTag),
)

/** What every request's handler is given besides its payload; a script's calls reuse its own. */
type HandlerOptions = Parameters<Parameters<typeof ControlRpcs.of>[0]["run_code"]>[1]
/** How long `eval` may run: a promise that never settles must not hold the request forever. */
const EVAL_TIMEOUT_MS = 30_000

/** How long a tab stays driven after an agent last acted on it. */
const DRIVEN_IDLE_MS = 10 * 60_000

/**
 * What asks the user first. "Allow Until Stopped" covers the rest of it, for every agent, until Stop or
 * agent control is off.
 */
type Sensitive =
	| "permissions"
	| "eval"
	| "upload"
	| "sensitive-field"
	| "clear-data"
	| "extensions"
	| "download"
	| "boosts"
	| `site:${string}`
	| `mod:${string}`

/** Requests about a tab that do nothing on its page, so a sensitive site need not be asked about. */
const OUTSIDE_THE_PAGE: ReadonlySet<string> = new Set(["tab_select", "tab_close", "tab_move"])

/** The socket's directory is not the user's alone (`socketDirProblem`), so agent control does not start. */
class SocketDirUnsafe extends Data.TaggedError("SocketDirUnsafe")<{ readonly problem: string }> {}

/** A directory of the user's own that is still open to others, which making it private puts right. */
const OPEN_TO_OTHERS: SocketDirProblem = "can be entered by other users"
/**
 * A script's payload with the pictures in it as the requests take them. A script holds a picture as
 * bytes (what `bark.screenshot` gave it), while a request's payload is JSON, with its bytes in base64.
 * BOUNDARY: `payload` is whatever the script passed.
 */
const bytesAsBase64 = (payload: unknown): unknown =>
	Predicate.isObject(payload)
		? Object.fromEntries(
				Object.entries(payload).map(([key, value]) => [
					key,
					PICTURE_FIELDS.has(key) && value instanceof Uint8Array
						? Buffer.from(value).toString("base64")
						: value,
				]),
			)
		: payload
/** The fields of a request that are pictures, which a script passes as bytes. */
const PICTURE_FIELDS: ReadonlySet<string> = new Set(["image", "backgroundImage"])
/** The tallest full page a styled shot renders on a device, in CSS pixels. */
const STYLED_MAX_HEIGHT = 6_000

/** The site a boost request names, as a host (`example.com`) or a URL on it. */
const boostSiteOf = (site: string) => boostHostOf(site.includes("://") ? site : `https://${site}`)

/**
 * The most of a boost's CSS and of its JavaScript an agent may save: the question shows all of each, and
 * a dialog cannot show more than this and still be read.
 */
const CODE_SHOWN = 3000

/**
 * What an Allow Until Stopped for a mod covers: later versions of the same mod that reach no further.
 * New code within that reach goes through unasked, which is what an agent iterating on a widget needs;
 * a new site, page script, feed, custom UI or storage lifetime asks again.
 */
export const modReach = (manifest: ModManifest): `mod:${string}` =>
	`mod:${JSON.stringify([
		manifest.id,
		manifest.content?.host ?? null,
		Boolean(manifest.content?.js),
		manifest.sidebar?.source?.url ?? null,
		Boolean(manifest.ui ?? manifest.sidebar?.widget),
		manifest.ui?.state ?? null,
	])}`

/** A mod's UI bundle for the question: its size, and as much of the start as a dialog can show. */
export const bundleShown = (code: string) =>
	code.length <= CODE_SHOWN
		? `Custom UI code:\n${code}`
		: `Custom UI code, ${code.length.toLocaleString("en")} characters. The first ${CODE_SHOWN.toLocaleString("en")}:\n${code.slice(0, CODE_SHOWN)}\n…`

/** What an agent's boost would do, all of it, for the question asked before it is saved. */
const boostDetail = (boost: Boost) => {
	const js = boost.js.trim()
	const css = boost.css.trim()
	const lines = [
		`For ${boost.host} and its subdomains${boost.enabled ? "" : ", turned off"}.`,
		boost.font === "Original" ? "" : `Font: ${boost.font}.`,
		boost.colors === "Original" ? "" : `Colours: ${boost.colors}.`,
		boost.tint === "None" ? "" : `Tint: ${boost.tint}.`,
		boost.zaps.length === 0 ? "" : `Hides: ${boost.zaps.join(", ")}`,
		css === "" ? "" : `CSS:\n${css}`,
		js === "" ? "" : `JavaScript it runs in every page of the site:\n${js}`,
	]
	return lines.filter((line) => line !== "").join("\n\n")
}

/** Serves agent control for as long as the browser runs, while it is turned on. */
export const serveControl = Effect.gen(function* () {
	const browser = yield* Browser
	const desktop = yield* Desktop
	const storage = yield* Storage
	const fs = yield* FileSystem.FileSystem
	/** The services the server's handlers run with: the engine's pages and windows, and the file system. */
	const services = yield* Effect.context<Engine | FileSystem.FileSystem>()
	const runFork = Effect.runForkWith(services)
	const popups = makePopups(browser, runFork)
	yield* Effect.addFinalizer(() => Effect.sync(popups.dispose))
	/** A tab's page, or an extension popup's: page requests take either id as their `tab`. */
	const contentsOf = (id: TabId) => browser.contentsOf(id) ?? popups.contentsOf(id)
	const pages = makePages(contentsOf, runFork)
	const renderShot = yield* makeShotRenderer
	const profile = desktop.path("userData")
	const socket = socketPath(profile, process.pid)
	const logFile = join(profile, "agent-log.ndjson")
	const sitesFile = join(profile, "agent-sites.json")

	/**
	 * The connected agents, by the RPC server's client id, and the tabs agents act on with when they last
	 * did. A CLI connects once per command, so a tab stays driven across connections, until it has been
	 * left alone for `DRIVEN_IDLE_MS` or the user presses Stop.
	 */
	const clients = new Set<number>()
	const driven = new Map<TabId, number>()
	let allowed = new Set<Sensitive>()

	const publishAgents = () => browser.setAgent({ clients: clients.size, driving: [...driven.keys()] })

	const connect = (client: number) => {
		if (clients.has(client)) return
		clients.add(client)
		publishAgents()
	}

	const disconnect = (client: number) =>
		Effect.sync(() => {
			clients.delete(client)
			publishAgents()
		})

	/** Lets go of a tab; a popup the agent held open closes, as it would have when it lost focus. */
	const release = (tab: TabId) => {
		driven.delete(tab)
		pages.forget(tab)
		popups.close(tab)
	}

	const releaseAll = () => {
		for (const tab of Array.from(driven.keys())) release(tab)
		allowed = new Set()
		publishAgents()
	}

	/** Lets go of the tabs no agent has acted on for `DRIVEN_IDLE_MS`, looked at every minute. */
	const releaseIdle = Effect.sync(() => {
		const now = Date.now()
		const idle = [...driven].filter(([, last]) => now - last > DRIVEN_IDLE_MS)
		for (const [tab] of idle) release(tab)
		if (idle.length > 0) publishAgents()
	})
	yield* Effect.sleep("1 minute").pipe(Effect.andThen(releaseIdle), Effect.forever, Effect.forkScoped)

	/** Written in the background, in order: a request does not wait for its line in the log. */
	const log = (client: number, request: string, tab: TabId | null) =>
		void runFork(
			storage.append(logFile, JSON.stringify({ time: new Date().toISOString(), client, request, tab })),
		)

	/** Records the request, and the tab as one the agent drives; gives the tab, the active one by default. */
	const enter = (client: number, request: string, requested: TabId | undefined) =>
		Effect.gen(function* () {
			connect(client)
			const tab = requested ?? browser.activeTabId()
			log(client, request, tab)
			if (tab === null) return yield* fail("NoSuchTab", "No tab is open")
			const contents = contentsOf(tab)
			if (contents === undefined) return yield* fail("NoSuchTab", `No tab ${tab}`)
			if (!OUTSIDE_THE_PAGE.has(request)) yield* guardSite(contents.url())
			return yield* drive(tab)
		})

	/** Marks the tab, or popup, as one the agent drives, and follows its page from now on. */
	const drive = (tab: TabId) =>
		Effect.gen(function* () {
			if (contentsOf(tab) === undefined) return yield* fail("NoSuchTab", `No tab ${tab}`)
			popups.hold(tab)
			const known = driven.has(tab)
			driven.set(tab, Date.now())
			if (!known) {
				publishAgents()
				yield* pages.attach(tab)
			}
			return tab
		})

	/** A request that is not about one tab. */
	const enterBrowser = (client: number, request: string) =>
		Effect.sync(() => {
			connect(client)
			log(client, request, null)
		})

	/**
	 * Agents do not act in the Private profile: what acts on the profile on screen (opening a tab, an
	 * action, its extensions and boosts) waits until another profile is on screen. Its tabs are not
	 * theirs to see (`private.ts`), so a request for one of them finds no such tab.
	 */
	const outsidePrivate = Effect.suspend(() =>
		browser.privateOnScreen()
			? Effect.fail(fail("NotAvailable", "A Private profile is on screen, which agents cannot use"))
			: Effect.void,
	)

	/** Fails for any of the tabs that is the Private profile's, as for a tab that is not there. */
	const visibleTabs = (tabs: ReadonlyArray<TabId>) =>
		Effect.suspend(() => {
			const hidden = tabs.find(browser.isPrivateTab)
			return hidden === undefined ? Effect.void : Effect.fail(fail("NoSuchTab", `No tab ${hidden}`))
		})

	/**
	 * Asks the user. With `untilStopped` false there is no Allow Until Stopped, and an earlier one does not
	 * answer for it: each time is asked about.
	 */
	const ask = (kind: Sensitive, message: string, detail: string, untilStopped = true) =>
		Effect.gen(function* () {
			if (untilStopped && allowed.has(kind)) return
			// A hidden window's dialog would be a sheet nobody sees: show the window, without taking focus.
			if (!browser.window.isVisible()) browser.window.showInactive()
			// The dialog closes when this is interrupted, or the minute is up.
			const response = yield* desktop
				.ask(browser.window, {
					kind: "Question",
					message,
					detail: `${detail}\n\nAn agent connected over Bark's control socket is asking.${untilStopped ? " Allow Until Stopped allows it for every agent until you press Stop." : ""} Unanswered, this is refused in a minute.`,
					buttons: untilStopped
						? ["Deny", "Allow Once", "Allow Until Stopped"]
						: ["Deny", "Allow Once"],
					defaultButton: 0,
					cancelButton: 0,
				})
				.pipe(Effect.timeoutOrElse({ duration: ASK_TIMEOUT_MS, orElse: () => Effect.succeed(0) }))
			if (response === 0) return yield* fail("Denied", `The user did not allow this: ${message}`)
			if (response === 2 && untilStopped) allowed = new Set([...allowed, kind])
		})

	/** Runs an action on the page and reports where the tab ended up. */
	const act = <E>(tab: TabId, timeoutMs: number, action: Effect.Effect<void, E>) =>
		Effect.gen(function* () {
			const before = pages.navigations(tab)
			yield* action
			yield* pages.settle(tab, timeoutMs)
			return yield* pages.status(tab, before)
		})

	/** Loads a URL in the tab and waits for it, as far as `timeoutMs`; a failed load is still a status. */
	const load = (tab: TabId, url: string, timeoutMs: number) =>
		act(
			tab,
			timeoutMs,
			Effect.gen(function* () {
				const contents = contentsOf(tab)
				if (contents === undefined) return yield* fail("NoSuchTab", `No tab ${tab}`)
				yield* contents
					.loadAndWait(url)
					.pipe(Effect.timeoutOrElse({ duration: timeoutMs, orElse: () => Effect.void }))
			}),
		)

	const tabContents = (tab: TabId) =>
		Effect.suspend(() => {
			const contents = contentsOf(tab)
			return contents === undefined
				? Effect.fail(fail("NoSuchTab", `No tab ${tab}`))
				: Effect.succeed(contents)
		})

	/** Asks the user first when the page is on a site where agents always ask (`sites.ts`). */
	const guardSite = Effect.fnUntraced(function* (url: string) {
		const host = sensitiveHost(url, readAgentSites(yield* storage.read(sitesFile)))
		if (host === null) return
		yield* ask(
			`site:${host}`,
			`Let an agent use ${host}?`,
			`${host} is a site where agents ask first: banking, payments, passwords or account security. The list is in agent-sites.json in the profile.`,
		)
	})

	/** Asks first when the ref is inside a frame of a sensitive site, such as a payment form's iframe. */
	const guardRef = (tab: TabId, ref: string) =>
		pages
			.frameUrlsOf(tab, ref)
			.pipe(Effect.flatMap((urls) => Effect.forEach(urls, guardSite, { discard: true })))

	/** Asks before typing goes into a password or card field. */
	const askSensitive = (tab: TabId, sensitive: boolean) =>
		sensitive
			? Effect.gen(function* () {
					yield* ask(
						"sensitive-field",
						"Type into a password or card field?",
						`On ${(yield* tabContents(tab)).url()}`,
					)
				})
			: Effect.void

	const activeUrl = () => {
		const id = browser.activeTabId()
		return id === null ? "" : (browser.contentsOf(id)?.url() ?? "")
	}

	/** Agents may open the web, never local files or scripts by URL; sensitive sites ask first. */
	const allowedUrl = (input: string) =>
		Effect.gen(function* () {
			const url = resolveInput(input, browser.agentState().searchEngine)
			// Only the web: no files, scripts, `view-source:` or other browser and extension pages.
			if (!/^https?:\/\//i.test(url) && url !== "about:blank")
				return yield* fail(
					"Denied",
					`Agents may open http, https and about:blank URLs only, not ${url.slice(0, 60)}`,
				)
			yield* guardSite(url)
			return url
		})

	const handlers = ControlRpcs.of({
		state: (_, { client }) => enterBrowser(client.id, "state").pipe(Effect.map(browser.agentState)),
		watch: (_, { client }) =>
			Stream.unwrap(
				enterBrowser(client.id, "watch").pipe(
					Effect.as(
						Stream.callback<BrowserState>((queue) =>
							Effect.acquireRelease(
								Effect.sync(() => {
									Queue.offerUnsafe(queue, browser.agentState())
									return browser.onChange(() =>
										Queue.offerUnsafe(queue, browser.agentState()),
									)
								}),
								(unsubscribe) => Effect.sync(unsubscribe),
							),
						),
					),
				),
			),
		tab_open: ({ url, background, zone, group }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "tab_open")
				yield* outsidePrivate
				const resolved = yield* allowedUrl(url)
				if (group !== undefined && !browser.agentState().groups.some((each) => each.id === group))
					return yield* fail("NotAvailable", `No group ${group}`)
				const tab = browser.openTab("about:blank", background !== true, zone ?? "Today")
				if (group !== undefined) browser.addToGroup(group, [tab])
				// A tab that could not be made the agent's is not left behind empty.
				yield* enter(client.id, "tab_open", tab).pipe(
					Effect.tapError(() => Effect.sync(() => browser.close(tab))),
				)
				return yield* load(tab, resolved, DEFAULT_TIMEOUT_MS)
			}),
		tab_select: ({ tab }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "tab_select", tab)
				browser.select(id)
				return yield* pages.status(id, pages.navigations(id))
			}),
		tab_close: ({ tab }, { client }) =>
			enter(client.id, "tab_close", tab).pipe(
				Effect.map((id) => {
					if (popups.contentsOf(id) === undefined) return browser.close(id)
					release(id)
					publishAgents()
				}),
			),
		tab_navigate: ({ tab, url, timeout }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "tab_navigate", tab)
				const resolved = yield* allowedUrl(url)
				return yield* load(id, resolved, timeout ?? DEFAULT_TIMEOUT_MS)
			}),
		tab_history: ({ tab, go, timeout }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "tab_history", tab)
				const contents = yield* tabContents(id)
				return yield* act(
					id,
					timeout ?? DEFAULT_TIMEOUT_MS,
					Effect.sync(() => {
						if (go === "back") contents.goBack()
						else if (go === "forward") contents.goForward()
						else if (go === "reload") contents.reload()
						else contents.reloadIgnoringCache()
					}),
				)
			}),
		tab_move: ({ tab, zone, index }, { client }) =>
			enter(client.id, "tab_move", tab).pipe(
				Effect.map((id) => browser.move(id, zone, index ?? Number.POSITIVE_INFINITY)),
			),

		group_create: ({ name, color, tabs }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "group_create")
				yield* visibleTabs(tabs ?? [])
				const id = browser.createGroup(name, color ?? "Purple", tabs ?? [])
				return (
					browser.agentState().groups.find((each) => each.id === id) ?? {
						id,
						name,
						color: color ?? "Purple",
						collapsed: false,
						tabs: [],
					}
				)
			}),
		group_add: ({ group, tabs }, { client }) =>
			enterBrowser(client.id, "group_add").pipe(
				Effect.andThen(visibleTabs(tabs)),
				Effect.andThen(
					Effect.suspend(() =>
						browser.agentState().groups.some((each) => each.id === group)
							? Effect.sync(() => browser.addToGroup(group, tabs))
							: Effect.fail(fail("NotAvailable", `No group ${group}`)),
					),
				),
			),
		group_ungroup: ({ tabs }, { client }) =>
			enterBrowser(client.id, "group_ungroup").pipe(
				Effect.andThen(visibleTabs(tabs)),
				Effect.map(() => browser.ungroup(tabs)),
			),
		group_close: ({ group }, { client }) =>
			enterBrowser(client.id, "group_close").pipe(
				Effect.andThen(
					Effect.suspend(() =>
						browser.agentState().groups.some((each) => each.id === group)
							? Effect.sync(() => browser.closeGroup(group))
							: Effect.fail(fail("NotAvailable", `No group ${group}`)),
					),
				),
			),

		action_list: (_, { client }) =>
			enterBrowser(client.id, "action_list").pipe(
				Effect.map(() => {
					const state = browser.agentState()
					return ACTIONS.map((action) => ({
						id: action.id,
						title: action.title,
						shortcut:
							state.shortcuts?.[action.id] === undefined
								? action.shortcut
								: (state.shortcuts[action.id]?.[0] ?? null),
						available: actionAvailable(action.id, state),
					}))
				}),
			),
		action_run: ({ id }, { client }) =>
			enterBrowser(client.id, "action_run").pipe(
				Effect.andThen(outsidePrivate),
				// Most actions act on the active tab, so its site is asked about as a tab request's is.
				Effect.andThen(Effect.suspend(() => guardSite(activeUrl()))),
				Effect.andThen(
					Effect.suspend(() =>
						actionAvailable(id, browser.agentState())
							? Effect.sync(() => browser.runAgentAction(id))
							: Effect.fail(fail("NotAvailable", `${id} cannot run now`)),
					),
				),
			),

		site_permission: ({ tab, permission, setting }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "site_permission", tab)
				const contents = yield* tabContents(id)
				if (setting === "Allow")
					yield* ask(
						"permissions",
						`Allow this site to use the ${permission.toLowerCase()}?`,
						`For ${hostOf(contents.url())}`,
					)
				browser.setSitePermission(permission, setting, contents)
			}),
		site_mute: ({ tab, muted }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "site_mute", tab)
				browser.setSiteMuted(yield* tabContents(id), muted)
			}),
		site_zoom: ({ tab, direction }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "site_zoom", tab)
				browser.zoomSite(direction, yield* tabContents(id))
			}),
		site_clear_data: ({ tab }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "site_clear_data", tab)
				const contents = yield* tabContents(id)
				yield* ask(
					"clear-data",
					"Clear this site's cookies and data?",
					`It signs you out of ${hostOf(contents.url())}.`,
				)
				yield* browser.clearSiteData(contents)
			}),

		extension_install: ({ id }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "extension_install")
				yield* outsidePrivate
				yield* ask("extensions", "Install an extension?", `Chrome Web Store id ${id}`)
				yield* browser
					.installExtension(id)
					.pipe(
						Effect.mapError(({ cause }) =>
							fail("PageError", `Could not install ${id}: ${String(cause)}`),
						),
					)
			}),
		extension_uninstall: ({ id }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "extension_uninstall")
				yield* outsidePrivate
				const name = browser.agentState().extensions.find((each) => each.id === id)?.name
				if (name === undefined) return yield* fail("NotAvailable", `No extension ${id}`)
				yield* ask("extensions", `Remove ${name}?`, `Extension ${id}`)
				browser.uninstallExtension(id)
			}),
		extension_pin: ({ id, pinned }, { client }) =>
			enterBrowser(client.id, "extension_pin").pipe(
				Effect.andThen(outsidePrivate),
				Effect.map(() => browser.setExtensionPinned(id, pinned)),
			),
		extension_popup: ({ id }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "extension_popup")
				yield* outsidePrivate
				if (isPasswordManager(id))
					yield* ask(
						`site:extension:${id}`,
						"Let an agent open your password manager?",
						"Its popup shows and fills your saved passwords.",
					)
				const popup = yield* popups.open(id)
				yield* drive(popup.tab)
				return popup
			}),
		extension_popups: (_, { client }) =>
			enterBrowser(client.id, "extension_popups").pipe(Effect.map(popups.list)),
		extension_popup_close: ({ tab }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "extension_popup_close")
				if (popups.contentsOf(tab) === undefined)
					return yield* fail("NoSuchTab", `No extension popup ${tab}`)
				release(tab)
				publishAgents()
			}),

		extension_logs: ({ id, since, level }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "extension_logs")
				yield* outsidePrivate
				if (!browser.agentState().extensions.some((each) => each.id === id))
					return yield* fail("NotAvailable", `No extension ${id}`)
				if (isPasswordManager(id))
					yield* ask(
						`site:extension:${id}`,
						"Let an agent read your password manager's logs?",
						"What it logged may name the sites you use and the items in your vault.",
					)
				return browser
					.extensionLogs(id, since ?? 0)
					.filter((entry) => atLeastLevel(entry.level, level ?? "debug"))
			}),

		downloads: (_, { client }) =>
			enterBrowser(client.id, "downloads").pipe(
				Effect.map(() =>
					browser.agentState().downloads.map((download) => ({
						...download,
						path: join(desktop.path("downloads"), download.name),
					})),
				),
			),

		mod_list: (_, { client }) =>
			enterBrowser(client.id, "mod_list").pipe(
				Effect.andThen(outsidePrivate),
				Effect.map(() =>
					browser
						.mods()
						.views()
						.map(({ manifest, enabled }) => ({ manifest, enabled })),
				),
			),
		mod_save: ({ manifest, enabled }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "mod_save")
				yield* outsidePrivate
				const problem = modProblem(manifest)
				if (problem) return yield* fail("Invalid", problem)
				const mods = browser.mods()
				const previous = mods.find(manifest.id)
				const turnOn = enabled ?? previous?.enabled ?? true
				const source = manifest.sidebar?.source
				if (manifest.content) yield* guardSite(`https://${manifest.content.host}/`)
				if (source) yield* guardSite(source.url)
				const { content, ...contributions } = manifest
				const code = manifest.ui?.source ?? manifest.sidebar?.widget?.source
				// The bundle is listed on its own below, cut to what a dialog can show.
				const listed = {
					...contributions,
					...(manifest.ui && { ui: { ...manifest.ui, source: undefined } }),
					...(manifest.sidebar?.widget && {
						sidebar: {
							...manifest.sidebar,
							widget: { ...manifest.sidebar.widget, source: undefined },
						},
					}),
				}
				const detail = [
					turnOn ? "Enabled" : "Disabled",
					manifest.ui && "Runs custom Effect UI on the declared browser surfaces.",
					manifest.ui?.state === "profile" &&
						"Can read and save this mod’s shared state in this profile across restarts and updates.",
					previous?.manifest.ui?.state === "profile" &&
						manifest.ui?.state !== "profile" &&
						"Replacing this mod will clear its saved data.",
					manifest.sidebar?.widget ? "Runs custom JavaScript in an isolated sidebar widget." : "",
					content ? `Can change pages on ${content.host} and its subdomains.` : "",
					source ? `Reads ${source.url} every ${source.minutes} minutes while enabled.` : "",
					content?.js ? `JavaScript run in each matching page:\n${content.js}` : "",
					content?.css ? `CSS:\n${content.css}` : "",
					JSON.stringify(listed, null, 2),
					code ? bundleShown(code) : "",
					"Allow Until Stopped lets agents keep updating this mod without asking until you press Stop, as long as it reaches the same sites, feed and storage.",
				]
					.filter(Boolean)
					.join("\n")
					// Keep control characters from hiding or reversing text in the native approval dialog.
					.replace(
						/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
						(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
					)
				yield* ask(
					modReach(manifest),
					`Let an agent ${previous ? "replace" : "install"} Bark mod “${manifest.id}”?`,
					detail,
				)
				if (
					browser.mods() !== mods ||
					mods.find(manifest.id)?.manifest !== previous?.manifest ||
					mods.find(manifest.id)?.enabled !== previous?.enabled
				)
					return yield* fail(
						"NotAvailable",
						"The profile or mod changed during approval. Try again.",
					)
				mods.save(manifest, turnOn)
				return { manifest, enabled: turnOn }
			}),
		mod_delete: ({ id }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "mod_delete")
				yield* outsidePrivate
				const mods = browser.mods()
				const mod = mods.find(id)
				if (!mod) return yield* fail("NotAvailable", `No Bark mod named ${id}`)
				yield* ask("extensions", `Let an agent delete “${mod.manifest.name}”?`, id, false)
				if (browser.mods() !== mods || mods.find(id)?.manifest !== mod.manifest)
					return yield* fail(
						"NotAvailable",
						"The profile or mod changed during approval. Try again.",
					)
				mods.remove(id)
			}),

		boost_list: (_, { client }) =>
			enterBrowser(client.id, "boost_list").pipe(
				Effect.andThen(outsidePrivate),
				Effect.map(browser.boosts),
			),
		boost_save: ({ site, ...fields }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "boost_save")
				yield* outsidePrivate
				const host = boostSiteOf(site)
				if (host === null || !isBoostableHost(host))
					return yield* fail("Invalid", `${site} is not a site that can be boosted`)
				if (
					(fields.js !== undefined && fields.js.length > CODE_SHOWN) ||
					(fields.css !== undefined && fields.css.length > CODE_SHOWN)
				)
					return yield* fail(
						"Invalid",
						`A boost's CSS and JavaScript may be ${CODE_SHOWN} characters each`,
					)
				yield* guardSite(`https://${host}/`)
				const proposed = changedBoost(browser.boostForHost(host), fields)
				const existing = browser.boosts().some((each) => each.id === proposed.id)
				// New JavaScript is asked about every time: an earlier Allow Until Stopped covers the rest.
				yield* ask(
					"boosts",
					existing ? `Let an agent change your boost for ${host}?` : `Let an agent boost ${host}?`,
					boostDetail(proposed),
					boostJsOf(proposed) === "" ||
						boostJsOf(proposed) ===
							boostJsOf(browser.boosts().find((each) => each.host === host)),
				)
				// The change goes on the boost as it is now, which the user may have changed while asked.
				const boost = changedBoost(browser.boostForHost(host), fields)
				browser.saveBoost(boost)
				return boost
			}),
		boost_delete: ({ site }, { client }) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "boost_delete")
				yield* outsidePrivate
				const host = boostSiteOf(site)
				const boost = browser.boosts().find((each) => each.host === host)
				if (boost === undefined) return yield* fail("NotAvailable", `No boost for ${site}`)
				yield* guardSite(`https://${boost.host}/`)
				yield* ask("boosts", `Delete your boost for ${boost.host}?`, boostDetail(boost))
				browser.deleteBoost(boost.id)
			}),

		snapshot: ({ tab, interactive, compact, depth, ref, urls }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "snapshot", tab)
				const result = yield* pages.snapshot(id, {
					interactive: interactive ?? false,
					compact: compact ?? false,
					depth: depth ?? Number.POSITIVE_INFINITY,
					ref: ref ?? null,
					urls: urls ?? false,
					find: null,
				})
				const contents = yield* tabContents(id)
				return { tab: id, url: contents.url(), title: contents.title(), ...result }
			}),
		find: ({ tab, text }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "find", tab)
				const result = yield* pages.snapshot(id, {
					interactive: false,
					compact: false,
					depth: Number.POSITIVE_INFINITY,
					ref: null,
					urls: false,
					find: text,
				})
				const contents = yield* tabContents(id)
				return { tab: id, url: contents.url(), title: contents.title(), ...result }
			}),
		text: ({ tab, ref }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "text", tab)
				const result = yield* pages.text(id, ref ?? null)
				const contents = yield* tabContents(id)
				return { tab: id, url: contents.url(), ...result }
			}),
		screenshot: ({ tab, fullPage, ref }, { client }) =>
			enter(client.id, "screenshot", tab).pipe(
				Effect.flatMap((id) => pages.screenshot(id, fullPage ?? false, ref ?? null)),
				Effect.map((shot) => shot.image),
			),
		screenshot_styled: (
			{ tab, url, device, fullPage, ref, image, wait, timeout, backgroundImage, format, ...look },
			{ client },
		) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "screenshot_styled")
				const drawn = (pictured: Pictured) =>
					Result.match(styleOf(look, pictured), {
						onFailure: (problem) => Effect.fail(fail("Invalid", problem)),
						onSuccess: Effect.succeed,
					})
				// What is wrong with the look or the pictures is said before a page is opened or the user
				// asked anything: neither depends on what is pictured.
				yield* drawn({ kind: "piece", url: "" })
				if (backgroundImage !== undefined && dataUrlOf(backgroundImage) === null)
					return yield* fail("Invalid", "The background's picture is not a PNG, JPEG or WebP")
				const draw = (
					resolved: Resolved,
					source: {
						readonly image: Uint8Array
						readonly points: number | null
						readonly cut: boolean
					},
					of: TabId | undefined,
				) =>
					renderShot({
						session: browser.sessionOf(of),
						image: source.image,
						points: source.points,
						backdrop: backgroundImage ?? null,
						style: resolved.style,
						scale: resolved.scale,
						format: format ?? "png",
						quality: resolved.quality,
						cut: source.cut,
					})
				// A picture of the agent's own: nothing of the browser's is pictured.
				if (image !== undefined) {
					if (url !== undefined || device !== undefined || ref !== undefined || fullPage === true)
						return yield* fail(
							"Invalid",
							"An image is styled as it is: leave out url, device, ref and fullPage",
						)
					return yield* draw(
						yield* drawn({ kind: "piece", url: "" }),
						{ image, points: null, cut: false },
						undefined,
					)
				}
				// The tab as it is, or one element of it.
				if (url === undefined && device === undefined) {
					const id = yield* enter(client.id, "screenshot_styled", tab)
					const resolved = yield* drawn({
						kind: ref === undefined ? "page" : "piece",
						url: (yield* tabContents(id)).url(),
					})
					const shot = yield* pages.screenshot(id, fullPage ?? false, ref ?? null)
					if (shot.image.length > MAX_PICTURE_BYTES)
						return yield* fail(
							"Invalid",
							`The tab's picture is ${Math.round(shot.image.length / (1024 * 1024))} MB, more than a shot is styled from: give the page's url instead, which pictures it more lightly${fullPage === true ? ", or leave out fullPage" : ""}`,
						)
					return yield* draw(resolved, { ...shot, cut: false }, id)
				}
				// A page rendered for the shot, on a device, in the session of the tab given or on screen.
				if (ref !== undefined)
					return yield* fail(
						"Invalid",
						"A ref names an element of the tab as it is: leave out url and device to picture it",
					)
				const on = deviceNamed(device ?? "laptop")
				if (on === undefined)
					return yield* fail(
						"Invalid",
						`No device ${device}: use ${Object.keys(DEVICES).join(", ")}, or WIDTHxHEIGHT`,
					)
				const pictured =
					url === undefined || tab !== undefined
						? yield* enter(client.id, "screenshot_styled", tab)
						: undefined
				const target =
					url === undefined
						? pictured === undefined
							? ""
							: (yield* tabContents(pictured)).url()
						: yield* allowedUrl(url)
				const resolved = yield* drawn({ kind: kindOn(on, fullPage === true), url: target })
				const [shot] = yield* captureDevices({
					url: target,
					session: browser.sessionOf(pictured),
					devices: [on],
					fullPage: fullPage ?? false,
					// A whole page is many screens of pixels, and as a PNG can be more than a shot is styled
					// from. It is drawn far smaller than it is pictured, where a good JPEG is not told apart.
					format: fullPage === true ? "jpeg" : "png",
					quality: fullPage === true ? 95 : 100,
					scale: null,
					maxHeight: STYLED_MAX_HEIGHT,
					settleMs: wait ?? 300,
					timeoutMs: timeout ?? DEFAULT_TIMEOUT_MS,
				})
				if (shot === undefined) return yield* fail("PageError", `${on.name} gave no picture`)
				return yield* draw(resolved, { image: shot.image, points: on.width, cut: shot.cut }, pictured)
			}),

		click: ({ tab, ref, button, double }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "click", tab)
				yield* guardRef(id, ref)
				return yield* act(
					id,
					DEFAULT_TIMEOUT_MS,
					pages.click(id, ref, button ?? "left", double === true ? 2 : 1),
				)
			}),
		hover: ({ tab, ref }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "hover", tab)
				yield* guardRef(id, ref)
				return yield* act(id, DEFAULT_TIMEOUT_MS, pages.hover(id, ref))
			}),
		fill: ({ tab, ref, text, submit }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "fill", tab)
				yield* guardRef(id, ref)
				return yield* act(
					id,
					DEFAULT_TIMEOUT_MS,
					Effect.gen(function* () {
						yield* pages.fill(id, ref, text, (sensitive) => askSensitive(id, sensitive))
						if (submit === true) yield* pages.press(id, "Enter")
					}),
				)
			}),
		fill_form: ({ tab, fields }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "fill_form", tab)
				return yield* act(
					id,
					DEFAULT_TIMEOUT_MS,
					pages.fillForm(id, fields, (ref, sensitive) =>
						guardRef(id, ref).pipe(Effect.andThen(askSensitive(id, sensitive))),
					),
				)
			}),
		type: ({ tab, text }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "type", tab)
				yield* askSensitive(id, yield* pages.focusedSensitive(id))
				return yield* act(id, DEFAULT_TIMEOUT_MS, pages.insertText(id, text))
			}),
		press: ({ tab, key }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "press", tab)
				yield* askSensitive(id, yield* pages.focusedSensitive(id))
				return yield* act(id, DEFAULT_TIMEOUT_MS, pages.press(id, key))
			}),
		select: ({ tab, ref, values }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "select", tab)
				yield* guardRef(id, ref)
				return yield* act(id, DEFAULT_TIMEOUT_MS, pages.selectOptions(id, ref, values))
			}),
		scroll: ({ tab, ref, dx, dy }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "scroll", tab)
				if (ref !== undefined) yield* guardRef(id, ref)
				return yield* act(id, 0, pages.scroll(id, ref ?? null, dx ?? 0, dy ?? 0))
			}),
		upload: ({ tab, ref, files }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "upload", tab)
				yield* guardRef(id, ref)
				// Each upload is asked about: an earlier Allow would otherwise hand over any other file too.
				yield* ask("upload", "Upload files to this page?", files.join("\n"), false)
				return yield* act(id, DEFAULT_TIMEOUT_MS, pages.upload(id, ref, files))
			}),
		wait: ({ tab, text, textGone, ref, load: untilLoaded, ms, timeout }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "wait", tab)
				const before = pages.navigations(id)
				if (ms !== undefined) yield* Effect.sleep(ms)
				if (text !== undefined || textGone !== undefined || ref !== undefined || untilLoaded === true)
					yield* pages.wait(
						id,
						{
							text: text ?? null,
							textGone: textGone ?? null,
							ref: ref ?? null,
							load: untilLoaded === true,
						},
						timeout ?? DEFAULT_TIMEOUT_MS,
					)
				return yield* pages.status(id, before)
			}),
		eval: ({ tab, expression }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "eval", tab)
				// Each script is asked about, as a boost's is: the one allowed says nothing of the next.
				yield* ask(
					"eval",
					"Run JavaScript in this page?",
					`On ${(yield* tabContents(id)).url()}:\n\n${expression.slice(0, 500)}`,
					false,
				)
				return yield* pages.evaluate(id, expression).pipe(
					Effect.timeoutOrElse({
						duration: EVAL_TIMEOUT_MS,
						orElse: () =>
							Effect.fail(
								fail("Timeout", `The script did not finish in ${EVAL_TIMEOUT_MS / 1000}s`),
							),
					}),
				)
			}),
		dialog: ({ tab, accept, text }, { client }) =>
			Effect.gen(function* () {
				const id = yield* enter(client.id, "dialog", tab)
				return yield* act(id, DEFAULT_TIMEOUT_MS, pages.dialog(id, accept, text ?? null))
			}),
		screenshot_devices: (
			{ url, tab, devices, sizes, fullPage, format, quality, scale, maxHeight, wait, timeout },
			{ client },
		) =>
			Effect.gen(function* () {
				yield* enterBrowser(client.id, "screenshot_devices")
				// The tab's page in the tab's session, or the URL in the session of the tab given or on
				// screen: the pictures show what the user, signed in, would see.
				const pictured =
					url === undefined || tab !== undefined
						? yield* enter(client.id, "screenshot_devices", tab)
						: undefined
				const contents = pictured === undefined ? undefined : yield* tabContents(pictured)
				const target = url === undefined ? (contents?.url() ?? "") : yield* allowedUrl(url)
				const named = devices ?? (sizes === undefined ? DEFAULT_DEVICES : [])
				const chosen: Array<Device> = []
				for (const name of named) {
					const preset = presetOf(name)
					if (preset === undefined)
						return yield* fail(
							"Invalid",
							`No device ${name}: use ${Object.keys(DEVICES).join(", ")}, or sizes`,
						)
					chosen.push(preset)
				}
				for (const size of sizes ?? []) {
					if (size.width < 100 || size.height < 100 || size.width > 4000 || size.height > 4000)
						return yield* fail(
							"Invalid",
							`A size is 100 to 4000 pixels a side, not ${size.width}×${size.height}`,
						)
					chosen.push({
						name: size.name ?? `${size.width}x${size.height}`,
						width: size.width,
						height: size.height,
						pixelRatio: 1,
						mobile: size.mobile ?? false,
					})
				}
				return yield* captureDevices({
					url: target,
					session: browser.sessionOf(pictured),
					devices: chosen,
					fullPage: fullPage ?? false,
					format: format ?? "jpeg",
					quality: Math.min(100, Math.max(1, quality ?? 80)),
					scale: scale === 0 ? null : (scale ?? 1),
					maxHeight: maxHeight ?? 6_000,
					settleMs: wait ?? 300,
					timeoutMs: timeout ?? DEFAULT_TIMEOUT_MS,
				})
			}),
		run_code: ({ code, timeout }, options) =>
			Effect.gen(function* () {
				yield* enterBrowser(options.client.id, "run_code")
				const result = yield* runCode({
					code,
					timeoutMs: timeout ?? CODE_TIMEOUT_MS,
					tags: CODE_TAGS,
					// Each call is a request of this client's, as if it had sent it over the socket.
					call: (tag, payload) => callFromCode(tag, payload, options),
				})
				return pictureOut(result.value, result.logs, result.ms)
			}),
	})

	const Handlers = ControlRpcs.toLayer(Effect.succeed(handlers))

	/**
	 * Runs one request a script made, decoding what it passed with the request's own schema. A failure is
	 * an answer too: the script gets it as an error to catch.
	 * BOUNDARY: `payload` is whatever the script passed.
	 */
	const callFromCode = (
		tag: string,
		payload: unknown,
		options: HandlerOptions,
	): Effect.Effect<CallAnswer> => {
		const rpc = ControlRpcs.requests.get(tag)
		if (rpc === undefined || !CODE_TAGS.includes(tag))
			return Effect.succeed({ ok: false, reason: "Invalid", message: `bark has no ${tag}` })
		return Schema.decodeUnknownEffect(rpc.payloadSchema)(bytesAsBase64(payload ?? {})).pipe(
			Effect.mapError((error) => fail("Invalid", `bark.${tag}: ${error.message}`)),
			Effect.flatMap((decoded) =>
				// SAFETY: the tag names this handler and `decoded` was decoded with its own payload schema.
				(
					handlers[tag as keyof typeof handlers] as (
						payload: unknown,
						options: HandlerOptions,
					) => Effect.Effect<unknown, ControlError>
				)(decoded, options),
			),
			Effect.map((value): CallAnswer => ({ ok: true, value })),
			Effect.catch((error) =>
				Effect.succeed<CallAnswer>(
					error instanceof ControlError
						? { ok: false, reason: error.reason, message: error.message }
						: { ok: false, reason: "PageError", message: String(error) },
				),
			),
		)
	}

	/** Says where the socket is, once it listens; owner-only, like the directory it is in. */
	const Discovery = Layer.effectDiscard(
		Effect.gen(function* () {
			yield* SocketServer.SocketServer
			// A named pipe is no file (`prepare`).
			if (process.platform !== "win32") yield* fs.chmod(socket, 0o600)
			const file = discoveryFile(profile)
			yield* Effect.acquireRelease(
				fs.writeFileString(
					file,
					encodeDiscovery({ socket, pid: process.pid, protocolVersion: PROTOCOL_VERSION }),
					{ mode: 0o600 },
				),
				() => Effect.sync(() => removeOwnDiscovery(file)),
			)
		}),
	)

	const Server = Layer.mergeAll(RpcServer.layer(ControlRpcs, { onDisconnect: disconnect }), Discovery).pipe(
		Layer.provide(Handlers),
		Layer.provide(RpcServer.layerProtocolSocketServer),
		Layer.provide(RpcSerialization.layerNdjsonWith({ maxBufferSize: MAX_MESSAGE_CHARS })),
		Layer.provide(NodeSocketServer.layer({ path: socket })),
	)

	/** Why the socket's directory is not the user's alone (`socketDirProblem`), or `null`. POSIX only. */
	const privateDirProblem = (directory: string) =>
		Effect.try({
			try: () => {
				const stats = lstatSync(directory)
				return socketDirProblem(
					{
						isDirectory: stats.isDirectory(),
						isSymbolicLink: stats.isSymbolicLink(),
						uid: stats.uid,
						mode: stats.mode,
					},
					process.getuid?.() ?? stats.uid,
				)
			},
			catch: (cause) => new SocketDirUnsafe({ problem: String(cause) }),
		})

	const server = yield* FiberHandle.make<never, unknown>()
	/**
	 * Makes the socket's directory the user's alone and clears what a crash left in it. A named pipe on
	 * Windows (`socketPath`) has no directory: its random name, which only the discovery file in the user's
	 * profile gives, keeps it, and the pipe goes with the process that made it.
	 */
	const prepare = Effect.gen(function* () {
		if (process.platform === "win32") return
		const directory = dirname(socket)
		yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
		// A directory that is not the user's own is left alone: it is not made private, nor listened in.
		const before = yield* privateDirProblem(directory)
		if (before !== null && before !== OPEN_TO_OTHERS)
			return yield* new SocketDirUnsafe({ problem: before })
		yield* fs.chmod(directory, 0o700)
		const after = yield* privateDirProblem(directory)
		if (after !== null) return yield* new SocketDirUnsafe({ problem: after })
		yield* fs.remove(socket, { force: true })
		// Sockets of Bark processes that are gone, which a crash leaves behind.
		for (const file of yield* fs.readDirectory(directory)) {
			const pid = socketPid(file)
			if (pid !== null && pid !== process.pid && !alive(pid))
				yield* fs.remove(join(directory, file), { force: true })
		}
	})
	const start = Effect.gen(function* () {
		const prepared = yield* prepare.pipe(
			Effect.as(true),
			Effect.catch((error) =>
				Effect.logWarning(`Agent control cannot use ${socket}`, error).pipe(Effect.as(false)),
			),
		)
		if (!prepared) return
		yield* FiberHandle.run(
			server,
			Layer.launch(Server).pipe(
				Effect.tapCause((cause) =>
					Cause.hasInterruptsOnly(cause)
						? Effect.void
						: Effect.logWarning("Agent control stopped", cause),
				),
				// The socket server removes its socket when it closes.
				Effect.ensuring(
					Effect.sync(() => {
						clients.clear()
						releaseAll()
					}),
				),
			),
		)
	})
	const stop = FiberHandle.clear(server)
	/** Starting and stopping one at a time: quick toggles must not interleave them. */
	const lifecycle = yield* Semaphore.make(1)

	// A download a driven tab starts asks first: the agent may have clicked something it did not mean to.
	browser.onDownload((contents) =>
		ask("download", "Let an agent download a file?", `From ${contents.url()}`).pipe(
			Effect.as(true),
			Effect.orElseSucceed(() => false),
		),
	)
	let enabled = browser.state().agent.enabled
	if (enabled) yield* start
	browser.onChange(() => {
		const next = browser.state().agent.enabled
		if (next === enabled) return
		enabled = next
		runFork(lifecycle.withPermit(next ? start : stop))
	})
	// Stop drops every connection; control stays on for the next agent.
	browser.onStopAgents(() =>
		runFork(
			lifecycle.withPermit(
				Effect.andThen(
					stop,
					Effect.suspend(() => {
						releaseAll()
						return enabled ? start : Effect.void
					}),
				),
			),
		),
	)
	desktop.willQuit(() => removeOwnDiscovery(discoveryFile(profile)))
})
