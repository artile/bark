import type { Html } from "@effect/ui/html"
import { Icon } from "./Icon.ts"
import { shortcutKeys, shortcutText } from "./keys.ts"

export const SheetClose = <M>(h: Html.H<M>, message: M) =>
	h.button
		.class("sheet-close")
		.attrs({ "aria-label": "Close", title: "Close (Esc)" })
		.on("click", message)
		.children(Icon(h, "close"))

export const Shortcut = <M>(h: Html.H<M>, shortcut: string | undefined, mac: boolean) =>
	shortcut !== undefined &&
	h.span
		.class("palette-keys")
		.attr("aria-label", shortcutText(shortcut, mac))
		.children(shortcutKeys(shortcut, mac).map((key) => h.kbd.children(key)))

/** The choice an arrow key moves to from `selected`, round from the last to the first and back. */
export const steppedChoice = <A extends string>(choices: ReadonlyArray<A>, selected: A, key: string) => {
	const step =
		key === "ArrowRight" || key === "ArrowDown" ? 1 : key === "ArrowLeft" || key === "ArrowUp" ? -1 : 0
	if (step === 0) return undefined
	const at = choices.indexOf(selected)
	return choices[(at + step + choices.length) % choices.length]
}

/** One Tab stop per group. The shell's selected value owns both the check and keyboard focus. */
export const RadioButton = <M, A extends string>(
	h: Html.H<M>,
	values: ReadonlyArray<A>,
	value: A,
	selected: A,
	message: (value: A) => M,
) =>
	h.button
		.attrs({
			role: "radio",
			"aria-checked": String(value === selected),
			tabindex: value === selected ? "0" : "-1",
		})
		.on("click", message(value))
		.on(
			"keydown",
			({ key }) => {
				const next = steppedChoice(values, selected, key)
				return next === undefined ? undefined : message(next)
			},
			{ preventDefault: true },
		)
