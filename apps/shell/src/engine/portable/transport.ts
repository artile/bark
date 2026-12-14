import { Data, Schema, Stream, Effect, Queue, type Cause } from "effect"
import type { Rect } from "@bark/protocol"
import type { CookieDetails } from "@bark/engine"

/** A view handle is allocated synchronously. Its native peer acknowledges creation later. */
export type Command =
	| { op: "create"; id: number; profile: string | null; store: string | null }
	| { op: "window"; id: number; width: number; height: number; minWidth: number; minHeight: number }
	| { op: "stack"; id: number; pages: number[] }
	| { op: "bounds" | "frame"; id: number; rect: Rect }
	| { op: "visible" | "buttons" | "fullscreen" | "mute"; id: number; value: boolean }
	| { op: "radius" | "zoom"; id: number; value: number }
	| { op: "background" | "clipboard"; id: number; value: string }
	| { op: "navigate" | "ui"; id: number; url: string; offset?: number }
	| { op: "message"; id: number; channel: string; payload: unknown }
	| {
			op:
				| "dispose"
				| "focus"
				| "reload"
				| "show"
				| "showInactive"
				| "close"
				| "minimize"
				| "maximize"
				| "print"
				| "focusWindow"
			id: number
	  }
	| { op: "retire"; id: number; profile: string }
	| { op: "resource"; id: number; mime: string; data: string }
	| { op: "find"; id: number; text: string; backwards: boolean; request: number }

type Request =
	| { op: "script"; id: number; code: string; world?: number }
	| { op: "clear"; id: number; profile: string; store: string | null; origin?: string; cache: boolean }
	| { op: "cookies"; id: number; profile: string; store: string | null }
	| {
			op: "setCookies"
			id: number
			profile: string
			store: string | null
			cookies: ReadonlyArray<CookieDetails>
	  }
	| { op: "capture"; id: number; maxWidth?: number }

const id = Schema.Int
export const Event = Schema.TaggedUnion({
	Ready: { id },
	Failed: { id, message: Schema.String },
	Start: { id },
	Commit: { id, url: Schema.String },
	InPage: {
		id,
		url: Schema.String,
		// Old hosts report only a URL. An offset is relative to the portable cursor, even after restore.
		change: Schema.optionalKey(
			Schema.Union([Schema.Literals(["push", "replace"]), Schema.Struct({ offset: Schema.Int })]),
		),
	},
	Title: { id, title: Schema.String },
	Finish: { id },
	Crash: { id },
	Focus: { id },
	Open: { id, url: Schema.String },
	Close: { id },
	Size: { id, width: Schema.Finite, height: Schema.Finite },
	Key: { id, active: Schema.Boolean },
	FullScreen: { id, value: Schema.Boolean },
	Message: { id, channel: Schema.String, payload: Schema.Unknown },
	Result: { id, value: Schema.Unknown, error: Schema.optionalKey(Schema.String) },
	Resource: { id, url: Schema.String },
	Found: { id, request: Schema.Int, found: Schema.Boolean },
	Shortcut: { id, key: Schema.String },
	KeyDown: { id, key: Schema.String },
})
export type Event = typeof Event.Type

export class RequestFailed extends Data.TaggedError("RequestFailed")<{ readonly cause: unknown }> {}

export interface Transport {
	readonly name: string
	readonly isolatedWorlds: boolean
	readonly send: (command: Command) => void
	// BOUNDARY: a script's return value is decoded by the caller.
	readonly request: (request: Request) => Effect.Effect<unknown, RequestFailed>
	readonly listen: (listener: (event: Event) => void) => () => void
	readonly quit: () => void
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
