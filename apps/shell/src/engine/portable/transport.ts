import { Context, Data, Effect, Queue, Schema, Stream, type Cause } from "effect"
import { Channel } from "@bark/protocol/channels"
import type { Rect } from "@bark/protocol"
import type { CookieDetails, DevTools, PageMenuContext, UiRole, WindowOptions } from "@bark/engine"

/**
 * What the platform says of a view, whoever draws it: a page of the engine's (`PageTransport`), or the
 * browser's own UI (`ChromeTransport`), which takes what any view does. A view handle is allocated
 * synchronously. Its native peer acknowledges creation later (`Ready`).
 */
export type ViewCommand =
	| { op: "bounds"; id: number; rect: Rect }
	| { op: "visible" | "mute"; id: number; value: boolean }
	| { op: "radius" | "zoom"; id: number; value: number }
	| { op: "background"; id: number; value: string }
	| { op: "message"; id: number; channel: string; payload: unknown }
	/**
	 * `offset` is how far along Back and Forward the address is from where the page is. `state` is what a
	 * page's `history()` gave for the entry on a host that keeps closed pages (`PageTransport.keepsPages`):
	 * the page comes back as that one was left, with its scroll and its form.
	 */
	| { op: "navigate"; id: number; url: string; offset?: number; state?: string }
	/** `fromOrigin` loads the page again from its server, past what the cache holds of it. */
	| { op: "reload"; id: number; fromOrigin?: boolean }
	| { op: "dispose" | "focus" | "print" | "devtools"; id: number }
	/** The file leaves the view under the pointer, whose button is down, for the Finder or another app. */
	| { op: "dragFile"; id: number; value: string }
	| { op: "find"; id: number; text: string; backwards: boolean; request: number }
	/** Ends a search. The match it was on stays selected, as the page's selection, unless `clear`. */
	| { op: "stopFind"; id: number; clear: boolean }
	/** Agent control lets go of the page: its dialogs show again (`AgentRequest`'s `watch`). */
	| { op: "agent"; id: number; action: "watch"; value: false }
	/** Opens `url` in a window of its own, in the page's session: a link the page's owner let be a window. */
	| { op: "popup"; id: number; url: string }
	/** One of the sidebar's media player's buttons, for a tab's page (`media-page.ts`). */
	| { op: "mediaAction"; id: number; value: "play" | "pause" | "previoustrack" | "nexttrack" }
	/** The sidebar's media player seeking a tab's page to a time in seconds (`media-page.ts`). */
	| { op: "mediaSeek"; id: number; value: number }

/** What the platform says to the engine of its pages, their sessions and their downloads. */
type PageCommand =
	| { op: "create"; id: number; profile: string; store: string | null }
	| ViewCommand
	| { op: "retire"; id: number; profile: string }
	/**
	 * What the profile's pages' own menus add, under a submenu named `label`, each where its `context` is
	 * under the pointer, as `Session.setPageMenu` says. The one chosen comes back as `MenuItem`.
	 */
	| {
			op: "pageMenu"
			id: 0
			profile: string
			label: string
			items: ReadonlyArray<{ key: number; label: string; context: PageMenuContext }>
	  }
	| PageAnswer
	| DownloadCommand

/**
 * What the platform says to the host that draws the browser itself: its windows, the UI's own views, what
 * the UI's scheme serves, the clipboard and the Dock.
 */
type ChromeCommand =
	| { op: "shortcuts"; id: number; shortcuts: string[] }
	| { op: "createUi"; id: number; role: UiRole }
	| ViewCommand
	| {
			op: "window"
			role: WindowOptions["role"]
			shortcuts: string[]
			id: number
			width: number
			height: number
			minWidth: number
			minHeight: number
			fullScreenable?: boolean
			/** The desktop shows, blurred, through the window's clear backdrop (Settings ▸ Window opacity). */
			translucent?: boolean
	  }
	/** The views of window `id`, back to front. */
	| { op: "stack"; id: number; pages: number[] }
	| { op: "frame"; id: number; rect: Rect }
	| { op: "buttons" | "fullscreen" | "translucent"; id: number; value: boolean }
	| { op: "show" | "showInactive" | "close" | "minimize" | "maximize" | "focusWindow"; id: number }
	| { op: "clipboard"; id: number; value: string }
	| { op: "ui"; id: number; query: Readonly<Record<string, string>> }
	| { op: "resource"; id: number; mime: string; data: string }
	/** The bar under the app's icon: none, one that only says something is arriving (`null`), or a share. */
	| { op: "dockProgress"; id: number; shown: boolean; value: number | null }

