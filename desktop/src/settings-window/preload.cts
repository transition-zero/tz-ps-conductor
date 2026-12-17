import type { SettingsBridge } from "./bridge.ts";

// Sandboxed, so CommonJS: a sandboxed preload cannot be an ES module.
const { contextBridge, ipcRenderer } =
	require("electron") as typeof import("electron");

const settings: SettingsBridge = {
	view: () => ipcRenderer.invoke("settings:view"),
	setProductTips: (on) => ipcRenderer.invoke("settings:set-product-tips", on),
	stageProductTips: (on) =>
		ipcRenderer.invoke("settings:stage-product-tips", on),
	check: (changes) => ipcRenderer.invoke("settings:check", changes),
	save: (changes) => ipcRenderer.invoke("settings:save", changes),
	saveNow: (changes) => ipcRenderer.invoke("settings:save-now", changes),
	saveWhenFinished: (changes) =>
		ipcRenderer.invoke("settings:save-when-finished", changes),
	onPending: (listener) => {
		ipcRenderer.on("settings:pending", (_event, pending, result) =>
			listener(pending, result),
		);
	},
	openFile: () => ipcRenderer.invoke("settings:open-file"),
	chooseFolder: (current) =>
		ipcRenderer.invoke("settings:choose-folder", current),
	chooseProgram: (current) =>
		ipcRenderer.invoke("settings:choose-program", current),
	chooseLicence: (current) =>
		ipcRenderer.invoke("settings:choose-licence", current),
	addGurobi: () => ipcRenderer.invoke("settings:add-gurobi"),
	updateGurobi: () => ipcRenderer.invoke("settings:update-gurobi"),
	cancelGurobi: () => ipcRenderer.invoke("settings:cancel-gurobi"),
	onGurobiProgress: (listener) => {
		ipcRenderer.on("settings:gurobi-progress", (_event, progress) =>
			listener(progress),
		);
	},
	showFolder: (folder) => ipcRenderer.invoke("settings:show-folder", folder),
	openLogs: () => ipcRenderer.invoke("settings:open-logs"),
};

contextBridge.exposeInMainWorld("settings", settings);
