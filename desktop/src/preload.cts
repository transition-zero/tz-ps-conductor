import type { IpcRendererEvent } from "electron";
import type { InstallProgress } from "./gurobi.ts";
import type { DesktopNotifications, Notice } from "./notifications.ts";
import type { DesktopProductTips } from "./product-tips.ts";
import type { DesktopUpdates, UpdateState } from "./updates.ts";
import type { DesktopWelcome } from "./welcome.ts";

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

const productTips: DesktopProductTips = {
	token: () => ipcRenderer.invoke("product-tips:token"),
	onTokenChange: (listener) => {
		const forward = (_event: IpcRendererEvent, token: string | undefined) =>
			listener(token);
		ipcRenderer.on("product-tips:token", forward);
		return () => {
			ipcRenderer.removeListener("product-tips:token", forward);
		};
	},
	stop: () => ipcRenderer.invoke("product-tips:stop"),
	takeStartFailure: () => ipcRenderer.invoke("product-tips:take-start-failure"),
};

const welcome: DesktopWelcome = {
	view: () => ipcRenderer.invoke("welcome:view"),
	chooseFolder: (useDefault) =>
		ipcRenderer.invoke("welcome:choose-folder", useDefault),
	addGurobi: () => ipcRenderer.invoke("welcome:add-gurobi"),
	cancelGurobi: () => ipcRenderer.invoke("welcome:cancel-gurobi"),
	onGurobiProgress: (listener) => {
		const forward = (
			_event: IpcRendererEvent,
			progress: InstallProgress,
			licenceFile?: string,
		) => listener(progress, licenceFile);
		ipcRenderer.on("welcome:gurobi-progress", forward);
		return () => {
			ipcRenderer.removeListener("welcome:gurobi-progress", forward);
		};
	},
	set: (choices) => ipcRenderer.invoke("welcome:set", choices),
	apply: () => ipcRenderer.invoke("welcome:apply"),
	dismiss: () => ipcRenderer.invoke("welcome:dismiss"),
};

const notifications: DesktopNotifications = {
	show: (notice) => ipcRenderer.invoke("notifications:show", notice),
	onOpen: (listener) => {
		const forward = (_event: IpcRendererEvent, run: Notice["run"]) =>
			listener(run);
		ipcRenderer.on("notifications:open", forward);
		return () => {
			ipcRenderer.removeListener("notifications:open", forward);
		};
	},
};

// Its presence alone tells the web app it runs in the desktop app.
contextBridge.exposeInMainWorld("desktop", {
	updates,
	productTips,
	welcome,
	notifications,
});