/** Everything said down a host's line, on a host that carries pages and chrome on one. */
export type Command = PageCommand | ChromeCommand

/**
 * What the shell says of a download. A download is no page's or window's, so `id` is 0 and `download`
 * names it, with the number its `Download` event came with.
 */
type DownloadCommand =
	/** Downloads `url` in the profile's store, as a link to it would: `Download` follows. */
	| { op: "download"; id: 0; profile: string; store: string | null; url: string }
	/** Where the download is written: a file that is not there yet, in a folder that is. */
	| { op: "downloadTo"; id: 0; download: number; path: string }
	/** A pause keeps what arrived for `downloadResume`; one that cannot be resumed ends, `Interrupted`. */
	| { op: "downloadPause" | "downloadResume" | "downloadCancel"; id: 0; download: number }

/** What the shell answers a page that asked. */
type PageAnswer =
	/** The answer to `SignIn`: the name and password to sign in with, or neither to sign in as nobody. */
	| { op: "credentials"; id: number; serial: number; username?: string; password?: string }
	/**
	 * The answer to `Certificate` (whether to go on to the site anyway), to `External` (whether to open it)
	 * and to `Permission` (whether the page may have what it asked for).
	 */
	| { op: "trust" | "external" | "permission"; id: number; serial: number; value: boolean }
	/** The answer to `Navigating`: the page may go on, with what had to be done first done. */
	| { op: "navigating"; id: number; serial: number }

type Request =
	/**
	 * `gesture` runs `code`, an expression, as if the person had clicked, and waits for the promise it may
	 * give: what Picture in Picture and playing media ask for.
	 */
	| { op: "script"; id: number; code: string; world?: number; gesture?: boolean }
	| {
			op: "clear"
			id: number
			profile: string
			store: string | null
			origin?: string
			cache: boolean
	  }
	| { op: "cookies"; id: number; profile: string; store: string | null }
	| {
			op: "setCookies"
			id: number
			profile: string
			store: string | null
			cookies: ReadonlyArray<CookieDetails>
	  }
	| { op: "capture"; id: number; maxWidth?: number }
	/** The page's top `height` points across its width, as BGRA pixels at the screen's scale, in base64. */
	| { op: "captureTop"; id: number; height: number }
	| ({ op: "extensions"; id: 0; profile: string; store: string | null } & ExtensionsRequest)
	| AgentRequest

/**
 * What is asked of a profile's Chrome extensions, on an engine that runs them (`extensions.rs` in
 * `bark-chromium`): the list, loading the unpacked extension in a folder (answered with the list),
 * removing one, turning one on or off, and, in Bark's build of CEF, running a toolbar button's click
 * over a page and what the button shows there.
 */
export type ExtensionsRequest =
	| { readonly action: "list" }
	| { readonly action: "load"; readonly path: string }
	| { readonly action: "remove"; readonly extension: string }
	| { readonly action: "enable"; readonly extension: string; readonly enabled: boolean }
	/** A click on `extension`'s toolbar button over page `page`, run by Chrome (Bark's build of CEF only). */
	| { readonly action: "run"; readonly extension: string; readonly page: number }
	/** What `extension`'s toolbar button shows over page `page` (Bark's build of CEF only). */
	| { readonly action: "state"; readonly extension: string; readonly page: number }

/**
 * What agent control asks of a page's host (`Agent.swift`): an `action` and its fields, one per row of
 * the table in `docs/rune-extensions-and-agents.md`. `DevToolsFailed` names what a host cannot do.
 */
type AgentRequest = { readonly op: "agent"; readonly id: number } & AgentFields
export interface AgentFields {
	readonly action: string
	readonly [field: string]: AgentValue
}
/** A field of an agent request, as JSON. */
export type AgentValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| ReadonlyArray<AgentValue>
	| { readonly [field: string]: AgentValue }

