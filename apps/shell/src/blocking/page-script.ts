/**
 * What a list does inside a page, as two scripts each engine runs in every frame before the page's own
 * (Chromium's `Page.addScriptToEvaluateOnNewDocument`, WebKit's `WKUserScript`). Written for Bark (MIT, like
 * the rest of it): it shares only the scriptlets' names and argument conventions with the filter lists.
 *
 * - The scriptlets (`##+js`) change the page's own functions and properties, so they run in its world.
 * - Hiding (`##`) and procedural hiding (`#?#`) run in a world of Bark's own, where the page cannot read
 *   the rules or change Bark's code.
 *
 * Neither carries which sites the person paused: the engine leaves both out of a paused site's pages. Each
 * carries the rules of every site as one text, which a frame searches for its own host (and each parent)
 * and reads only what it finds, so a page of a site with no rules pays a few searches. Hiding for every site
 * is one stylesheet a frame makes at once. A scriptlet that fails is skipped, and the rest run.
 *
 * SAFETY-FILE: the scriptlets replace the page's own properties and functions, whose types the page chose:
 * every assertion here is about a value of the page's, checked where it is used.
 */
import type { FilterList, PageException, ScriptletCall } from "./filters.ts"

/** What a site's entry says, in short names to keep every frame's copy small. */
interface SiteRules {
	/** Scriptlets it runs. */
	readonly j?: ReadonlyArray<ScriptletCall>
	/** Selectors hidden on it. */
	readonly h?: ReadonlyArray<string>
	/** Selectors it keeps, of those hidden everywhere. */
	readonly x?: ReadonlyArray<string>
	/** Procedural selectors it runs. */
	readonly q?: ReadonlyArray<string>
	/** Exempt from everything (`$document`). */
	readonly d?: 1
	/** Exempt from hiding (`$elemhide`). */
	readonly e?: 1
	/** Exempt from hiding for every site (`$generichide`). */
	readonly n?: 1
}

/**
 * The rules of every site as one text: `\u0001site\u0002{json}` after one another, which a frame searches
 * for its keys. A key for one engine alone is after its name (`webkit:site`).
 */
type SiteIndex = string

interface HidingTable {
	/** Selectors hidden on every site, one a line, and those for Chromium alone and for WebKit alone. */
	readonly g: string
	readonly c: string
	readonly w: string
	readonly i: SiteIndex
}

/** An object of the page's (its window, or one its scripts made), whose properties the scriptlets watch or replace. */
interface PageObject extends Object {}

/** What both scripts use, by source before each one's own code. Keep it self-contained. */
const pageHelpers = () => {
	// Taken before the page's first line or a scriptlet replaces them.
	const parse = JSON.parse
	const nativeTimeout = window.setTimeout
	const nativeListen = EventTarget.prototype.addEventListener
	const listen = (target: EventTarget, event: string, listener: () => void) =>
		nativeListen.call(target, event, listener, { once: true })
	const engine = navigator.vendor.startsWith("Apple") ? "webkit" : "chromium"

	/** The entries for the frame's host and each parent, and those for its engine alone. */
	const siteRules = (index: SiteIndex): ReadonlyArray<SiteRules> => {
		const host = location.hostname.toLowerCase()
		if (host === "") return []
		const labels = host.split(".")
		const found: SiteRules[] = []
		for (const [at] of labels.entries())
			for (const key of [labels.slice(at).join("."), `${engine}:${labels.slice(at).join(".")}`]) {
				const start = index.indexOf(`\u0001${key}\u0002`)
				if (start < 0) continue
				const from = start + key.length + 2
				const end = index.indexOf("\u0001", from)
				try {
					found.push(parse(end < 0 ? index.slice(from) : index.slice(from, end)))
				} catch {}
			}
		return found
	}

	/**
	 * A needle as lists write it: `/regex/flags`, or text the value includes; a scriptlet's may start with
	 * `!` to match what does not. An empty one matches all.
	 */
	const needle = (text: string | undefined, negatable = true) => {
		const whole = text ?? ""
		const negated = negatable && whole.startsWith("!")
		const source = negated ? whole.slice(1) : whole
		const regex = /^\/(.+)\/([gimsu]*)$/.exec(source)
		let test = (value: string) => source === "" || value.includes(source)
		if (regex !== null) {
			try {
				const pattern = new RegExp(regex[1] ?? "", (regex[2] ?? "").replace("g", ""))
				test = (value) => pattern.test(value)
			} catch {
				// A pattern the engine cannot read matches nothing, negated or not.
				return () => false
			}
		}
		return (value: string) => test(value) !== negated
	}

	/** Runs `work` once the document has its elements, and again as the page adds more. */
	const onElements = (work: () => void) => {
		const run = () => {
			try {
				work()
			} catch {}
		}
		let queued = false
		const observer = new MutationObserver(() => {
			if (queued) return
			queued = true
			nativeTimeout(() => {
				queued = false
				run()
			}, 50)
		})
		const start = () => {
			run()
			// Elements added or taken away, and their text: not every attribute the page changes.
			observer.observe(document.documentElement, {
				childList: true,
				subtree: true,
				characterData: true,
			})
		}
		if (document.readyState === "loading") listen(document, "DOMContentLoaded", start)
		else start()
	}

	return { engine, listen, siteRules, needle, onElements }
}

