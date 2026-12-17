import { expect, it, vi } from "vitest"
import type { Patch } from "./Host.ts"
import { pictureResources } from "./Pictures.ts"

const image = (src: string, id = 1, width = "16") => ({
	tag: "img",
	id,
	children: [],
	attrs: { src, width },
})
const icon = "bark-icon://abcdef0123456789abcd"
const snapshot = "bark-snapshot://abcdef0123456789abcdef01/3"
const thumbnail = "bark-file://thumbnail/8?size=64"

it("resolves only shell-owned resources and leaves external URLs to the monogram fallback", () => {
	const request = vi.fn()
	const pictures = pictureResources(request)
	const sent: Patch[] = []
	const stream = pictures.stream((patch) => sent.push(patch))
	const urls = [
		icon,
		snapshot,
		thumbnail,
		"https://private.invalid/favicon.ico",
		"file:///tmp/secret",
		"bark-file://thumbnail/../../etc?size=16",
		"bark-snapshot://missing/3",
		"bark-icon://abcdef0123456789abcd@remote",
		"./app-icons/Default.webp",
		"data:image/png;base64,abc",
	]
	stream.patch({ put: urls.map((url, id) => image(url, id)), drop: [] })
	expect(request.mock.calls).toEqual([
		[-1, icon],
		[-2, snapshot],
		[-3, thumbnail],
	])
	expect(pictures.receive(1, "image/png", "abc")).toBe(false)
	expect(pictures.receive(-2, "image/jpeg", "abc")).toBe(true)
	expect(pictures.receive(-2, "image/jpeg", "abc")).toBe(false)
	pictures.receive(-3, "text/html", "not an image")
	pictures.receive(-1, "", "")
	expect(sent).toEqual([
		{
			put: [
				{
					...image(snapshot),
					attrs: { src: snapshot, width: "16", imageData: "data:image/jpeg;base64,abc" },
				},
			],
			drop: [],
		},
	])
})

it("applies a shared image to the latest layout without reviving changed, dropped or closed nodes", () => {
	const request = vi.fn()
	const pictures = pictureResources(request)
	const sent: Patch[] = []
	const send = (patch: Patch) => sent.push(patch)
	const first = pictures.stream(send)
	const second = pictures.stream(send)
	first.patch({ put: [image(icon), image(icon, 2), image(icon, 3)], drop: [] })
	second.patch({ put: [image(icon)], drop: [] })
	first.patch({ put: [image(icon, 1, "32"), image(snapshot, 2)], drop: [3] })
	second.dispose()
	expect(request.mock.calls).toEqual([
		[-1, icon],
		[-2, snapshot],
	])
	pictures.receive(-1, "image/png", "abc")
	expect(sent).toHaveLength(1)
	expect(sent[0]?.put[0]?.attrs).toEqual({ src: icon, width: "32", imageData: "data:image/png;base64,abc" })
	first.patch({ put: [image(icon, 1, "64")], drop: [2] })
	pictures.receive(-2, "image/jpeg", "new")
	expect(sent).toHaveLength(1)
	expect(request).toHaveBeenCalledTimes(2)
})

const art = "https://music.invalid/cover.jpg"
const artwork = (id = 1, src = art) => ({ ...image(src, id, "38"), attrs: { src, remote: "256" } })

it("fetches a picture from the web only for a part that says it shows one, and once for all of them", () => {
	const request = vi.fn()
	const fromWeb = vi.fn()
	const pictures = pictureResources(request, fromWeb)
	const sent: Patch[] = []
	const stream = pictures.stream((patch) => sent.push(patch))
	stream.patch({
		put: [
			artwork(1),
			artwork(2),
			// A page's own icon, which no part asks the web for.
			image("https://private.invalid/favicon.ico", 3),
			artwork(4, "file:///tmp/secret"),
			artwork(5, "javascript:alert(1)"),
			artwork(6, "https://music.invalid/" + "a".repeat(4096)),
			artwork(7, "data:image/png;base64,abc"),
			{ ...artwork(8), attrs: { src: art, remote: "0" } },
		],
		drop: [],
	})
	expect(fromWeb.mock.calls).toEqual([[-1, art, 256]])
	expect(request).not.toHaveBeenCalled()
	stream.patch({ put: [], drop: [2] })
	pictures.receive(-1, "image/png", "abc")
	expect(sent.map((patch) => patch.put.map((item) => [item.id, item.attrs.imageData]))).toEqual([
		[[1, "data:image/png;base64,abc"]],
	])
})

