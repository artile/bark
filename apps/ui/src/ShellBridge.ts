import {
	type BrowserState,
	type BrowserSnapshot,
	BrowserUpdate,
	applyBrowserUpdate,
	History,
	VisitPage,
	ShellCommand,
	type SyncRequest,
} from "@bark/protocol"
import { Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect"

/**
 * What the shell's preload exposes as `window.bark` (`apps/shell/src/preload.ts`).
 *
 * BOUNDARY: its payloads arrive unparsed and are decoded with `@bark/protocol` in `browserStates` and `fromChannel`.
 */
export interface BarkPreload {
	readonly sync?: (request: SyncRequest) => void
	readonly observeAction?: (
		profile: string,
		ephemeral: boolean,
		id: string,
		update: (action: { icon: string; title: string; badge: string; color: string }) => void,
	) => () => void
	readonly ready: () => void
	readonly send: (command: typeof ShellCommand.Encoded) => void
	readonly onState: (listener: (state: unknown) => void) => () => void
	readonly onVisitPage?: (listener: (value: unknown) => void) => () => void
	readonly onHistory: (listener: (history: unknown) => void) => () => void
}

declare global {
	interface Window {
		readonly bark?: BarkPreload
	}
}

const decodeUpdate = Schema.decodeUnknownOption(BrowserUpdate)
const decodeHistory = Schema.decodeUnknownOption(History)
const encodeCommand = Schema.encodeSync(ShellCommand)

const fromChannel = <A>(
	subscribe: (listener: (payload: unknown) => void) => () => void,
	decode: (payload: unknown) => Option.Option<A>,
	onSubscribed: () => void,
) =>
	Stream.callback<A>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const unsubscribe = subscribe((payload) => {
					const decoded = decode(payload)
					if (Option.isSome(decoded)) Queue.offerUnsafe(queue, decoded.value)
				})
				onSubscribed()
				return unsubscribe
			}),
			(unsubscribe) => Effect.sync(unsubscribe),
		),
	)

/** One subscription and one decoded snapshot per document, shared by all mounted components. */
const browserStates = (preload: BarkPreload) => {
	const listeners = new Set<(state: BrowserState) => void>()
	let current: BrowserSnapshot | undefined
	let stop: (() => void) | undefined
	let recovering = false
	const connect = () => {
		stop = preload.onState((payload) => {
			const update = decodeUpdate(payload)
			const next = Option.isSome(update) ? applyBrowserUpdate(current, update.value) : undefined
			if (!next) {
				current = undefined
				if (!recovering) {
					recovering = true
					preload.ready()
				}
				return
			}
			recovering = false
			current = next
			for (const listener of listeners) listener(next.state)
		})
		preload.ready()
	}
	return Stream.callback<BrowserState>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const receive = (state: BrowserState) => void Queue.offerUnsafe(queue, state)
				listeners.add(receive)
				if (current) receive(current.state)
				if (!stop) connect()
				return receive
			}),
			(receive) =>
				Effect.sync(() => {
					listeners.delete(receive)
					if (listeners.size === 0) {
						stop?.()
						stop = undefined
						current = undefined
						recovering = false
					}
				}),
		),
	)
}

export const bridgeFrom = (preload: BarkPreload) => {
	return {
		states: browserStates(preload),
		sync: (request: SyncRequest) => preload.sync?.(request),
		// The shell sends it while the palette is open, so it needs no asking.
		visitPages: preload.onVisitPage
			? fromChannel(preload.onVisitPage, Schema.decodeUnknownOption(VisitPage), () => undefined)
			: Stream.never,
		histories: fromChannel(preload.onHistory, decodeHistory, () => undefined),
		send: (command: ShellCommand) => Effect.sync(() => preload.send(encodeCommand(command))),
		/**
		 * Sends the command now, from inside a DOM event's own task. A Command's fiber starts in a later
		 * task, and after a click Chromium draws a frame before it runs any, so `send` reaches the shell a
		 * frame late; this is for the one command that has to be there first, selecting a clicked tab.
		 */
		sendNow: (command: ShellCommand) => preload.send(encodeCommand(command)),
	}
}

/**
 * The shell, as the UI sees it: the browser's state as it changes, the profile's history for the command
 * palette, and a way to send it commands. Outside the shell (the page opened in a plain
 * browser) nothing arrives and commands go nowhere.
 */
export class ShellBridge extends Context.Service<ShellBridge>()("bark/ShellBridge", {
	make: Effect.sync(() => {
		const preload = window.bark
		if (preload === undefined) {
			return {
				states: Stream.never,
				sync: (_request: SyncRequest) => undefined,
				histories: Stream.never,
				visitPages: Stream.never,
				send: (_command: ShellCommand) => Effect.void,
				sendNow: (_command: ShellCommand) => undefined,
			}
		}
		return bridgeFrom(preload)
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}

/** Only the trusted frame owner chooses a command. The source of a widget cannot access this bridge. */
export const sendWidgetEvent = (command: Extract<ShellCommand, { _tag: "BackModCommand" | "SetModState" }>) =>
	window.bark?.send(encodeCommand(command))
