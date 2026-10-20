import type { IpcRendererEvent } from "electron";
import type { DesktopUpdates, UpdateState } from "./updates.ts";

// Sandboxed, so CommonJS: a sandboxed preload cannot be an ES module.
const { contextBridge, ipcRenderer } =
	require("electron") as typeof import("electron");

const updates: DesktopUpdates = {
	getState: () => ipcRenderer.invoke("updates:get-state"),
	onStateChange: (listener) => {
		const forward = (_event: IpcRendererEvent, state: UpdateState) =>
			listener(state);
		ipcRenderer.on("updates:state", forward);
		return () => {
			ipcRenderer.removeListener("updates:state", forward);
		};
	},
	check: () => ipcRenderer.invoke("updates:check"),
	setChannel: (channel) => ipcRenderer.invoke("updates:set-channel", channel),
	restartToInstall: () => ipcRenderer.invoke("updates:restart-to-install"),
	openDownload: () => ipcRenderer.invoke("updates:open-download"),
};

// The shape is frontend/src/features/updates/desktop-bridge.ts's DesktopBridge, whose
// presence alone tells the web app it runs in the desktop app.
contextBridge.exposeInMainWorld("desktop", { updates });
