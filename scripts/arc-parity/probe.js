// Runs before the built UI module, in an isolated Chromium profile.
const states = new Set()
const commands = []
let revision = 0

function publish(snapshot) {
	for (const listener of states) listener({ ...snapshot, revision: ++revision })
}
localStorage.setItem("bark.collapsedPinned", JSON.stringify(["primary"]))
window.bark = {
	ready: () => publish(window.fixture.initial),
	send(command) {
		commands.push(command)
	},
	onState(callback) {
		states.add(callback)
		return () => states.delete(callback)
	},
	onHistory(callback) {
		const id = setTimeout(() => callback(window.fixture.history), 0)
		return () => clearTimeout(id)
	},
}

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
async function until(test, label) {
	const deadline = performance.now() + 4000
	while (!test()) {
		if (performance.now() > deadline)
			throw Error("Timeout: " + label + ", content: " + document.body.innerText.slice(0, 120))
		await frame()
	}
	return {}
}
async function settle() {
	await frame()
	await document.fonts.ready
	const finite = document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity)
	await Promise.allSettled(finite.map((a) => a.finished))
	await frame()
	return {}
}

const el = (selector) => {
	const node = document.querySelector(selector)
	if (!node) throw Error("Missing " + selector)
	return node
}
const style = (selector) => getComputedStyle(el(selector))
const rect = (selector) => el(selector).getBoundingClientRect()
const radius = (selector) => parseFloat(style(selector).borderTopLeftRadius)
const font = (selector) => parseFloat(style(selector).fontSize)
function clip(selector, margin = 24) {
	const node = el(selector)
	const r = rect(selector)
	if (
		!node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
		!r.width ||
		!r.height ||
		r.left < 0 ||
		r.top < 0 ||
		r.right > innerWidth ||
		r.bottom > innerHeight
	)
		throw Error(selector + " hidden or clipped: " + JSON.stringify(r))
	const x = Math.max(0, Math.floor(r.x) - margin)
	const y = Math.max(0, Math.floor(r.y) - margin)
	return {
		x,
		y,
		width: Math.min(innerWidth, Math.ceil(r.right) + margin) - x,
		height: Math.min(innerHeight, Math.ceil(r.bottom) + margin) - y,
	}
}

// A compositor can return a correctly sized but empty PNG even after layout is complete.
async function imageStats(base64) {
	const img = new Image()
	img.src = "data:image/png;base64," + base64
	await img.decode()
	const canvas = new OffscreenCanvas(img.width, img.height)
	const ctx = canvas.getContext("2d")
	ctx.drawImage(img, 0, 0)
	const pixels = ctx.getImageData(0, 0, img.width, img.height).data
	let min = 255,
		max = 0
	for (let i = 0; i < pixels.length; i += 4) {
		const y = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3
		min = Math.min(min, y)
		max = Math.max(max, y)
	}
	return { width: img.width, height: img.height, contrast: max - min }
}