const id = Schema.Int
/**
 * How the page got to an address among its own Back and Forward, from a host whose engine moves along them
 * unasked (a swipe, the page's `history.back()`, a `pushState`): a new entry after the one it was on, one
 * in that entry's place, or `by` so many entries along those there were. A host that cannot say sends
 * neither, and its `Commit` is a new entry and its `InPage` the same entry rewritten.
 */
const step = {
	entry: Schema.optional(Schema.Literals(["Push", "Replace", "Move"])),
	by: Schema.optional(Schema.Int),
}
export const Event = Schema.TaggedUnion({
	Ready: { id },
	/**
	 * `code` is Chromium's net error for the failure, where the host knows one, and `-3` for a load that
	 * was only stopped. `domain` is the host's own name for where its code is from, before it is translated.
	 */
	Failed: {
		id,
		message: Schema.String,
		code: Schema.optional(Schema.Int),
		domain: Schema.optional(Schema.String),
	},
	Start: { id },
	/** `pid` is the process the page now renders in, where the host can say (`Page.processId`). */
	Commit: { id, url: Schema.String, pid: Schema.optional(Schema.Int), ...step },
	/** The page moved within its document: a fragment, `pushState`, `replaceState`, or Back to one of those. */
	InPage: { id, url: Schema.String, ...step },
	Title: { id, title: Schema.String },
	/** The loaded page's icon, as a `data:` address the sidebar can draw, or "" for a page that has none. */
	Favicon: { id, icon: Schema.String },
	Finish: { id },
	/**
	 * The page's renderer went. `reason` is why, as `ProcessGone` names it (`crashed`, `oom`, `killed`),
	 * where the host can say.
	 */
	Crash: { id, reason: Schema.optional(Schema.Literals(["crashed", "oom", "killed"])) },
	Focus: { id },
	/**
	 * The page asks for `url` in a tab or a window, and stays where it is. `disposition` is where, by how
	 * the link was pressed (⌘, ⇧, the middle button); without one it is a tab in front.
	 */
	Open: {
		id,
		url: Schema.String,
		disposition: Schema.optional(Schema.Literals(["ForegroundTab", "BackgroundTab", "NewWindow"])),
	},
	Close: { id },
	Size: {
		id,
		x: Schema.optional(Schema.Finite),
		y: Schema.optional(Schema.Finite),
		width: Schema.Finite,
		height: Schema.Finite,
	},
	Key: { id, active: Schema.Boolean },
	FullScreen: { id, value: Schema.Boolean },
	Maximized: { id },
	Message: { id, channel: Schema.String, payload: Schema.Unknown },
	Result: { id, value: Schema.Unknown, error: Schema.optionalKey(Schema.String) },
	Resource: { id, url: Schema.String },
	/**
	 * A search's answer. `matches` is how often the text is on the page and `active` which of them the
	 * search stopped on, counting from 1; a host that could not count gives neither.
	 */
	Found: {
		id,
		request: Schema.Int,
		found: Schema.Boolean,
		matches: Schema.optional(Schema.Int),
		active: Schema.optional(Schema.Int),
	},
	Shortcut: { id, key: Schema.String },
	/** An item of a page's menu that the shell added (`pageMenu`) was chosen in page `id`. */
	MenuItem: { id, key: Schema.Int },
	KeyDown: { id, key: Schema.String },
	/** The page started to be heard, or stopped. */
	Audio: { id, audible: Schema.Boolean },
	/**
	 * A server or a proxy asks the page to sign in (HTTP authentication). The request waits for
	 * `credentials` with this `serial`. `host` has its port when that is not the scheme's own.
	 */
	SignIn: { id, serial: Schema.Int, host: Schema.String, realm: Schema.String, proxy: Schema.Boolean },
	/**
	 * A site's certificate is not trusted. The connection waits for `trust` with this `serial`. `error` is
	 * Chromium's name for what is wrong with it, which a WebKit page's `code` is translated to (`certificateError`);
	 * `mainFrame` is whether it is the page's own site rather than something the page loads.
	 */
	Certificate: {
		id,
		serial: Schema.Int,
		url: Schema.String,
		error: Schema.String,
		code: Schema.optional(Schema.Int),
		fingerprint: Schema.String,
		mainFrame: Schema.Boolean,
	},
	/**
	 * The page went to a link another app opens (`mailto:`, `tel:`, an app's own scheme), and stays where
	 * it is. Nothing opens until `external` allows it, with this `serial`. `app` is the app the system
	 * would open it in, and `source` the address of the frame that asked.
	 */
	External: {
		id,
		serial: Schema.Int,
		url: Schema.String,
		app: Schema.optional(Schema.String),
		source: Schema.String,
		mainFrame: Schema.Boolean,
	},
	/**
	 * The page asks for the camera, the microphone or the location, which nothing gives it until
	 * `permission` answers with this `serial`. `source` is the origin of the frame that asked.
	 */
	Permission: {
		id,
		serial: Schema.Int,
		permissions: Schema.Array(Schema.Literals(["Camera", "Microphone", "Location"])),
		source: Schema.String,
		mainFrame: Schema.Boolean,
	},
	/**
	 * The page's main frame is about to go to `url`, a redirect's address too, and waits for `navigating`
	 * with this `serial`, a short while at most, so the site's cookies from Bark's store are there first.
	 */
	Navigating: { id, serial: Schema.Int, url: Schema.String },
	/** The cookies of `profile`'s store changed in the engine (WebKit's cookie store observer). `id` is 0. */
	CookiesChanged: { id, profile: Schema.String },
	/** The window went to the Dock, or came back from it. */
	Minimized: { id, value: Schema.Boolean },
	/** The app stopped being the active one: another app was, or it was hidden. `id` is 0. */
	Resigned: { id },
	/**
	 * A download started, and waits to hear where it goes (`downloadTo`) or that it is not wanted
	 * (`downloadCancel`); nothing of it arrives before. Its `id` is its own, apart from the pages' and
	 * windows'. `profile` is whose store it is in, and `page` the page it came from: none for one the shell
	 * started. `total` is its size in bytes, where the server said.
	 */
	Download: {
		id,
		profile: Schema.String,
		page: Schema.optional(Schema.Int),
		url: Schema.String,
		name: Schema.String,
		total: Schema.optional(Schema.Finite),
	},
	DownloadProgress: { id, received: Schema.Finite, total: Schema.Finite },
	/** It ended, and nothing more is heard of it. `message` is the host's words for why it was cut off. */
	DownloadDone: {
		id,
		state: Schema.Literals(["Completed", "Cancelled", "Interrupted"]),
		message: Schema.optional(Schema.String),
	},
	/**
	 * A page an agent drives (`watch`) asks with `alert`, `confirm` or `prompt`, and waits for the agent's
	 * answer instead of showing it. `prompt` is the text a prompt starts with.
	 */
	Dialog: {
		id,
		kind: Schema.Literals(["alert", "confirm", "prompt"]),
		message: Schema.String,
		prompt: Schema.optional(Schema.String),
	},
	DialogClosed: { id },
	/**
	 * A DevTools protocol event of a page an agent drives (`watch`), on a host whose pages speak the
	 * protocol themselves (Chromium's): `sessionId` is the session of the frame or popup it is from, and
	 * none for the page's own. Its parameters are the protocol's, which whoever reads them decodes.
	 */
	Protocol: {
		id,
		method: Schema.String,
		params: Schema.Unknown,
		sessionId: Schema.optional(Schema.String),
	},
	/** An agent's script (`run_code`) makes a request, `payload` as JSON, answered with `serial`. */
	Call: { id, serial: Schema.Int, tag: Schema.String, payload: Schema.String },
	/** An agent's script logged something. */
	Console: {
		id,
		level: Schema.Literals(["debug", "info", "warning", "error"]),
		message: Schema.String,
	},
})
export type Event = typeof Event.Type

