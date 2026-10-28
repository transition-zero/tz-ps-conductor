import type { SettingsBridge } from "./bridge.ts";

// Sandboxed, so CommonJS: a sandboxed preload cannot be an ES module.
const { contextBridge, ipcRenderer } =
	require("electron") as typeof import("electron");

const settings: SettingsBridge = {
	view: () => ipcRenderer.invoke("settings:view"),
	check: (changes) => ipcRenderer.invoke("settings:check", changes),
	save: (changes, restartNow) =>
		ipcRenderer.invoke("settings:save", changes, restartNow),
	openFile: () => ipcRenderer.invoke("settings:open-file"),
};

contextBridge.exposeInMainWorld("settings", settings);