const active = ".profile-pane.active "
const first = active + ".today-zone .tab"
const tile = active + ".favorite-select"
const toggle = active + ".profile-pinned-toggle"
const newTab = active + ".new-tab"
const input = ".palette-field input"
function sidebarMetrics() {
	const tiles = [...document.querySelectorAll(active + ".favorite-select")]
	const [a, b] = document.querySelectorAll(first)
	const sheen = getComputedStyle(el(active + ".favorite.active .favorite-select"), "::before")
	return {
		width: rect(".sidebar").width,
		columns: tiles.filter((t) => t.getBoundingClientRect().top === rect(tile).top).length,
		tileWidth: rect(tile).width,
		tileHeight: rect(tile).height,
		tileRadius: radius(tile),
		tileGap: tiles[1].getBoundingClientRect().left - rect(tile).right,
		favoriteIcon: rect(tile + " .favicon").width,
		headerHeight: rect(active + ".profile-header").height,
		headerFont: font(active + ".profile-header"),
		addressHeight: rect(".address").height,
		addressRadius: radius(".address"),
		tabHeight: rect(first).height,
		tabFont: font(first + " .tab-title"),
		tabIcon: rect(first + " .favicon").width,
		tabGap: b.getBoundingClientRect().top - a.getBoundingClientRect().bottom,
		newTabHeight: rect(newTab).height,
		pinnedCollapsed: el(toggle).ariaExpanded === "false" && rect(active + ".pinned-zone").height === 0,
		sheen: sheen.content !== "none" && sheen.display !== "none",
	}
}
function paletteMetrics() {
	const rows = document.querySelectorAll(".command-palette .palette-row")
	const panel = rect(".command-palette")
	const row = rows[0].getBoundingClientRect()
	return {
		width: panel.width,
		radius: radius(".command-palette"),
		fieldHeight: rect(".palette-field").height,
		pillHeight: rect(".palette-site-pill").height,
		pillRadius: radius(".palette-site-pill"),
		pillText: el(".palette-site-pill").innerText,
		rows: rows.length,
		rowHeight: row.height,
		rowGap: rows[1].getBoundingClientRect().top - row.bottom,
		rowOffset: row.top - panel.top,
		titleFont: font(".palette-row .palette-title"),
		highlight: style(".palette-row.highlighted").backgroundColor,
	}
}
function menuMetrics(selector) {
	return {
		width: rect(selector).width,
		radius: radius(selector),
		rowHeight: rect(selector + "-row").height,
		rowRadius: radius(selector + "-row"),
	}
}
function center(selector) {
	const r = rect(selector)
	return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

// Pause the actual entry, then seek all its child tracks to the same point in time.
// The screenshot uses the same fixed crop as the final frame, even when the element is scaled.
let tracks = []
async function enter(snapshot, selector) {
	publish(snapshot)
	await until(() => document.querySelector(selector), selector)
	const node = el(selector)
	const moves = (a) =>
		a.effect.getKeyframes().some((k) => k.transform || k.translate || k.scale || k.rotate)
	tracks = node.getAnimations({ subtree: true }).filter((a) => a.effect.getTiming().iterations !== Infinity)
	const main = tracks.find((a) => a.effect.target === node && moves(a))
	const duration = main?.effect.getTiming().duration ?? 0
	for (const track of tracks) {
		track.pause()
		track.currentTime = duration / 2
	}
	await frame()
	const transform = style(selector).transform
	return { duration, moving: tracks.some(moves), transform, transformed: transform !== "none" }
}
function entryClip(selector) {
	// Read final geometry synchronously, without letting Chromium paint this seek.
	const times = tracks.map((a) => a.currentTime)
	tracks.forEach((a) => (a.currentTime = a.effect.getComputedTiming().endTime))
	const crop = clip(selector)
	tracks.forEach((a, i) => (a.currentTime = times[i]))
	return crop
}
async function finishEntry() {
	for (const track of tracks) track.finish()
	tracks = []
	return settle()
}
async function leave(snapshot, selector) {
	publish(snapshot)
	await until(
		() => !document.querySelector(selector) && !document.querySelector(".leaving"),
		"exit " + selector,
	)
	return settle()
}

function pinnedMetrics() {
	const zone = el(active + ".pinned-zone")
	return {
		inert: zone.inert,
		opened: zone.getBoundingClientRect().height > 0,
		outline: style(toggle).outlineStyle,
	}
}
function railMetrics() {
	const rail = rect(".sidebar")
	const buttons = [
		...document.querySelectorAll(
			active + ".favorite-select, .sidebar .titlebar .icon-button, .sidebar .address-button",
		),
	]
	return {
		width: rail.width,
		imageWidth: rect(tile + " img").width,
		inside: buttons.every((button) => {
			const box = button.getBoundingClientRect()
			return box.width > 0 && box.left >= rail.left && box.right <= rail.right
		}),
	}
}

// Export the probes used from the CDP execution context, which can't import modules from disk.
window.probe = {
	railMetrics,
	pinnedMetrics,
	publish,
	commands,
	until,
	settle,
	el,
	style,
	rect,
	radius,
	clip,
	imageStats,
	active,
	tile,
	toggle,
	newTab,
	input,
	sidebarMetrics,
	paletteMetrics,
	menuMetrics,
	center,
	enter,
	entryClip,
	finishEntry,
	leave,
}

function motionSamples(selector, duration) {
	const frames = [0, 0.25, 0.5, 0.75, 1].map((fraction) => {
		for (const track of tracks) track.currentTime = duration * fraction
		const css = style(selector)
		const matrix = new DOMMatrixReadOnly(css.transform === "none" ? undefined : css.transform)
		return { transform: css.transform, opacity: Number(css.opacity), settled: matrix.isIdentity }
	})
	return {
		distinct: new Set(frames.map((f) => f.transform)).size >= 3,
		settled: frames.at(-1).settled,
		visible: frames.at(-1).opacity === 1,
	}
}
