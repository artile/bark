#!/usr/bin/env bun
/**
 * Arc-vs-Bark Pixel-Perfect Visual & Computed-CSS Test Harness.
 *
 * Builds `apps/ui`, serves `apps/ui/dist`, drives headless Chrome over CDP, injects realistic
 * Arc-migrated BrowserState snapshots into Bark's real UI (sidebar, palette, site-search,
 * site-controls, toast), captures retina PNGs to `scripts/arc-parity/out/`, and checks computed
 * CSS metrics against `scripts/arc-parity/arc-spec.json`.
 *
 * Usage:
 *   bun scripts/arc-parity/harness.ts [--no-build]
 */
import { BrowserUpdate } from "../../packages/protocol/src/index.ts"
import { testBrowser } from "../../apps/ui/src/test-shell.ts"
import { rmSync, mkdtempSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { spawn } from "node:child_process"
import { join } from "node:path"
import { tmpdir } from "node:os"

const ROOT = join(import.meta.dir, "../..")
const UI_DIR = join(ROOT, "apps/ui")
const Schema = await import(Bun.resolveSync("effect/Schema", UI_DIR))
const DIST_DIR = join(UI_DIR, "dist")
const OUT_DIR = join(import.meta.dir, "out")
const SPEC = JSON.parse(readFileSync(join(import.meta.dir, "arc-spec.json"), "utf8"))
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

mkdirSync(OUT_DIR, { recursive: true })

if (!process.argv.includes("--no-build")) {
	const build = Bun.spawnSync(["bun", "run", "build"], { cwd: UI_DIR, stdout: "pipe", stderr: "pipe" })
	if (build.exitCode !== 0) {
		console.error("apps/ui build failed:\n", build.stderr.toString())
		process.exit(1)
	}
}

const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(req) {
		const url = new URL(req.url)
		const rel = url.pathname === "/" ? "/index.html" : url.pathname
		const file = join(DIST_DIR, rel)
		if (!existsSync(file)) return new Response("Not Found", { status: 404 })
		return new Response(Bun.file(file))
	},
})

const BASE_URL = `http://127.0.0.1:${server.port}`

// Realistic Arc-migrated BrowserState snapshot (uses Стратег dark indigo theme #191724 + 8 Favorites + Pinned + Today)
const makeSnapshot = (overlay: unknown = null, toast: unknown = null) =>
	Schema.decodeUnknownSync(BrowserUpdate)({
		_tag: "Snapshot",
		revision: 1,
		state: {
			...testBrowser,
			appearance: "Dark",
			site: {
				origin: "https://x.com",
				boostHost: "x.com",
				boost: null,
				zoom: 100,
				muted: false,
				permissions: {
					Camera: "Ask",
					Microphone: "Ask",
					Location: "Ask",
					Notifications: "Ask",
					Apps: "Ask",
				},
			},
			activeProfileId: "0ee09fa2",
			profiles: [
				{
					id: "default",
					name: "Personal",
					themeId: "arc-CFEAD09A-BBF5-4FE4-8492-482E84D85B04",
					icon: { _tag: "Glyph", name: "plane" },
					tabs: [],
					activeTabId: "1",
					private: false,
				},
				{
					id: "0ee09fa2",
					name: "Стратег",
					themeId: "arc-2A2EBA15-DC79-47F2-8500-5C32F2A9505D",
					icon: { _tag: "Glyph", name: "home" },
					tabs: [],
					activeTabId: "3",
					private: false,
				},
				{
					id: "fd82dcd1",
					name: "Каталізатор",
					themeId: "arc-8A555854-D57E-4186-8BCD-228955F15606",
					icon: { _tag: "Emoji", emoji: "🟠" },
					tabs: [],
					activeTabId: null,
					private: false,
				},
			],
			tabs: [
				["1", "https://messages.google.com/", "Messages", "Favorite"],
				["2", "https://gemini.google.com/", "Gemini", "Favorite"],
				["3", "https://x.com/home", "X", "Favorite"],
				["4", "https://mail.google.com/", "Gmail", "Favorite"],
				["5", "https://notion.so/", "Notion", "Favorite"],
				["6", "https://linear.app/", "Linear", "Favorite"],
				["7", "https://calendar.google.com/", "Calendar", "Favorite"],
				["8", "https://github.com/", "GitHub", "Favorite"],
				["10", "https://cosmos.warmdevs.com/", "CosmOS", "Pinned"],
				["11", "https://youtube.com/", "YouTube", "Today"],
				["12", "https://myremotely.ai/", "MR | Overview", "Today"],
			].map(([id, url, title, zone]) => ({
				id,
				url,
				title,
				zone,
				folder: id === "10" ? "f1" : null,
				favicon: null,
				tint: null,
				color: null,
				loading: false,
				canGoBack: id === "3",
				canGoForward: false,
				audible: false,
				muted: false,
				problem: null,
				waking: false,
				asleep: id === "10",
				snapshot: null,
				certificateError: false,
				name: null,
			})),
			activeTabId: "3",
			folders: [
				{ id: "f1", profile: "0ee09fa2", name: "Work Docs", collapsed: true, parent: null, at: 0 },
			],
			liveFolders: [],
			groups: [],
			splits: [],
			sidebarVisible: true,
			sidebarWidth: 260,
			addressBar: "Sidebar",
			themeId: "arc-2A2EBA15-DC79-47F2-8500-5C32F2A9505D",

			themes: [
				{
					id: "arc-2A2EBA15-DC79-47F2-8500-5C32F2A9505D",
					name: "Стратег",
					origin: "Arc",
					look: {
						_tag: "Adaptive",
						light: { colors: ["#f0eff4"], intensity: 0.5, grain: 0, scheme: "Light" },
						dark: { colors: ["#191724"], intensity: 0.85, grain: 0, scheme: "Dark" },
					},
				},
			],
			overlay,
			toast,
			siteSearches: [
				{ keyword: "c", name: "Google AI", template: "https://www.google.com/search?q=%s&udm=50" },
				{ keyword: "с", name: "Гугл АІ", template: "https://www.google.com/search?q=%s&udm=50" },
				{ keyword: "l", name: "Linear", template: "https://linear.app/warmdevs/search?q=%s" },
			],
		},
	})

