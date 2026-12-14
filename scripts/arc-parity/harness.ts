#!/usr/bin/env bun
/**
 * bun scripts/arc-parity/harness.ts [--no-build]
 * Exercise the production UI with a synthetic preload. Drive the real controls via CDP.
 * arc-spec.json describes geometry and interaction targets, not a pixel match percentage.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { inBrowser, type Page, type Measurements } from "./browser.ts"
import { snapshot, history } from "./fixtures.ts"
import spec from "./arc-spec.json"

const ui = join(import.meta.dir, "../../apps/ui")
const out = join(import.meta.dir, "out")
const report = join(out, "report.json")
const probe = readFileSync(join(import.meta.dir, "probe.js"), "utf8")

mkdirSync(out, { recursive: true })
rmSync(report, { force: true })
if (!process.argv.includes("--no-build")) {
	const build = Bun.spawnSync(["bun", "run", "build"], { cwd: ui, stdout: "pipe", stderr: "pipe" })
	if (build.exitCode !== 0) throw Error(build.stderr.toString())
}
const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(req) {
		const path = new URL(req.url).pathname
		if (path !== "/" && !path.startsWith("/assets/")) return new Response(null, { status: 404 })
		return new Response(Bun.file(join(ui, "dist", path === "/" ? "index.html" : path)))
	},
})

const checks: {
	name: string
	pass: boolean
	actual: Measurements[string]
	expected: Measurements[string]
}[] = []
const shots: string[] = []
function compare(group: string, actual: Measurements, expected: Measurements) {
	for (const [name, target] of Object.entries(expected)) {
		const value = actual[name]
		const pass = value === target
		checks.push({ name: group + "." + name, actual: value, expected: target, pass })
		if (!pass) console.error(`FAIL ${group}.${name}: got ${value}, expected ${target}`)
	}
}

async function run({ send, read, screenshot }: Page) {
	const json = JSON.stringify
	const evaluate = (body: string) => read(`(async()=>{${body}})()`)
	const call = (expr: string) => evaluate("return " + expr)
	const until = (expr: string) => call("until(()=>(" + expr + ")," + json(expr) + ")")
	const settle = () => call("settle()")
	const move = async (selector: string) => {
		const point = await call("center(" + selector + ")")
		await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
		await settle()
		return point
	}
	const press = async (key: string, windowsVirtualKeyCode: number) => {
		for (const type of ["keyDown", "keyUp"])
			await send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode })
	}
	const shot = async (name: string, crop: Measurements) => {
		const png = await screenshot(crop)
		const stats = await call(`imageStats("${png.toString("base64")}")`)
		if (
			stats.width !== Number(crop.width) * 2 ||
			stats.height !== Number(crop.height) * 2 ||
			Number(stats.contrast) < 25
		)
			throw Error("Empty or mis-sized screenshot " + name + ": " + json(stats))
		const path = join(out, name + ".png")
		writeFileSync(path, png)
		shots.push(path)
	}
	const viewport = (width: number, height: number) =>
		send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false })
	const navigate = async (view: string, selector: string) => {
		await send("Page.navigate", { url: server.url.href + view })
		for (let i = 0; i < 200; i++) {
			const { ready } = await read(
				`({ready:!!document.querySelector(${json(selector)}) && !!window.probe})`,
			)
			if (ready) return settle()
			await Bun.sleep(20)
		}
		throw Error("UI did not mount " + selector)
	}

	await send("Page.enable")
	await send("Emulation.setFocusEmulationEnabled", { enabled: true })
	await viewport(1100, 760)
	await send("Page.addScriptToEvaluateOnNewDocument", {
		source: `window.fixture=${json({ initial: snapshot(), history })};\n${probe}`,
	})
	await navigate("", ".profile-pane.active .favorite-select")
	const side = await call('clip(".sidebar",0)')
	compare("sidebar", await call("sidebarMetrics()"), spec.sidebar)
	await shot("01-sidebar-dark", side)
	// Publish both media states, but use the real button and real compositor for the transition.
	const sound = (muted: boolean) =>
		evaluate(`
		const state = structuredClone(window.fixture.initial)
		state.state.activeTabId="11"
		state.state.profiles.find(p=>p.id==="primary").activeTabId="11"
		const tab = state.state.tabs.find(t=>t.id==="11")
		tab.audible=true
		tab.muted=${muted}
		publish(state)
		return {}`)
	const speaker = 'first+" .tab-sound"'
	const audioRow = await call("clip(first,0)")
	await sound(false)
	await until('document.querySelector(first+" .tab-sound")')
	await settle()
	await shot("01-playing", audioRow)
	const checkAudio = async (muted: boolean) => {
		compare(
			muted ? "muted" : "playing",
			await call(`({
			icon:rect(first+" .speaker").left+10,
			label:rect(first+" .tab-title").left,
			pressed:el(first+" .tab-sound").classList.contains("muted"),
			waves:style(first+" .speaker-wave").opacity,
			slash:style(first+" .speaker-slash").opacity
		})`),
			{ icon: 54, label: 70, pressed: muted, waves: muted ? "0" : "1", slash: muted ? "1" : "0" },
		)
	}
	await checkAudio(false)
	const speakerPoint = await move(speaker)
	for (const type of ["mousePressed", "mouseReleased"])
		await send("Input.dispatchMouseEvent", { type, ...speakerPoint, button: "left", clickCount: 1 })
	await until('commands.some(c=>c._tag==="ToggleTabMuted"&&c.id==="11")')
	await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 540 })
	await settle()
	await sound(true)
	await until('el(first+" .tab-sound").classList.contains("muted")')
	compare(
		"mute.transition",
		await call('({moving:el(first+" .speaker").getAnimations({subtree:true}).length>0})'),
		{ moving: true },
	)
	await evaluate(
		`const tracks=el(first+" .speaker").getAnimations({subtree:true});for(const track of tracks){track.pause();track.currentTime=85}return {}`,
	)
	await shot("01-muting-mid", audioRow)
	await evaluate(
		`for(const track of el(first+" .speaker").getAnimations({subtree:true}))track.finish();return {}`,
	)
	await settle()
	await checkAudio(true)
	await shot("01-muted", audioRow)
	for (const type of ["mousePressed", "mouseReleased"])
		await send("Input.dispatchMouseEvent", { type, ...speakerPoint, button: "left", clickCount: 1 })
	await until('commands.filter(c=>c._tag==="ToggleTabMuted"&&c.id==="11").length===2')
	await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 540 })

	await send("Emulation.setEmulatedMedia", {
		features: [{ name: "prefers-reduced-motion", value: "reduce" }],
	})
	await sound(false)
	await until('!el(first+" .tab-sound").classList.contains("muted")')
	compare(
		"mute.reduced",
		await call('({moving:el(first+" .speaker").getAnimations({subtree:true}).length>0})'),
		{ moving: false },
	)
	await send("Emulation.setEmulatedMedia", {
		features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
	})
	await evaluate("publish(window.fixture.initial);return {}")
	await until('!document.querySelector(first+" .tab-sound")')
	await settle()

	const { before } = await call("({before:style(newTab).backgroundColor})")
	await move("newTab")
	compare(
		"newTab",
		await call(
			`({hover:el(newTab).matches(":hover") && style(newTab).backgroundColor!==${json(before)}})`,
		),
		{ hover: true },
	)
	await shot("01-sidebar-hover", side)
	await move("tile")
	await shot("01-favorite-hover", side)
	await evaluate(`publish(${json(snapshot({ windowFocused: false }))});return {}`)
	await until('document.querySelector(".window-inactive")')
	await settle()
	compare("inactive", await call('({actions:style(".address-actions").opacity})'), { actions: "0" })
	await shot("01-inactive", side)
	await move('".address"')
	compare("address", await call('({actions:style(".address-actions").opacity})'), { actions: "1" })
	await shot("01-address-hover", side)
	await evaluate(`publish(${json(snapshot({ longTitle: true }))});return {}`)
	await until('el(first+" .tab-title").innerText.startsWith("morluto/rea")')
	await settle()
	await move("first")
	await move('first+" .tab-close"')
	const hover = await call(`(()=>{
		const target = first+" .tab-close"
		const box = rect(target)
		const title = first+" .tab-title"
		return {width:box.width,height:box.height,radius:radius(target),curve:style(target).cornerTopLeftShape,
			hover:el(target).matches(":hover"),truncated:el(title).scrollWidth>el(title).clientWidth,
			overflow:style(title).textOverflow,bar:parseFloat(style(target+" .close-bar").height)}
	})()`)
	compare("close", hover, {
		width: 24,
		height: 24,
		radius: 7.8,
		curve: "superellipse(1.475)",
		hover: true,
		truncated: true,
		overflow: "ellipsis",
		bar: 2,
	})
	await shot("01-close-hover", side)
	await evaluate(`publish(${json(snapshot())});return {}`)
	await until('!document.querySelector(".window-inactive")')
	await settle()
	const pinned = async (open: boolean, reduced: boolean) => {
		const point = await move("toggle")
		for (const type of ["mousePressed", "mouseReleased"])
			await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 })
		await until(`el(toggle).ariaExpanded==="${open}"`)
		const label = "pinned." + (open ? "expand" : "collapse") + (reduced ? ".reduced" : "")
		compare(
			label,
			await call(
				'({duration:el(active+".pinned-zone").getAnimations().find(a=>a.transitionProperty==="grid-template-rows")?.effect.getTiming().duration??0})',
			),
			{ duration: reduced ? 0 : open ? 260 : 220 },
		)
		await settle()
		compare(label, await call("pinnedMetrics()"), { outline: "none", opened: open, inert: !open })
	}
	await move("toggle")
	await shot("01-profile-hover", side)
	const more = await move('active+".profile-options"')
	for (const type of ["mousePressed", "mouseReleased"])
		await send("Input.dispatchMouseEvent", { type, ...more, button: "left", clickCount: 1 })
	await until('commands.some(c=>c._tag==="ShowProfileMenu")')
	compare(
		"profile.options",
		await call(
			'({collapsed:el(toggle).ariaExpanded==="false",visible:style(active+".profile-options").opacity,width:rect(toggle).width,menus:commands.filter(c=>c._tag==="ShowProfileMenu").length})',
		),
		{ collapsed: true, visible: "1", width: 200, menus: 1 },
	)
	await pinned(true, false)
	await shot("01-pinned", side)
	await pinned(false, false)
	await send("Emulation.setEmulatedMedia", {
		features: [{ name: "prefers-reduced-motion", value: "reduce" }],
	})
	await pinned(true, true)
	await pinned(false, true)
	for (const sidebarWidth of [200, 440]) {
		await evaluate(`publish(${json(snapshot({ appearance: "Light", sidebarWidth }))});return {}`)
		await until(
			`rect(".sidebar").width===${sidebarWidth} && document.querySelector(tile+" img")?.naturalWidth>0`,
		)
		await settle()
		compare("sidebar." + sidebarWidth, await call("railMetrics()"), {
			width: sidebarWidth,
			imageWidth: 16,
			inside: true,
		})
		await shot("01-sidebar-light-" + sidebarWidth, await call('clip(".sidebar",0)'))
	}
	await evaluate(`publish(${json(snapshot({ loading: true }))});return {}`)
	await until('document.querySelector(".address.loading")')
	compare(
		"address",
		await call(
			'({animated:el(".address").getAnimations({subtree:true}).some(a=>a.effect.getTiming().iterations===Infinity),shine:!!document.querySelector(".address-shine") && el(".address-shine").checkVisibility()})',
		),
		{ animated: false, shine: false },
	)
	await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1000, y: 500 })
	const addressPoint = await move('".address-site"')
	for (const type of ["mousePressed", "mouseReleased"])
		await send("Input.dispatchMouseEvent", { type, ...addressPoint, button: "left", clickCount: 1 })
	await until('commands.some(c=>c._tag==="OpenPalette" && c.mode==="CurrentTab")')
	await navigate("?view=overlay", ".overlay .toast-layer")
	await send("Emulation.setEmulatedMedia", {
		features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
	})
	await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 12, g: 12, b: 20, a: 1 } })
	await evaluate(
		`publish(${json(snapshot({ overlay: { _tag: "Palette", mode: "CurrentTab" } }))});return {}`,
	)
	await until(
		'document.querySelector(".palette-layer.open .address-palette") && document.activeElement===el(input)',
	)
	await settle()
	compare(
		"addressEdit",
		await call(
			`(()=>{const box=rect(".address-palette"),field=el(input);return {x:box.x,y:box.y,width:box.width,height:box.height,selected:field.selectionStart===0&&field.selectionEnd===field.value.length,url:field.value,first:el(".palette-title").innerText,rows:document.querySelectorAll(".palette-row").length,icon:!!document.querySelector(".palette-field .favicon")}})()`,
		),
		{
			x: 8,
			y: 46,
			width: 454,
			height: 309.5,
			selected: true,
			url: "https://x.com/home",
			first: "X",
			rows: 5,
			icon: true,
		},
	)
	await shot("02-edit-address", { x: 0, y: 0, width: 500, height: 390 })
	await send("Input.insertText", { text: "example.com" })
	await until('el(input).value==="example.com" && document.activeElement===el(input)')
	await press("Enter", 13)
	await until('commands.some(c=>c._tag==="NavigateTab"&&c.id==="3"&&c.input==="example.com")')
	await call(`leave(${json(snapshot())},".palette-layer.open .address-palette")`)
	await evaluate("commands.length=0;return {}")
	const switcher = (selected: number) =>
		snapshot({ overlay: { _tag: "TabSwitcher", tabs: ["3", "1", "8", "2", "4"], selected } })
	await viewport(1100, 760)
	await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 42, g: 43, b: 48, a: 1 } })
	await evaluate(`publish(${json(switcher(1))});return {}`)
	await until('document.querySelector(".tab-switcher-layer.open .tab-switcher")')
	await settle()
	compare(
		"switcher",
		await call(
			`({cards:document.querySelectorAll(".tab-switcher-card").length,selected:el(".tab-switcher-card[aria-selected=true] .tab-switcher-title").innerText,centered:Math.abs(rect(".tab-switcher").x+rect(".tab-switcher").width/2-innerWidth/2)<1})`,
		),
		{ cards: 5, selected: "Messages", centered: true },
	)
	await shot("08-tab-switcher", await call('clip(".tab-switcher")'))
	await evaluate(`publish(${json(switcher(2))});return {}`)
	await until('el(".tab-switcher-card[aria-selected=true] .tab-switcher-title").innerText==="GitHub"')
	const choosePoint = await move('".tab-switcher-card[aria-selected=true]"')
	for (const type of ["mousePressed", "mouseReleased"])
		await send("Input.dispatchMouseEvent", { type, ...choosePoint, button: "left", clickCount: 1 })
	await until('commands.some(c=>c._tag==="CommitTabSwitcher"&&c.id==="8")')
	await call(`leave(${json(snapshot())},".tab-switcher")`)
	await evaluate("commands.length=0;return {}")
	await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1000, y: 500 })
	const layers = {
		palette: {
			selector: ".palette-layer.open .command-palette",
			fixture: { overlay: { _tag: "Palette", mode: "NewTab" } },
			file: "02-palette-default",
		},
		toast: {
			selector: ".toast:not(.zoom) .toast-pill",
			fixture: { toast: { id: 1, kind: "CopiedUrl" } },
			file: "04-toast",
		},
		zoom: {
			selector: ".toast.zoom .toast-pill",
			fixture: { toast: { id: 2, kind: "Zoomed", zoom: 125 } },
			file: "04-zoom",
		},
		site: {
			selector: ".site-popover",
			fixture: { overlay: { _tag: "SiteControls", anchor: { x: 220, y: 32, width: 24, height: 24 } } },
			file: "05-site-controls",
		},
		newMenu: {
			selector: ".new-menu",
			fixture: { overlay: { _tag: "NewMenu", anchor: { x: 220, y: 690, width: 24, height: 24 } } },
			file: "06-new-menu",
		},
		menu: { selector: ".bark-menu", fixture: { overlay: { _tag: "Menu" } }, file: "07-context-menu" },
	}
	for (const reduced of [false, true]) {
		await send("Emulation.setEmulatedMedia", {
			features: [{ name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }],
		})
		compare(
			"environment",
			await call('({reduced:matchMedia("(prefers-reduced-motion: reduce)").matches})'),
			{ reduced },
		)
		for (const [name, { selector, fixture, file }] of Object.entries(layers)) {
			// The dark reference palette floated over a black page. Keep all other canvases white.
			const backing = name === "palette" && !reduced ? 0 : 255
			await send("Emulation.setDefaultBackgroundColorOverride", {
				color: { r: backing, g: backing, b: backing, a: 1 },
			})
			const toast = name === "toast" || name === "zoom"
			const size = toast
				? { width: name === "toast" ? 312 : 152, height: name === "toast" ? 72 : 64 }
				: { width: 1100, height: name === "palette" ? 750 : 760 }
			await viewport(size.width, size.height)
			const selected = json(selector)
			const state = snapshot({ ...fixture, appearance: reduced ? "Light" : "Dark" })
			const motion = await call(`enter(${json(state)},${selected})`)
			const group = name + (reduced ? ".light" : ".dark")
			if (reduced) compare(name + ".reduced", motion, { moving: false, transform: "none" })
			else {
				const duration = Object.entries(spec.motion).find(([key]) => key === name)?.[1]
				if (duration === undefined) throw Error("No motion target for " + name)
				compare(name + ".entry", motion, { moving: true, duration, transformed: true })
				const crop = toast ? { x: 0, y: 0, ...size } : await call(`entryClip(${selected})`)
				await shot(file + "-mid", crop)
				// Check the animation itself at fixed times, independent of the frame rate.
				const samples = await call(`motionSamples(${selected}, ${duration})`)
				compare(name + ".frames", samples, { distinct: true, settled: true, visible: true })
			}
			await call("finishEntry()")
			compare(
				group,
				await call(
					`({opacity:style(${selected}).opacity,resting:style(${selected}).transform==="none"||new DOMMatrixReadOnly(style(${selected}).transform).isIdentity})`,
				),
				{ opacity: "1", resting: true },
			)
			const crop = toast ? { x: 0, y: 0, ...size } : await call(`clip(${selected})`)
			await shot(file + (reduced ? "-light" : ""), crop)
			if (name !== "palette") {
				compare(group, await call(`({fill:style(${selected}).backgroundColor})`), {
					fill: reduced ? "rgb(250, 251, 255)" : "rgb(21, 28, 48)",
				})
			}
			if (name === "palette") {
				await until("document.activeElement===el(input)")
				compare(
					"command",
					await call(
						`({height:rect(".command-palette").height,rows:document.querySelectorAll(".palette-row").length,background:style(".palette-row.highlighted").backgroundColor,info:rect(".palette-info").width,headings:document.querySelectorAll(".palette-results h2").length})`,
					),
					{ height: 327.5, rows: 5, background: "rgb(65, 72, 215)", info: 24, headings: 0 },
				)
				if (!reduced) {
					await send("Input.insertText", { text: "sample" })
					await until('el(".palette-title").innerText==="sample"')
					await settle()
					for (const [width, height] of [
						[802, 1084],
						[1728, 1084],
						[720, 480],
					] as const) {
						await viewport(width, height)
						await settle()
						compare(
							"position." + width,
							await call(
								`(()=>{const box=rect(".command-palette");return {x:box.x,y:box.y,width:box.width,plain:!el(".palette-row").querySelector(".palette-hint")}})()`,
							),
							{
								x: Math.max(16, (width - 765) / 2),
								y: height / 2 - 168.75,
								width: Math.min(765, width - 32),
								plain: true,
							},
						)
						if (width === 802) await shot("02-command-position", { x: 0, y: 0, width, height })
					}
					await viewport(size.width, size.height)
					await evaluate("el(input).select();return {}")
				}
				await send("Input.insertText", { text: "c" })
				if (reduced) await press("Tab", 9)
				else await send("Input.insertText", { text: " " })
				await until(
					'document.querySelector(".palette-site-pill") && document.querySelectorAll(".palette-row").length===2',
				)
				await settle()
				const mode = reduced ? "tab" : "space"
				compare(
					mode,
					await call(
						'({focused:document.activeElement===el(input),query:el(input).value,first:el(".palette-title").innerText})',
					),
					{ focused: true, query: "", first: "Aurora" },
				)
				if (!reduced) compare("palette", await call("paletteMetrics()"), spec.palette)
				await shot(
					"03-palette-site-search" + (reduced ? "-light" : ""),
					await call(`clip(${selected})`),
				)
				await send("Input.insertText", { text: "Map of Mars" })
				await until('el(".palette-title").innerText==="Map of Mars"')
				await press("Enter", 13)
				await until('commands.some(c=>c._tag==="OpenTab")')
				compare(mode, await call('({url:commands.findLast(c=>c._tag==="OpenTab").input})'), {
					url: "https://www.google.com/search?q=Map%20of%20Mars&udm=50",
				})
				await evaluate("commands.length=0;return {}")
			} else if (name === "site") {
				compare(
					group,
					await call(`({width:rect(${selected}).width,radius:radius(${selected})})`),
					spec.site,
				)
			} else if (name === "menu" || name === "newMenu") {
				compare(group, await call(`menuMetrics(${selected})`), spec[name])
				const row = selected + '+"-row:not(:disabled)"'
				const { before } = await call(`({before:style(${row}).backgroundColor})`)
				await move(row)
				await until(`document.querySelector(${selected}+"-row.highlighted")`)
				compare(
					group,
					await call(
						`({hover:el(${row}).matches(":hover.highlighted")&&style(${row}).backgroundColor!==${json(before)}})`,
					),
					{ hover: true },
				)
				await shot(file + (reduced ? "-light" : "") + "-hover", crop)
				await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1000, y: 500 })
			} else if (name === "toast" || name === "zoom") {
				compare(
					group,
					await call(
						`({height:rect(${selected}).height,radius:radius(${selected}),text:el(${selected}).innerText})`,
					),
					spec[name],
				)
			}
			await call(`leave(${json(snapshot())},${selected})`)
		}
	}
}

try {
	await inBrowser(run)
	const passed = checks.filter((check) => check.pass).length
	writeFileSync(report, JSON.stringify({ passed, total: checks.length, checks, shots }, null, 2))
	console.log(`Arc UI: ${passed}/${checks.length} checks, ${shots.length} screenshots. Report: ${report}`)
	if (passed !== checks.length) process.exitCode = 1
} finally {
	server.stop(true)
}