type PageHelpers = ReturnType<typeof pageHelpers>

/** The scriptlets, in the page's world. Each engine installs it by source at document start. */
const installScriptlets = () => (helpers: PageHelpers, index: SiteIndex) => {
	const { needle, onElements } = helpers
	const rules = helpers.siteRules(index)
	if (rules.some((rule) => rule.d === 1)) return
	// Each scriptlet that wraps a function wraps the one there as it runs, so two rules of a kind both apply.
	const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf } = Object
	/** The properties `along` watches until the page sets them, by object and name, with what each waits for. */
	const watching = new WeakMap<PageObject, Map<string, Array<(value: PageObject) => void>>>()

	/** The values `set-constant` gives, by the names lists use for them, each made fresh for each use. */
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const named = new Map<string, () => unknown>([
		["undefined", () => undefined],
		["null", () => null],
		["true", () => true],
		["false", () => false],
		["", () => ""],
		["emptyStr", () => ""],
		["noopFunc", () => () => {}],
		["trueFunc", () => () => true],
		["falseFunc", () => () => false],
		["emptyArr", () => []],
		["emptyObj", () => ({})],
		["[]", () => []],
		["{}", () => ({})],
	])
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const constant = (text: string): unknown => {
		const make = named.get(text)
		if (make !== undefined) return make()
		if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
		return undefined
	}

	/**
	 * Calls `reached` with each object on the way along `chain` (`a.b.c`) and its last name, as the page
	 * makes them: a property not there yet is watched until the page sets it.
	 */
	const along = (owner: PageObject, chain: string, reached: (owner: PageObject, name: string) => void) => {
		const dot = chain.indexOf(".")
		if (dot < 0) return reached(owner, chain)
		const name = chain.slice(0, dot)
		const rest = chain.slice(dot + 1)
		const record = owner as Record<string, unknown>
		const current = record[name]
		if (current !== null && (typeof current === "object" || typeof current === "function")) {
			along(current, rest, reached)
			return
		}
		const next = (value: PageObject) => along(value, rest, reached)
		// Two rules on one property not set yet (`a.b`, `a.c`) share its watch, so neither undoes the other.
		const waiting = watching.get(owner)?.get(name)
		if (waiting !== undefined) {
			waiting.push(next)
			return
		}
		const each = [next]
		let value = current
		try {
			defineProperty(owner, name, {
				configurable: true,
				enumerable: true,
				get: () => value,
				set: (set: unknown) => {
					value = set
					if (set !== null && (typeof set === "object" || typeof set === "function"))
						for (const go of each) go(set)
				},
			})
			const names = watching.get(owner) ?? new Map<string, Array<(value: PageObject) => void>>()
			names.set(name, each)
			watching.set(owner, names)
		} catch {}
	}

	/** Deletes every property `path` names in `value`: `a.b`, with `[]` or `*` for any element or key. */
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const prune = (value: unknown, path: string): boolean => {
		const [first, ...rest] = path.split(".")
		if (first === undefined || value === null || typeof value !== "object") return false
		const record = value as Record<string, unknown>
		const names = first === "[]" || first === "*" ? Object.keys(record) : [first]
		let pruned = false
		for (const name of names) {
			if (!(name in record)) continue
			if (rest.length === 0) {
				delete record[name]
				pruned = true
			} else if (prune(record[name], rest.join("."))) pruned = true
		}
		return pruned
	}
	/** Whether `value` has everything `path` names, for `json-prune`'s required props. */
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const has = (value: unknown, path: string): boolean => {
		const [first, ...rest] = path.split(".")
		if (first === undefined || value === null || typeof value !== "object") return false
		const record = value as Record<string, unknown>
		const names = first === "[]" || first === "*" ? Object.keys(record) : [first]
		return names.some(
			(name) => name in record && (rest.length === 0 || has(record[name], rest.join("."))),
		)
	}
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const pruneAll = (value: unknown, paths: string, required: string): unknown => {
		if (paths === "" || (required !== "" && !required.split(/\s+/).every((path) => has(value, path))))
			return value
		for (const path of paths.split(/\s+/)) prune(value, path)
		return value
	}

	const abort = () => {
		throw new ReferenceError("Blocked by Bark")
	}

	const scriptlets = new Map<string, (...args: ReadonlyArray<string>) => void>(
		Object.entries({
			"set-constant": (chain = "", value = "") => {
				const replacement = constant(value)
				along(window, chain, (owner, name) => {
					try {
						defineProperty(owner, name, {
							configurable: false,
							get: () => replacement,
							set: () => {},
						})
					} catch {}
				})
			},
			"abort-on-property-read": (chain = "") =>
				along(window, chain, (owner, name) => {
					try {
						defineProperty(owner, name, { configurable: false, get: abort, set: () => {} })
					} catch {}
				}),
			"abort-on-property-write": (chain = "") =>
				along(window, chain, (owner, name) => {
					try {
						defineProperty(owner, name, { configurable: false, get: () => undefined, set: abort })
					} catch {}
				}),
			"abort-current-script": (chain = "", search = "") => {
				const matches = needle(search)
				along(window, chain, (owner, name) => {
					// The accessor may be the prototype's (`document.cookie`): the page's own still works through it.
					let holder: PageObject | null = owner
					let descriptor = getOwnPropertyDescriptor(owner, name)
					while (descriptor === undefined && holder !== null) {
						holder = getPrototypeOf(holder)
						if (holder !== null) descriptor = getOwnPropertyDescriptor(holder, name)
					}
					let value =
						descriptor?.get === undefined ? (owner as Record<string, unknown>)[name] : undefined
					const check = () => {
						const script = document.currentScript
						if (
							script instanceof HTMLScriptElement &&
							matches(script.src || (script.textContent ?? ""))
						)
							abort()
					}
					try {
						defineProperty(owner, name, {
							configurable: true,
							// The object read through, which is not `owner` when the rule names a prototype.
							get(this: unknown) {
								check()
								return descriptor?.get === undefined ? value : descriptor.get.call(this)
							},
							set(this: unknown, next: unknown) {
								check()
								if (descriptor?.set !== undefined) descriptor.set.call(this, next)
								else value = next
							},
						})
					} catch {}
				})
			},
			"json-prune": (paths = "", required = "") => {
				const parse = JSON.parse
				JSON.parse = function (
					this: unknown,
					text: string,
					reviver?: (key: string, value: unknown) => unknown,
				) {
					return pruneAll(parse.call(JSON, text, reviver), paths, required)
				} as typeof JSON.parse
				const json = Response.prototype.json
				Response.prototype.json = function (this: Response) {
					return json.call(this).then((value: unknown) => pruneAll(value, paths, required))
				}
			},
			"no-setTimeout-if": (search = "", delay = "") => {
				const matches = needle(search)
				const timeout = window.setTimeout
				window.setTimeout = function (
					handler: TimerHandler,
					wait?: number,
					...rest: ReadonlyArray<unknown>
				) {
					if (matches(String(handler)) && (delay === "" || String(wait) === delay))
						return timeout(() => {}, wait)
					return timeout(handler, wait, ...rest)
				} as typeof window.setTimeout
			},
			"no-setInterval-if": (search = "", delay = "") => {
				const matches = needle(search)
				const interval = window.setInterval
				window.setInterval = function (
					handler: TimerHandler,
					wait?: number,
					...rest: ReadonlyArray<unknown>
				) {
					if (matches(String(handler)) && (delay === "" || String(wait) === delay))
						return interval(() => {}, 2_147_483_647)
					return interval(handler, wait, ...rest)
				} as typeof window.setInterval
			},
			"addEventListener-defuser": (type = "", search = "") => {
				const typeMatches = needle(type)
				const matches = needle(search)
				const add = EventTarget.prototype.addEventListener
				EventTarget.prototype.addEventListener = function (
					this: EventTarget,
					event: string,
					listener: EventListenerOrEventListenerObject | null,
					options?: boolean | AddEventListenerOptions,
				) {
					if (typeMatches(event) && matches(String(listener))) return
					add.call(this, event, listener, options)
				}
			},
			"no-fetch-if": (search = "") => {
				const matches = needle(search)
				const fetch = window.fetch
				window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
					const url = input instanceof Request ? input.url : String(input)
					if (matches(url)) return Promise.resolve(new Response("", { status: 200 }))
					return fetch.call(window, input, init)
				} as typeof window.fetch
			},
			"remove-attr": (names = "", selector = "") => {
				const attributes = names.split("|").filter((name) => name !== "")
				const target = selector === "" ? attributes.map((name) => `[${name}]`).join(",") : selector
				onElements(() => {
					for (const element of document.querySelectorAll(target))
						for (const name of attributes) element.removeAttribute(name)
				})
			},
			"remove-class": (names = "", selector = "") => {
				const classes = names.split("|").filter((name) => name !== "")
				const target = selector === "" ? classes.map((name) => `.${name}`).join(",") : selector
				onElements(() => {
					for (const element of document.querySelectorAll(target))
						element.classList.remove(...classes)
				})
			},
		}),
	)
	const aliases = new Map<string, string>(
		Object.entries({
			set: "set-constant",
			aopr: "abort-on-property-read",
			aopw: "abort-on-property-write",
			acs: "abort-current-script",
			acis: "abort-current-script",
			nostif: "no-setTimeout-if",
			"setTimeout-defuser": "no-setTimeout-if",
			nosiif: "no-setInterval-if",
			"setInterval-defuser": "no-setInterval-if",
			aeld: "addEventListener-defuser",
			"prevent-addEventListener": "addEventListener-defuser",
			"prevent-fetch": "no-fetch-if",
			ra: "remove-attr",
			rc: "remove-class",
		}),
	)
	for (const [name, ...args] of rules.flatMap((rule) => rule.j ?? [])) {
		const run = scriptlets.get(aliases.get(name) ?? name)
		if (run === undefined) continue
		try {
			run(...args)
		} catch {}
	}
}

