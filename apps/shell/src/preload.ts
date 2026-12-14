/** BOUNDARY: only trusted UI documents receive this bridge. Payloads are decoded by ShellBridge. */
import { Channel } from "@bark/protocol/channels"
import { contextBridge, ipcRenderer } from "electron"
import type { ProfileId } from "@bark/protocol"
import { privatePartition, profilePartition } from "./engine/electron/partition.ts"

// Keep the extension library's renderer protocol here, including active-tab overrides.
interface Badge {
	title?: string
	text?: string
	color?: string
	iconModified?: number
}
interface Actions {
	activeTabId?: number
	actions: Array<Badge & { id: string; tabs: Record<number, Badge> }>
}
type Listener = (state: Actions) => void
interface Observer {
	listeners: Set<Listener>
	revision: number
	queued: boolean
}
const observers = new Map<string, Observer>()
const refresh = (partition: string, observer: Observer) => {
	observer.revision++
	if (observer.queued) return
	observer.queued = true
	queueMicrotask(() => {
		observer.queued = false
		if (!observer.listeners.size) return
		const revision = observer.revision
		void ipcRenderer
			.invoke("crx-msg-remote", partition, "browserAction.getState")
			.then((state: Actions) => {
				if (revision !== observer.revision) return
				for (const callback of observer.listeners) callback(state)
			})
			.catch(console.warn)
	})
}
const observeAction = (
	profile: ProfileId,
	ephemeral: boolean,
	id: string,
	update: (value: { icon: string; title: string; badge: string; color: string }) => void,
) => {
	const partition = ephemeral ? privatePartition(profile) : profilePartition(profile)
	const observer = observers.get(partition) ?? {
		listeners: new Set<Listener>(),
		revision: 0,
		queued: false,
	}
	const { listeners } = observer
	if (!listeners.size) {
		observers.set(partition, observer)
		void ipcRenderer.invoke("crx-msg-remote", partition, "browserAction.addObserver").catch(console.warn)
	}
	const receive = (state: Actions) => {
		const action = state.actions.find((item) => item.id === id)
		const tabId = state.activeTabId ?? -1
		const local = action?.tabs[tabId]
		const params = new URLSearchParams({
			partition,
			tabId: String(tabId),
			t: String(local?.iconModified ?? action?.iconModified ?? 0),
		})
		update({
			icon: "crx://extension-icon/" + id + "/32/2?" + params.toString(),
			title: local?.title ?? action?.title ?? "",
			badge: local?.text ?? action?.text ?? "",
			color: local?.color ?? action?.color ?? "",
		})
	}
	listeners.add(receive)
	refresh(partition, observer)
	return () => {
		if (!listeners.delete(receive) || listeners.size) return
		observers.delete(partition)
		void ipcRenderer
			.invoke("crx-msg-remote", partition, "browserAction.removeObserver")
			.catch(console.warn)
	}
}
const listen = (channel: string, listener: (payload: unknown) => void) => {
	const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload)
	ipcRenderer.on(channel, handler)
	return () => {
		ipcRenderer.off(channel, handler)
	}
}

// Sandboxed widget frames must never receive either privileged bridge.
if (process.isMainFrame) {
	ipcRenderer.on("browserAction.update", () => {
		for (const [partition, observer] of observers) refresh(partition, observer)
	})
	contextBridge.exposeInMainWorld("browserAction", {
		// BOUNDARY: only the trusted UI document receives this bridge.
		activate: (partition: string, details: unknown) =>
			ipcRenderer.invoke("crx-msg-remote", partition, "browserAction.activate", details),
	})
	contextBridge.exposeInMainWorld("bark", {
		observeAction,
		sync: (request: unknown) => ipcRenderer.send(Channel.sync, request),
		ready: () => ipcRenderer.send(Channel.ready),
		send: (command: unknown) => ipcRenderer.send(Channel.command, command),
		onState: (listener: (state: unknown) => void) => listen(Channel.state, listener),
		onVisitPage: (listener: (value: unknown) => void) => listen(Channel.visitPage, listener),
		onHistory: (listener: (history: unknown) => void) => listen(Channel.history, listener),
	})
}
