import { describe, expect, it } from "vitest"
import { parseFilterList } from "./filters.ts"
import { blockingScripts } from "./page-script.ts"

describe("blockingScripts", () => {
	it("emits individual CSS rules rather than :is() chunks so RuleSet bucketing stays O(1)", () => {
		const list = parseFilterList(
			["##.ad-banner", "###sponsored-box", '##a[href*="ads.example"]', "news.example##.site-ad"].join(
				"\n",
			),
		)
		const { isolated } = blockingScripts(list)
		expect(isolated).toContain("{display:none!important}")

		const adopted: Array<{ text: string }> = []
		const fakeSheet = class {
			text = ""
			replaceSync(css: string) {
				this.text = css
			}
		}
		const fakeDoc = {
			adoptedStyleSheets: adopted as unknown[],
		}
		const fakeWindow = {
			setTimeout: () => 0,
		}
		const fakeTarget = {
			prototype: {
				addEventListener: () => {},
			},
		}
		const run = new Function(
			"window",
			"document",
			"location",
			"navigator",
			"EventTarget",
			"CSSStyleSheet",
			isolated,
		)
		run(
			fakeWindow,
			fakeDoc,
			{ hostname: "news.example" },
			{ vendor: "Google Inc." },
			fakeTarget,
			fakeSheet,
		)
		expect(fakeDoc.adoptedStyleSheets).toHaveLength(1)
		const sheet = fakeDoc.adoptedStyleSheets[0] as { text: string }
		expect(sheet.text.split("\n")).toEqual([
			".ad-banner{display:none!important}",
			"#sponsored-box{display:none!important}",
			'a[href*="ads.example"]{display:none!important}',
			".site-ad{display:none!important}",
		])
	})

	it("drops selectors with unclosed brackets, parens, quotes, or braces so they cannot swallow later rules", () => {
		const list = parseFilterList(
			[
				"##.keep-valid",
				'##div[data-ad="1"]',
				"##div[data-broken=1",
				"##div:not(.unclosed",
				'##a[title="unterminated]',
				"##.bad{color:red}",
				"##.still-valid",
			].join("\n"),
		)
		const { isolated } = blockingScripts(list)
		expect(isolated).toContain(".keep-valid")
		expect(isolated).toContain('div[data-ad=\\"1\\"]')
		expect(isolated).toContain(".still-valid")
		expect(isolated).not.toContain("data-broken")
		expect(isolated).not.toContain("unclosed")
		expect(isolated).not.toContain("unterminated")
		expect(isolated).not.toContain("color:red")
	})
})
