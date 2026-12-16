/** An empty profile and a shell that records commands for Effect UI tests. */
import {
	type BrowserState,
	type History,
	DEFAULT_PROFILE_ID,
	DEFAULT_THEME_ID,
	PRESET_THEMES,
	type ShellCommand,
	type SyncRequest,
} from "@bark/protocol"
import { Html } from "@effect/ui/html"
import { Context, Effect, Layer, PubSub, Stream } from "effect"
import { ShellBridge } from "./ShellBridge.ts"

export const testBrowser: BrowserState = {
	profiles: [
		{
			id: DEFAULT_PROFILE_ID,
			name: "Personal",
			themeId: DEFAULT_THEME_ID,
			icon: { _tag: "Glyph", name: "home" },
			tabs: [],
			activeTabId: null,
			private: false,
		},
	],
	activeProfileId: DEFAULT_PROFILE_ID,
	tabs: [],
	activeTabId: null,
	extensions: [],
	extensionInstall: null,
	sidebarVisible: true,
	sidebarWidth: 260,
	addressBar: "TopBar",
	overlay: null,
	site: null,
	prompt: null,
	signIn: null,
	arcImport: null,
	chromiumImport: null,
	themes: PRESET_THEMES,
	themeId: DEFAULT_THEME_ID,
	appearance: "Light",
	downloads: [],
	groups: [],
	mods: [],
	liveFolders: [],
	archive: { after: "12Hours", tabs: [] },
	closedTabs: 0,
	folders: [],
	renamingFolder: null,
	renamingTab: null,
	splits: [],
	agent: { enabled: true, clients: 0, driving: [] },
	nowPlaying: [],
	peek: null,
	sidePanel: null,
	menu: null,
	littleArcs: [],
	defaultBrowser: true,
	defaultBrowserRoute: "Direct",
	usageSharing: true,
	usageAsked: true,
	update: { version: "1.0.0", status: { _tag: "Idle" }, manual: false },
	toast: null,
	platform: "darwin",
	revealLabel: "Show in Finder",
	windowButtons: "System",
	windowOpacity: 1,
	windowTranslucency: "Live",
	confirmQuit: true,
	memorySaver: "Balanced",
	betaUpdates: false,
	searchEngine: { _tag: "Google" },
	appIcon: "Default",
}

export const TestHtmlHost = Layer.succeed(
	Html.Host,
	Html.Host.of({
		focus: () => undefined,
		blur: () => undefined,
		scrollIntoView: () => undefined,
		measure: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }),
		select: () => undefined,
		requestSubmit: () => false,
		showPicker: () => false,
	}),
)

/** One document per test. State replays to new subscribers, history arrives only while listening. */
export class TestShell extends Context.Service<TestShell>()("test/Shell", {
	make: (recorded?: Array<ShellCommand>) =>
		Effect.gen(function* () {
			const sent = recorded ?? []
			const operations: Array<SyncRequest["_tag"]> = []
			const states = yield* PubSub.unbounded<BrowserState>({ replay: 1 })
			const histories = yield* PubSub.unbounded<History>()
			const sendNow = (command: ShellCommand) => {
				sent.push(command)
			}
			return {
				sent,
				operations,
				state: (state: BrowserState) => PubSub.publish(states, state),
				history: (history: History) => PubSub.publish(histories, history),
				bridge: ShellBridge.of({
					states: Stream.fromPubSub(states),
					histories: Stream.fromPubSub(histories),
					visitPages: Stream.never,
					// Never retain passphrases in a test log.
					sync: (request) => {
						operations.push(request._tag)
					},
					send: (command) => Effect.sync(() => sendNow(command)),
					sendNow,
				}),
			}
		}),
}) {
	static readonly layer = (sent?: Array<ShellCommand>) => Layer.effect(this, this.make(sent))
}

export const testShell = (sent?: Array<ShellCommand>) =>
	Layer.effect(
		ShellBridge,
		TestShell.useSync((shell) => shell.bridge),
	).pipe(Layer.provideMerge(TestShell.layer(sent)))