/** Hiding and procedural hiding, in Bark's own world. Each engine installs it by source at document start. */
const installHiding = () => (helpers: PageHelpers, table: HidingTable) => {
	const { needle, onElements, listen } = helpers
	const sites = helpers.siteRules(table.i)
	if (sites.some((rule) => rule.d === 1 || rule.e === 1)) return
	// One stylesheet, made at once: one rule per selector so Blink and WebKit keep `#id`/`.class` rules
	// in O(1) RuleSet hash buckets (wrapping chunks in `:is(...)` puts mixed chunks into the universal
	// bucket and forces O(elements × selectors) style recalc), while an unknown selector still drops only
	// its own rule.
	const shown = new Set(sites.flatMap((rule) => rule.x ?? []))
	const generic =
		sites.some((rule) => rule.n === 1) || table.g + table.c + table.w === ""
			? []
			: `${table.g}\n${helpers.engine === "webkit" ? table.w : table.c}`.split("\n")
	const selectors = [...generic, ...sites.flatMap((rule) => rule.h ?? [])].filter(
		(selector) => selector !== "" && !shown.has(selector),
	)
	if (selectors.length > 0) {
		const css = selectors.map((selector) => `${selector}{display:none!important}`)
		const sheet = new CSSStyleSheet()
		try {
			sheet.replaceSync(css.join("\n"))
		} catch {}
		const adopt = () => {
			if (!document.adoptedStyleSheets.includes(sheet))
				document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
		}
		adopt()
		listen(document, "DOMContentLoaded", adopt)
	}

	// Procedural hiding: a base selector, then operators, each narrowing or moving what it picked.
	const procedural = sites.flatMap((rule) => rule.q ?? [])
	if (procedural.length === 0) return
	const OPERATORS =
		/:(has-text|contains|-abp-contains|-abp-has|has|upward|nth-ancestor|min-text-length|matches-css|xpath|remove|style)\(/
	type Step = readonly [operator: string, argument: string]
	/** `div.a:has-text(Ad):upward(2)` → `div.a`, `[["has-text", "Ad"], ["upward", "2"]]`. */
	const compile = (text: string): { readonly base: string; readonly steps: ReadonlyArray<Step> } | null => {
		let rest = text
		const first = OPERATORS.exec(rest)
		const base = first === null ? rest : rest.slice(0, first.index)
		rest = first === null ? "" : rest.slice(first.index)
		const steps: Step[] = []
		while (rest !== "") {
			const found = OPERATORS.exec(rest)
			if (found === null || found.index !== 0) {
				const next = OPERATORS.exec(rest.slice(1))
				const plain = next === null ? rest : rest.slice(0, next.index + 1)
				steps.push(["css", plain])
				rest = rest.slice(plain.length)
				continue
			}
			let depth = 0
			let end = found[0].length - 1
			for (; end < rest.length; end++) {
				if (rest[end] === "(") depth++
				else if (rest[end] === ")" && --depth === 0) break
			}
			if (depth !== 0) return null
			steps.push([found[1] ?? "", rest.slice(found[0].length, end)])
			rest = rest.slice(end + 1)
		}
		// An `:xpath` with no selector before it looks from the root. Any other operator needs a selector
		// before it: `:has-text(Ad)` alone would hide the page that has the text.
		if (base.trim() !== "") return { base, steps }
		return steps[0]?.[0] === "xpath" ? { base: ":root", steps } : null
	}
	const select = (elements: ReadonlyArray<Element>, [operator, argument]: Step): ReadonlyArray<Element> => {
		if (operator === "has-text" || operator === "contains" || operator === "-abp-contains") {
			const matches = needle(argument.replace(/^(['"])(.*)\1$/s, "$2"), false)
			return elements.filter((element) => matches(element.textContent ?? ""))
		}
		if (operator === "has" || operator === "-abp-has")
			return elements.filter((element) => {
				try {
					return (
						element.querySelector(argument.startsWith(">") ? `:scope ${argument}` : argument) !==
						null
					)
				} catch {
					return false
				}
			})
		if (operator === "upward" || operator === "nth-ancestor") {
			const count = Number(argument)
			return elements.flatMap((element) => {
				if (Number.isInteger(count) && count > 0) {
					let at: Element | null = element
					for (let step = 0; step < count && at !== null; step++) at = at.parentElement
					return at === null ? [] : [at]
				}
				try {
					const found = element.parentElement?.closest(argument)
					return found === null || found === undefined ? [] : [found]
				} catch {
					return []
				}
			})
		}
		if (operator === "min-text-length")
			return elements.filter((element) => (element.textContent ?? "").length >= Number(argument))
		if (operator === "matches-css") {
			const [property = "", value = ""] = argument.split(/:\s*(.*)/s)
			const matches = needle(value.trim())
			return elements.filter((element) =>
				matches(getComputedStyle(element).getPropertyValue(property.trim())),
			)
		}
		if (operator === "xpath")
			return elements.flatMap((element) => {
				try {
					const found = document.evaluate(
						argument,
						element,
						null,
						XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
					)
					return Array.from({ length: found.snapshotLength }, (_, index) =>
						found.snapshotItem(index),
					).filter((node): node is Element => node instanceof Element)
				} catch {
					return []
				}
			})
		if (operator === "css") {
			/**
			 * Where in `selector` the first character `stop` matches lies, outside brackets, parentheses, quotes
			 * and escapes, or its length for none.
			 */
			const outside = (selector: string, stop: RegExp): number => {
				let depth = 0
				let quote = ""
				for (let at = 0; at < selector.length; at++) {
					const char = selector.charAt(at)
					if (char === "\\") at++
					else if (quote !== "") {
						if (char === quote) quote = ""
					} else if (char === '"' || char === "'") quote = char
					else if (char === "(" || char === "[") depth++
					else if (char === ")" || char === "]") depth--
					else if (depth === 0 && stop.test(char)) return at
				}
				return selector.length
			}
			/**
			 * What `selector`, starting with a combinator, picks from `from`: inside it (` `, `>`) by a query
			 * scoped to it, beside it (`+`, `~`) by a walk along its siblings, then on from those; each of a
			 * list (`+ .a, .b`) on its own. Nothing is written to the page's elements, and each step costs
			 * what it picks.
			 */
			const from = (element: Element, selector: string): ReadonlyArray<Element> => {
				const comma = outside(selector, /,/)
				if (comma < selector.length)
					return [
						...from(element, selector.slice(0, comma)),
						...from(element, selector.slice(comma + 1)),
					]
				const rest = selector.trimStart()
				const combinator = /^[>+~]/.test(rest) ? rest.charAt(0) : " "
				if (combinator === " " || combinator === ">")
					return [...element.querySelectorAll(`:scope ${rest}`)]
				const after = rest.slice(1).trimStart()
				// The first compound selector: up to a combinator outside brackets, parentheses and quotes.
				const end = outside(after, /[\s>+~]/)
				const compound = after.slice(0, end)
				const remainder = after.slice(end)
				const beside: Element[] = []
				for (
					let sibling = element.nextElementSibling;
					sibling !== null;
					sibling = combinator === "+" ? null : sibling.nextElementSibling
				)
					if (sibling.matches(compound)) beside.push(sibling)
				return remainder.trim() === "" ? beside : beside.flatMap((each) => from(each, remainder))
			}
			const picked = elements.flatMap((element) => {
				try {
					// After a combinator it looks inside or beside what was picked; otherwise it narrows it.
					return /^\s|^[>+~]/.test(argument)
						? from(element, argument)
						: element.matches(argument)
							? [element]
							: []
				} catch {
					return []
				}
			})
			return [...new Set(picked)]
		}
		return elements
	}
	const rules = procedural.flatMap((text) => {
		const compiled = compile(text)
		// Each rule keeps what it did, so two rules on one element (two `:style`s) both apply.
		return compiled === null ? [] : [{ ...compiled, hidden: new WeakSet<Element>() }]
	})
	onElements(() => {
		for (const { base, steps, hidden } of rules) {
			let elements: ReadonlyArray<Element>
			try {
				elements = [...document.querySelectorAll(base)]
			} catch {
				continue
			}
			const action = steps.at(-1)
			const narrowing = action?.[0] === "remove" || action?.[0] === "style" ? steps.slice(0, -1) : steps
			for (const step of narrowing) elements = select(elements, step)
			for (const element of elements) {
				if (action?.[0] === "remove") element.remove()
				else if (hidden.has(element) || !(element instanceof HTMLElement)) continue
				else if (action?.[0] === "style") {
					// `:style(…)` gives the element the rule's own declarations, in place of hiding it.
					hidden.add(element)
					element.style.cssText = `${element.style.cssText};${action[1]}`
				} else {
					hidden.add(element)
					element.style.setProperty("display", "none", "important")
				}
			}
		}
	})
}

/**
 * A selector that cannot end its rule early or swallow later rules in a stylesheet through unclosed
 * brackets, parentheses or quotes.
 */
const safeSelector = (selector: string) => {
	if (/[{};]/.test(selector)) return false
	let quote = ""
	const stack: string[] = []
	for (let i = 0; i < selector.length; i++) {
		const ch = selector[i]
		if (ch === "\\" && i + 1 < selector.length) {
			i++
			continue
		}
		if (quote !== "") {
			if (ch === quote) quote = ""
			continue
		}
		if (ch === '"' || ch === "'") quote = ch
		else if (ch === "(" || ch === "[") stack.push(ch === "(" ? ")" : "]")
		else if (ch === ")" || ch === "]") {
			if (stack.pop() !== ch) return false
		}
	}
	return quote === "" && stack.length === 0
}

/** The sites' entries as one text (`SiteIndex`), each a JSON object with no control character in it. */
const siteIndex = (entries: ReadonlyMap<string, SiteRules>): SiteIndex =>
	[...entries].map(([site, rules]) => `\u0001${site}\u0002${JSON.stringify(rules)}`).join("")

/** The page's two scripts: the scriptlets, in its world, and hiding, in Bark's own. "" for none. */
export interface BlockingScripts {
	readonly page: string
	readonly isolated: string
}

/**
 * The scripts for the lists. Each is empty when the lists do nothing of its kind in a page, so a domain
 * list alone costs a page nothing.
 */
export const blockingScripts = (list: FilterList): BlockingScripts => {
	const flags = (exempt: ReadonlySet<PageException>): SiteRules => ({
		...(exempt.has("Document") && { d: 1 }),
		...(exempt.has("Hiding") && { e: 1 }),
		...(exempt.has("GenericHiding") && { n: 1 }),
	})
	const scriptlets = new Map<string, SiteRules>()
	for (const [site, calls] of list.scriptlets) scriptlets.set(site, { j: calls })
	for (const [site, exempt] of list.pageExceptions)
		if (exempt.has("Document")) scriptlets.set(site, { ...scriptlets.get(site), d: 1 })
	// What every site keeps (`#@#`, under `*`) is hidden nowhere, by a rule for every site or for one.
	const keptEverywhere = (engine: string) =>
		new Set([...(list.shownOn.get("*") ?? []), ...(list.shownOn.get(`${engine}*`) ?? [])])
	const generic = (selectors: ReadonlyArray<string>, engine = "") =>
		selectors
			.filter((selector) => safeSelector(selector) && !keptEverywhere(engine).has(selector))
			.join("\n")
	const hiding = new Map<string, SiteRules>()
	const entry = (site: string) => hiding.get(site) ?? {}
	for (const [site, selectors] of list.hiddenOn) {
		if (site === "*" || site.endsWith(":*")) continue
		const engine = site.includes(":") ? `${site.split(":")[0]}:` : ""
		const kept = keptEverywhere(engine)
		const hidden = selectors.filter((selector) => safeSelector(selector) && !kept.has(selector))
		if (hidden.length > 0) hiding.set(site, { ...entry(site), h: hidden })
	}
	for (const [site, selectors] of list.shownOn)
		if (site !== "*" && !site.endsWith(":*")) hiding.set(site, { ...entry(site), x: selectors })
	for (const [site, selectors] of list.procedural) hiding.set(site, { ...entry(site), q: selectors })
	for (const [site, exempt] of list.pageExceptions) hiding.set(site, { ...entry(site), ...flags(exempt) })
	const table: HidingTable = {
		g: generic(list.hidden),
		c: generic(list.hiddenOn.get("chromium:*") ?? [], "chromium:"),
		w: generic(list.hiddenOn.get("webkit:*") ?? [], "webkit:"),
		i: siteIndex(hiding),
	}
	const helpers = `(${pageHelpers.toString()})()`
	return {
		page:
			list.scriptlets.size === 0
				? ""
				: `(${installScriptlets.toString()})()(${helpers},${JSON.stringify(siteIndex(scriptlets))})`,
		isolated:
			table.g + table.c + table.w === "" && list.hiddenOn.size + list.procedural.size === 0
				? ""
				: `(${installHiding.toString()})()(${helpers},${JSON.stringify(table)})`,
	}
}