export class RequestFailed extends Data.TaggedError("RequestFailed")<{ readonly cause: unknown }> {}

/** Page scripts can report media and request a return to their tab. Other messages belong to the UI. */
export const PAGE_CHANNELS: ReadonlySet<string> = new Set([Channel.media, Channel.backToTab])
export const PAGE_FEATURES = [
	"DevTools",
	"ViewSource",
	"SitePermissions",
	"PictureInPicture",
	"WebNotifications",
] as const

/**
 * The engine's side of a host: its pages, their sessions, downloads and what agent control asks of them.
 * Another engine (Chromium, say) is another of these (`docs/engines.md`).
 */
export interface PageTransportDefinition {
	readonly name: string
	readonly isolatedWorlds: boolean
	/**
	 * Whether the host keeps what a page was as it closes (its Back and Forward, its scroll, its form), for
	 * a page restored from the history that page gave to come back the same.
	 */
	readonly keepsPages?: boolean
	/**
	 * What the host's pages do of what a portable host otherwise lacks (`PAGE_FEATURES`):
	 * its developer tools, `view-source:` pages, asking before a page uses the camera or the location, and
	 * Picture in Picture.
	 */
	readonly features?: ReadonlyArray<(typeof PAGE_FEATURES)[number]>
	readonly send: (command: PageCommand) => void
	// BOUNDARY: a script's return value is decoded by the caller.
	readonly request: (request: Request) => Effect.Effect<unknown, RequestFailed>
	readonly listen: (listener: (event: Event) => void) => () => void
	readonly quit: () => void
	/**
	 * How agent control drives the host's pages: a page's `DevTools` over `ask`, which sends the page's
	 * host an agent request. WebKit's emulate the protocol (`engine/webkit/devtools.ts`), and Chromium's
	 * pass it through (`engine/chromium/devtools.ts`). None on a host whose pages cannot be driven.
	 */
	readonly drive?: (
		id: number,
		ask: (fields: AgentFields) => Effect.Effect<unknown, RequestFailed>,
		/** Says, without waiting, that the page's dialogs show again. */
		release: () => void,
	) => PageDriver
	/**
	 * Whether the host also makes agent control's own pages (`Engine.automation`): a page out of sight at
	 * a device's size, and the page an agent's script runs in (`offscreen`, `scriptHost` and `answer` in
	 * `Agent.swift`). A host whose pages can be driven without them drives tabs alone.
	 */
	readonly automates?: boolean
}