it("shows a picture from the web again without fetching it, and asks again for one that failed", async () => {
	const fromWeb = vi.fn()
	const pictures = pictureResources(vi.fn(), fromWeb)
	const sent: Patch[] = []
	const stream = pictures.stream((patch) => sent.push(patch))
	const mount = (id: number, src = art) => stream.patch({ put: [artwork(id, src)], drop: [] })
	mount(1)
	pictures.receive(-1, "image/png", "abc")
	stream.patch({ put: [], drop: [1] })
	// The player comes back: its artwork is drawn from what was kept, after the patch that names it.
	mount(2)
	expect(sent).toHaveLength(1)
	await Promise.resolve()
	expect(sent[1]?.put[0]).toMatchObject({ id: 2, attrs: { imageData: "data:image/png;base64,abc" } })
	// One that left before then is not revived.
	mount(3)
	stream.patch({ put: [], drop: [3] })
	await Promise.resolve()
	expect(sent).toHaveLength(2)
	expect(fromWeb).toHaveBeenCalledTimes(1)
	// Nothing came for this one, so the tab's icon stays, and the next player to name it asks again.
	const broken = "https://music.invalid/missing.jpg"
	mount(4, broken)
	pictures.receive(-2, "image/png", "")
	stream.patch({ put: [], drop: [4] })
	mount(5, broken)
	expect(fromWeb.mock.calls.map(([, url]) => url)).toEqual([art, broken, broken])
	expect(sent).toHaveLength(2)
	// Only the last few are kept.
	for (let n = 0; n < 9; n++) {
		mount(10 + n, art + "?" + n)
		pictures.receive(-4 - n, "image/png", "abc")
	}
	fromWeb.mockClear()
	mount(30, art)
	expect(fromWeb).toHaveBeenCalledWith(-13, art, 256)
})

it("asks the shell again for an icon it could not give while the part still shows it, a few times", () => {
	const request = vi.fn()
	const retries: Array<{ readonly attempt: number; readonly again: () => void }> = []
	const pictures = pictureResources(request, undefined, (attempt, again) =>
		retries.push({ attempt, again }),
	)
	const sent: Patch[] = []
	const stream = pictures.stream((patch) => sent.push(patch))
	stream.patch({ put: [image(icon, 1), image(icon, 2)], drop: [] })
	expect(request.mock.calls).toEqual([[-1, icon]])
	// The shell could not serve it yet (a network that is not up, an engine still starting).
	pictures.receive(-1, "", "")
	expect(sent).toEqual([])
	expect(retries.map(({ attempt }) => attempt)).toEqual([0])
	// The second part has gone by then: only the one still on screen is given the picture.
	stream.patch({ put: [], drop: [2] })
	retries[0]?.again()
	expect(request.mock.calls).toEqual([
		[-1, icon],
		[-2, icon],
	])
	pictures.receive(-2, "image/png", "abc")
	expect(sent).toEqual([
		{
			put: [
				{
					...image(icon, 1),
					attrs: { src: icon, width: "16", imageData: "data:image/png;base64,abc" },
				},
			],
			drop: [],
		},
	])
	// An icon that never comes is asked for a few times, then left to its letter.
	stream.patch({ put: [image(snapshot, 3)], drop: [] })
	for (let n = 0; n < 10; n++) {
		pictures.receive(-3 - n, "", "")
		retries.at(-1)?.again()
	}
	expect(retries.map(({ attempt }) => attempt)).toEqual([0, 0, 1, 2, 3])
	// Nor is a part asked for again once it has gone.
	stream.patch({ put: [image(thumbnail, 4)], drop: [] })
	const asked = request.mock.calls.length
	pictures.receive(-asked, "", "")
	stream.patch({ put: [], drop: [4] })
	retries.at(-1)?.again()
	expect(request.mock.calls).toHaveLength(asked)
})
