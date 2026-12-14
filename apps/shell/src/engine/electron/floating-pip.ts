/**
 * Keeps Chromium's Picture in Picture player over other apps' full-screen Spaces, which Electron has no
 * API for: a small addon (`native/floating-pip.mm`, built next to `main.js`) catches the player's
 * window and makes it a panel macOS allows there. Without the addon, or off macOS, the player still
 * floats over ordinary windows, as Chromium has it.
 */
import { Effect } from "effect"
import { join } from "node:path"

const ADDON = join(import.meta.dirname, "floating-pip.node")

interface AppKitAddon {
	exports: { controlDown?: () => boolean }
}

const addon: AppKitAddon = { exports: {} }
/** Only sampled during a Control-Tab gesture. Older or absent addons use Chromium keyUp. */
export const controlDown = () => addon.exports.controlDown?.()

export const floatPictureInPicture: Effect.Effect<void> =
	process.platform === "darwin"
		? Effect.try(() => process.dlopen(addon, ADDON)).pipe(
				Effect.tapCause((cause) =>
					Effect.logWarning(
						"Picture in Picture stays off full-screen apps: the addon did not load",
						cause,
					),
				),
				Effect.ignore,
			)
		: Effect.void