class TransportError extends Error {}
async function capture() {
	const userDataDir = mkdtempSync(join(tmpdir(), "bark-parity-"))
	const chrome = spawn(
		CHROME,
		[
			"--headless=new",
			"--disable-gpu",
			"--disable-background-networking",
			"--no-first-run",
			"--no-default-browser-check",
			"--remote-debugging-pipe",
			`--user-data-dir=${userDataDir}`,
			"--window-size=1200,800",
			"about:blank",
		],
		{ stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
	)
	chrome.on("error", (error) => console.error("Chrome failed", error))
	const exited = new Promise<void>((resolve) => chrome.once("close", () => resolve()))
	try {
		const input = chrome.stdio[3]
		const output = chrome.stdio[4]
		if (!input || !output) throw new Error("Missing Chrome CDP pipes")
		let sessionId: string | undefined
		let msgId = 0
		const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
		let closed = false
		const disconnected = () => {
			closed = true
			for (const call of pending.values()) call.reject(new TransportError("Chrome disconnected"))
			pending.clear()
		}
		input.on("error", disconnected)
		output.on("close", disconnected)
		let buffer = ""
		output.setEncoding("utf8")
		output.on("data", (chunk: string) => {
			const messages = (buffer + chunk).split("\0")
			buffer = messages.pop() ?? ""
			for (const message of messages) {
				const data = JSON.parse(message)
				const p = pending.get(data.id)
				if (!p) continue
				pending.delete(data.id)
				if (data.error) p.reject(new Error(data.error.message))
				else p.resolve(data.result)
			}
		})
		const cdp = (method: string, params: Record<string, unknown> = {}) =>
			new Promise<any>((resolve, reject) => {
				if (closed) throw new TransportError("Chrome disconnected")
				const id = ++msgId

				const timer = setTimeout(() => {
					pending.delete(id)
					reject(new TransportError(method + " timed out"))
				}, 2500)
				pending.set(id, {
					resolve(value) {
						clearTimeout(timer)
						resolve(value)
					},
					reject(error) {
						clearTimeout(timer)
						reject(error)
					},
				})
				input.write(JSON.stringify({ id, method, params, sessionId }) + "\0")
			})

		const { targetId } = await cdp("Target.createTarget", { url: "about:blank" })
		sessionId = (await cdp("Target.attachToTarget", { targetId, flatten: true })).sessionId
		await cdp("Page.enable")
		await cdp("Emulation.setDeviceMetricsOverride", {
			width: 1100,
			height: 760,
			deviceScaleFactor: 2,
			mobile: false,
		})

		async function ready(selector: string) {
			for (let n = 0; n < 80; n++) {
				if (
					await evalJs(
						`document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().width > 0`,
					)
				) {
					await evalJs(
						"document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).forEach(a=>a.finish())",
					)
					return
				}
				await Bun.sleep(20)
			}
			throw new Error(
				"Missing " + selector + ": " + (await evalJs("document.body.innerText.slice(0,200)")),
			)
		}
		async function openWithState(url: string, snapshot: unknown, selector: string) {
			const script = `
		window.__barkListeners = [];
		window.__barkSnapshot = ${JSON.stringify(snapshot)};
		window.bark = {
			ready() { for (const fn of window.__barkListeners) fn(window.__barkSnapshot); },
			send() {},
			onState(fn) { window.__barkListeners.push(fn);  return () => {}; },
			onHistory(fn) { setTimeout(() => fn([]), 20); return () => {}; },
		};
	`
			const { identifier } = await cdp("Page.addScriptToEvaluateOnNewDocument", { source: script })
			await cdp("Page.navigate", { url })
			await ready(selector)
			await cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier })
		}

		async function bounds(selector: string) {
			return evalJs(`(()=>{
const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
const x=Math.max(0,Math.floor(r.x)-24), y=Math.max(0,Math.floor(r.y)-24)
return {x,y,width:Math.min(innerWidth,Math.ceil(r.right)+24)-x,height:Math.min(innerHeight,Math.ceil(r.bottom)+24)-y}
})()`)
		}
		async function shot(name: string, clip: { x: number; y: number; width: number; height: number }) {
			const res = await cdp("Page.captureScreenshot", {
				format: "png",
				optimizeForSpeed: true,
				clip: { ...clip, scale: 1 },
			})
			const outPath = join(OUT_DIR, `${name}.png`)
			writeFileSync(outPath, Buffer.from(res.data, "base64"))
			return outPath
		}

		async function evalJs(expression: string) {
			const res = await cdp("Runtime.evaluate", { expression, returnByValue: true })
			if (res.exceptionDetails)
				throw new Error(res.exceptionDetails.exception?.description ?? expression)
			return res.result?.value
		}

		const checks: Array<{ name: string; pass: boolean; actual: unknown; expected: unknown }> = []
		const checkRange = (name: string, actual: number | null, [min, max]: [number, number]) => {
			checks.push({
				name,
				pass: actual !== null && actual >= min && actual <= max,
				actual,
				expected: `${min}..${max}px`,
			})
		}

		// 1. Sidebar view
		console.log("1. Opening sidebar...")
		await openWithState(`${BASE_URL}/`, makeSnapshot(), ".favorite-select")

		await shot("01-sidebar-dark", { x: 0, y: 0, width: 280, height: 760 })

		const sidebarMetrics = await evalJs(`(() => {
		const num = (el, prop) => el ? parseFloat(getComputedStyle(el)[prop]) : null;
		const favs = document.querySelector(".favorites");
		const favTiles = [...document.querySelectorAll(".favorite-select")];
		const favCols = favTiles.length >= 4 ? favTiles.filter(el => Math.abs(el.getBoundingClientRect().top - favTiles[0].getBoundingClientRect().top) < 2).length : 0;
		const favActiveBefore = document.querySelector(".favorite.active .favorite-select");
		const beforeContent = favActiveBefore ? getComputedStyle(favActiveBefore, "::before").content : "none";
		const profHeader = document.querySelector(".profile-header");
		const newTab = document.querySelector(".new-tab");
		const tabRow = document.querySelector(".tab-select");
		const tabIcon = document.querySelector(".tab .favicon");
		const favIcon = document.querySelector(".favorite .favicon");
		const addr = document.querySelector(".address");
		return {
			favCols,
			favHeight: favTiles[0]?.getBoundingClientRect().height ?? null,
			favRadius: num(favTiles[0], "borderTopLeftRadius"),
			favIconSize: favIcon?.getBoundingClientRect().width ?? null,
			favGap: num(favs, "columnGap"),
			favActiveHasSheenBefore: beforeContent !== "none" && beforeContent !== "",
			profHeaderHeight: profHeader?.getBoundingClientRect().height ?? null,
			profHeaderFontSize: num(profHeader, "fontSize"),
			newTabHeight: newTab?.getBoundingClientRect().height ?? null,
			tabRowHeight: tabRow?.getBoundingClientRect().height ?? null,
			tabIconSize: tabIcon?.getBoundingClientRect().width ?? null,
			addrHeight: addr?.getBoundingClientRect().height ?? null,
			addrRadius: num(addr, "borderTopLeftRadius"),
		};
	})()`)

		checks.push({
			name: "sidebar.favoritesColumnsAt260px",
			pass: sidebarMetrics.favCols === SPEC.sidebar.favoritesColumnsAt260px,
			actual: sidebarMetrics.favCols,
			expected: SPEC.sidebar.favoritesColumnsAt260px,
		})
		checkRange(
			"sidebar.favoriteTileHeightPx",
			sidebarMetrics.favHeight,
			SPEC.sidebar.favoriteTileHeightPx,
		)
		checkRange(
			"sidebar.favoriteTileRadiusPx",
			sidebarMetrics.favRadius,
			SPEC.sidebar.favoriteTileRadiusPx,
		)
		checkRange("sidebar.favoriteIconSizePx", sidebarMetrics.favIconSize, SPEC.sidebar.favoriteIconSizePx)
		checkRange("sidebar.favoriteGapPx", sidebarMetrics.favGap, SPEC.sidebar.favoriteGapPx)
		checks.push({
			name: "sidebar.favoriteActiveHasSheenBefore",
			pass: sidebarMetrics.favActiveHasSheenBefore === SPEC.sidebar.favoriteActiveHasSheenBefore,
			actual: sidebarMetrics.favActiveHasSheenBefore,
			expected: SPEC.sidebar.favoriteActiveHasSheenBefore,
		})
		checkRange(
			"sidebar.profileHeaderHeightPx",
			sidebarMetrics.profHeaderHeight,
			SPEC.sidebar.profileHeaderHeightPx,
		)
		checkRange(
			"sidebar.profileHeaderFontSizePx",
			sidebarMetrics.profHeaderFontSize,
			SPEC.sidebar.profileHeaderFontSizePx,
		)
		checkRange("sidebar.newTabHeightPx", sidebarMetrics.newTabHeight, SPEC.sidebar.newTabHeightPx)
		checkRange("sidebar.tabRowHeightPx", sidebarMetrics.tabRowHeight, SPEC.sidebar.tabRowHeightPx)
		checkRange("sidebar.tabIconSizePx", sidebarMetrics.tabIconSize, SPEC.sidebar.tabIconSizePx)
		checkRange("sidebar.addressBarHeightPx", sidebarMetrics.addrHeight, SPEC.sidebar.addressBarHeightPx)
		checkRange("sidebar.addressBarRadiusPx", sidebarMetrics.addrRadius, SPEC.sidebar.addressBarRadiusPx)

		const point = await evalJs(
			'(()=>{const r=document.querySelector(".profile-pinned-toggle").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()',
		)
		for (const type of ["mousePressed", "mouseReleased"])
			await cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 })
		const outline = await evalJs(
			'getComputedStyle(document.querySelector(".profile-pinned-toggle")).outlineStyle',
		)
		checks.push({
			name: "sidebar.pinnedToggleFocusOutlineOnMouseClick",
			pass: outline === SPEC.sidebar.pinnedToggleFocusOutlineOnMouseClick,
			actual: outline,
			expected: SPEC.sidebar.pinnedToggleFocusOutlineOnMouseClick,
		})
		// 2. Command Palette + Site Search Pill
		console.log("Capturing 02-palette-default...")
		await openWithState(
			`${BASE_URL}/?view=overlay`,
			makeSnapshot({ _tag: "Palette", mode: "NewTab" }),
			".palette-field input",
		)
		await shot("02-palette-default", await bounds(".palette"))
		const rowHeight = await evalJs(
			'document.querySelector(".palette-row").getBoundingClientRect().height',
		)
		checkRange("palette.rowHeightPx", rowHeight, SPEC.palette.rowHeightPx)
		// Activate Site Search pill via typing "c "
		await evalJs(`(() => {
		const input = document.querySelector(".palette-field input");
		if (input) {
			input.focus();
			input.value = "c ";
			input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: " " }));
		}
	})()`)
		await ready(".palette-site-pill")
		await cdp("Input.insertText", { text: "47.8904575,34.9812373" })
		await ready(".palette.site-search .palette-row.highlighted")
		console.log("Capturing 03-palette-site-search...")
		await shot("03-palette-site-search", await bounds(".palette"))

		const paletteMetrics = await evalJs(`(() => {
		const num = (el, prop) => el ? parseFloat(getComputedStyle(el)[prop]) : null;
		const panel = document.querySelector(".palette");
		const field = document.querySelector(".palette-field");
		const pill = document.querySelector(".palette-site-pill");
		return {
			panelRadius: num(panel, "borderTopLeftRadius"),
			fieldHeight: field?.getBoundingClientRect().height ?? null,
			pillHeight: pill?.getBoundingClientRect().height ?? null,
			pillRadius:num(pill,"borderTopLeftRadius"),pillText: pill?.textContent ?? null,
		};
	})()`)
		checkRange("palette.panelRadiusPx", paletteMetrics.panelRadius, SPEC.palette.panelRadiusPx)
		checkRange("palette.fieldHeightPx", paletteMetrics.fieldHeight, SPEC.palette.fieldHeightPx)
		checkRange("palette.sitePillHeightPx", paletteMetrics.pillHeight, SPEC.palette.sitePillHeightPx)

		checkRange("palette.sitePillRadiusPx", paletteMetrics.pillRadius, SPEC.palette.sitePillRadiusPx)
		checks.push({
			name: "palette.sitePillText",
			pass: paletteMetrics.pillText === "Google AI",
			actual: paletteMetrics.pillText,
			expected: "Google AI",
		})
		// 3. Toast notification
		await openWithState(
			`${BASE_URL}/?view=overlay`,
			makeSnapshot(null, { id: 1, kind: "CopiedUrl" }),
			".toast-pill",
		)
		const toastMetrics = await evalJs(
			`(()=>{const el=document.querySelector(".toast-pill"),style=getComputedStyle(el);return {radiusPx:parseFloat(style.borderRadius),fontSizePx:parseFloat(style.fontSize),fontWeight:style.fontWeight,padding:style.padding,border:style.borderTopWidth,text:el.innerText}})()`,
		)
		for (const [key, expected] of Object.entries(SPEC.toast)) {
			const actual = toastMetrics[key]
			checks.push({ name: "toast." + key, actual, expected, pass: actual === expected })
		}
		await shot("04-toast", { x: 0, y: 0, width: 312, height: 72 })

		await openWithState(
			`${BASE_URL}/?view=overlay`,
			makeSnapshot({ _tag: "SiteControls", anchor: { x: 220, y: 32, width: 24, height: 24 } }),
			".site-popover",
		)
		await shot("05-site-controls", await bounds(".site-popover"))
		const siteMetrics = await evalJs(
			'({radius:parseFloat(getComputedStyle(document.querySelector(".site-popover")).borderRadius),rows:document.querySelectorAll(".site-row").length})',
		)
		checkRange("siteControls.radiusPx", siteMetrics.radius, SPEC.siteControls.radiusPx)
		checks.push({
			name: "siteControls.rows",
			pass: siteMetrics.rows > 0,
			actual: siteMetrics.rows,
			expected: ">0",
		})
		const passed = checks.filter((c) => c.pass).length
		const report = {
			score: `${passed}/${checks.length}`,
			passed,
			total: checks.length,
			sidebarMetrics,
			toastMetrics,
			siteMetrics,
			rowHeight,
			paletteMetrics,
			checks,
			shots: [
				join(OUT_DIR, "01-sidebar-dark.png"),
				join(OUT_DIR, "02-palette-default.png"),
				join(OUT_DIR, "03-palette-site-search.png"),
				join(OUT_DIR, "04-toast.png"),
				join(OUT_DIR, "05-site-controls.png"),
			],
		}
		writeFileSync(join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2))
		console.log(`Arc Parity Harness: ${passed}/${checks.length} checks passed`)
		for (const c of checks) {
			console.log(
				`  ${c.pass ? "PASS" : "FAIL"} ${c.name}: actual=${JSON.stringify(c.actual)} expected=${JSON.stringify(c.expected)}`,
			)
		}
	} finally {
		chrome.kill()
		const kill = setTimeout(() => chrome.kill("SIGKILL"), 600)
		await exited
		clearTimeout(kill)
		rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3 })
	}
}
try {
	try {
		await capture()
	} catch (error) {
		if (!(error instanceof TransportError)) throw error
		console.warn(error.message, "— retrying with a fresh Chrome profile")
		await capture()
	}
} finally {
	server.stop(true)
}