/**
 * The host's side that draws the browser itself: its windows and the UI's views, the UI's scheme, the
 * clipboard and the Dock, and the events of each (a window's `Size`, `Key`, `Close`; `Resigned`; a UI
 * view's `Ready`). On Rune it is Rune's (`rune/Rune.ts`), whichever engine draws the pages.
 */
export interface ChromeTransportDefinition {
	/** Can this renderer inspect its own UI documents? Independent of page developer tools. */
	readonly uiDevTools?: boolean
	readonly send: (command: ChromeCommand) => void
	readonly listen: (listener: (event: Event) => void) => () => void
	/** The app goes: the host is told, and its windows close with it. */
	readonly quit: () => void
}

/** A host that carries both on one line, as the memory host and a host under test do. */
export interface Transport
	extends Omit<PageTransportDefinition, "send">, Pick<ChromeTransportDefinition, "uiDevTools"> {
	readonly send: (command: Command) => void
}

export class PageTransport extends Context.Service<PageTransport, PageTransportDefinition>()(
	"bark/engine/portable/PageTransport",
) {}

export class ChromeTransport extends Context.Service<ChromeTransport, ChromeTransportDefinition>()(
	"bark/engine/portable/ChromeTransport",
) {}

/** What drives one page for agent control. */
export interface PageDriver {
	readonly devTools: DevTools
	/** The page's events that are the driver's: its dialogs. */
	readonly receive: (event: Event) => void
	/** The page closed. */
	readonly close: () => void
}

/** Each subscriber gets all future events. Late readers also see the terminal event. */
export const events = <A>() => {
	const queues = new Set<Queue.Queue<A, Cause.Done>>()
	let last: A | undefined
	const stream = Stream.callback<A>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				if (last !== undefined) {
					Queue.offerUnsafe(queue, last)
					Queue.endUnsafe(queue)
				} else queues.add(queue)
			}),
			() =>
				Effect.sync(() => {
					queues.delete(queue)
				}),
		),
	)
	const emit = (event: A) => {
		if (last === undefined) for (const queue of queues) Queue.offerUnsafe(queue, event)
	}
	return {
		stream,
		emit,
		end: (event: A) => {
			emit(event)
			last = event
			for (const queue of queues) Queue.endUnsafe(queue)
			queues.clear()
		},
	}
}
