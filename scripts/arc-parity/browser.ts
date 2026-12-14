/** A fresh headless Chromium process. Reuse the bench's CDP connection and avoid Bun's extra stdio pipes. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir, homedir } from "node:os"
import { join } from "node:path"
import { connect, evaluate, type CdpParams } from "../../apps/bench/src/cdp.ts"

const bench = join(import.meta.dir, "../../apps/bench")
const { Effect, Schema } = await import(Bun.resolveSync("effect", bench))
const Socket = await import(Bun.resolveSync("effect/socket/Socket", bench))
// Prefer the standalone headless shell: GUI Chrome may close itself on a Mac with no display link.
function executable() {
	if (process.env.CHROME) return process.env.CHROME
	const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), "Library/Caches/ms-playwright")
	if (existsSync(cache)) {
		const shell = new Bun.Glob("chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell")
		const latest = [...shell.scanSync({ cwd: cache, absolute: true })]
			.sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
			.at(-1)
		if (latest) return latest
	}
	return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
}

const Metrics = Schema.Record(Schema.String, Schema.Union([Schema.Finite, Schema.String, Schema.Boolean]))
export type Measurements = Record<string, string | number | boolean>

export interface Page {
	send: (method: string, params?: CdpParams) => Promise<void>
	read: (expression: string) => Promise<Measurements>
	screenshot: (clip: CdpParams) => Promise<Buffer>
}

async function devtools(profile: string, process: Bun.Subprocess) {
	const file = join(profile, "DevToolsActivePort")
	for (let attempt = 0; attempt < 200; attempt++) {
		if (process.exitCode !== null || process.signalCode !== null) break
		if (existsSync(file)) {
			const [port, path] = readFileSync(file, "utf8").split("\n")
			if (port && path) return `ws://127.0.0.1:${port}${path.trim()}`
		}
		await Bun.sleep(50)
	}
	throw new Error("No Chrome DevTools endpoint")
}

export async function inBrowser(run: (page: Page) => Promise<void>) {
	const profile = mkdtempSync(join(tmpdir(), "bark-parity-"))
	try {
		const browser = Bun.spawn(
			[
				executable(),
				"--headless=new",
				"--disable-gpu",
				"--disable-background-networking",
				"--no-first-run",
				"--no-default-browser-check",
				"--remote-debugging-port=0",
				`--user-data-dir=${profile}`,
				"about:blank",
			],
			{ stdout: "ignore", stderr: "pipe" },
		)
		try {
			const url = await devtools(profile, browser)
			await Effect.runPromise(
				Effect.gen(function* () {
					const client = yield* connect(url)
					const { targetId } = yield* client.call<{ targetId: string }>(
						"Target.createTarget",
						{ url: "about:blank" },
						Schema.Struct({ targetId: Schema.String }),
					)
					const { sessionId } = yield* client.call<{ sessionId: string }>(
						"Target.attachToTarget",
						{ targetId, flatten: true },
						Schema.Struct({ sessionId: Schema.String }),
					)
					yield* Effect.tryPromise({
						try: () =>
							run({
								send: (method, params = {}) =>
									Effect.runPromise(client.send(method, params, sessionId)),
								read: (expr) => Effect.runPromise(evaluate(client, expr, Metrics, sessionId)),
								screenshot: async (clip) => {
									const { data } = await Effect.runPromise(
										client.call(
											"Page.captureScreenshot",
											{ format: "png", clip: { ...clip, scale: 1 } },
											Schema.Struct({ data: Schema.String }),
											sessionId,
										),
									)
									return Buffer.from(data, "base64")
								},
							}),
						// BOUNDARY: preserve browser and assertion errors from the Promise.
						catch: (error: unknown) => error,
					})
				}).pipe(Effect.scoped, Effect.provide(Socket.layerWebSocketConstructorGlobal)),
			)
		} catch (error) {
			if (browser.exitCode !== null || browser.signalCode !== null)
				console.error(
					"Chrome quit",
					browser.exitCode ?? browser.signalCode,
					(await new Response(browser.stderr).text()).slice(-800),
				)
			throw error
		} finally {
			browser.kill()
			const force = setTimeout(() => browser.kill("SIGKILL"), 1500)
			await browser.exited
			clearTimeout(force)
		}
	} finally {
		rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
	}
}
