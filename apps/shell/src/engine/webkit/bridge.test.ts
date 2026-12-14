import { describe, expect, it } from "vitest"
import { Deferred, Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { constVoid } from "effect/Function"
import { makeView } from "../portable/view.ts"
import { webKitTransport } from "./bridge.ts"

const script = { op: "script", id: 1, code: "1" } as const
const result = (id: number, value: number) => JSON.stringify({ _tag: "Result", id, value })

describe("WebKit replies", () => {
	it("accepts a synchronous reply and propagates a failed write", async () => {
		const { transport, receive } = webKitTransport(() => receive(result(1, 42)), constVoid)
		expect(await Effect.runPromise(transport.request(script))).toBe(42)
		const error = new Error("Pipe closed")
		const broken = webKitTransport(() => {
			throw error
		}, constVoid)
		expect((await Effect.runPromise(Effect.flip(broken.transport.request(script)))).cause).toBe(error)
	})

	it("times out on the Effect clock and ignores a late reply on the next request", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const { transport, receive } = webKitTransport(constVoid, constVoid)
				const request = transport.request(script)
				const first = yield* Effect.forkChild(Effect.flip(request))
				yield* TestClock.adjust("15 seconds")
				expect((yield* Fiber.join(first)).cause).toBe("WebKit request timed out")
				const second = yield* Effect.forkChild(request)
				yield* TestClock.adjust(0)
				receive(result(1, 1))
				receive(result(2, 2))
				expect(yield* Fiber.join(second)).toBe(2)
			}).pipe(Effect.provide(TestClock.layer())),
		))

	it("ends pending scripts when the page closes and rejects further requests after shutdown", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const sent = yield* Deferred.make<void>()
				const { transport, receive } = webKitTransport(
					() => Deferred.doneUnsafe(sent, Effect.void),
					constVoid,
				)
				const { view, receive: pageEvent } = makeView(transport, 1, "test", constVoid, constVoid)
				pageEvent({ _tag: "Ready", id: 1 })
				const run = yield* Effect.forkChild(Effect.flip(view.page.run("1")))
				yield* Deferred.await(sent)
				view.page.close()
				expect(yield* Fiber.join(run)).toMatchObject({
					_tag: "ScriptFailed",
					cause: { _tag: "ViewFailed" },
				})
				receive(result(1, 42))
				transport.quit()
				expect((yield* Effect.flip(transport.request(script))).cause).toBe("WebKit stopped")
			}).pipe(Effect.timeout("2 seconds")),
		))
})

describe("WebKit history", () => {
	const url = "https://example.test/"
	const open = () => {
		const { transport, receive } = webKitTransport(constVoid, constVoid)
		const { view, receive: pageEvent } = makeView(transport, 1, "test", constVoid, constVoid)
		transport.listen(pageEvent)
		const send = (_tag: string, fields = {}) => receive(JSON.stringify({ _tag, id: 1, ...fields }))
		send("Ready")
		send("Start")
		send("Commit", { url })
		send("Title", { title: "First" })
		return { page: view.page, send }
	}

	it("records pushes before load finishes, including a second entry at the same URL", () => {
		const { page, send } = open()
		const next = url + "next"
		send("InPage", { url: next, change: "push" })
		expect(page.isLoading()).toBe(true)
		send("Finish")
		send("InPage", { url: next, change: "push" })
		send("Title", { title: "Third" })
		expect(page.history()).toEqual({
			entries: [
				{ url, title: "First" },
				{ url: next, title: "First" },
				{ url: next, title: "Third" },
			],
			index: 2,
		})
		page.goBack()
		send("InPage", { url: next, change: { offset: -1 } })
		expect(page.isLoading()).toBe(false)
		expect(page.history().index).toBe(1)
		expect(page.canGoForward()).toBe(true)
	})

	it("keeps Forward on replace, follows page traversal, and drops Forward on a new branch", () => {
		const { page, send } = open()
		send("Finish")
		const first = url + "#1"
		const second = url + "#2"
		const edited = url + "?edited"
		send("InPage", { url: first, change: "push" })
		send("InPage", { url: second, change: "push" })
		send("InPage", { url, change: { offset: -2 } })
		send("InPage", { url: edited, change: "replace" })
		expect(page.history()).toMatchObject({
			entries: [{ url: edited }, { url: first }, { url: second }],
			index: 0,
		})
		send("InPage", { url: first, change: { offset: 1 } })
		expect(page.history().index).toBe(1)
		send("InPage", { url: edited, change: { offset: -1 } })
		const branch = url + "branch"
		send("InPage", { url: branch, change: "push" })
		expect(page.history()).toMatchObject({
			entries: [{ url: edited }, { url: branch }],
			index: 1,
		})
		expect(page.canGoForward()).toBe(false)
	})
})
