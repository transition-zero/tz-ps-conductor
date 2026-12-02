import path from "node:path";
import { pathToFileURL } from "node:url";
import {
	BrowserWindow,
	dialog,
	type IpcMainInvokeEvent,
	ipcMain,
	type MessageBoxOptions,
	type OpenDialogOptions,
	shell,
} from "electron";
import type { OwnedSettings } from "../config-document.ts";
import type { InstallProgress, InstallResult } from "../gurobi.ts";
import type { ProductTips } from "../product-tips.ts";
import type { GurobiInstall, Pending, SaveResult } from "./bridge.ts";
import type { SettingsController } from "./controller.ts";

const PAGE = path.join(import.meta.dirname, "index.html");
const PAGE_URL = pathToFileURL(PAGE).href;

export function isSettingsPage(url: string): boolean {
	try {
		const page = new URL(url);
		page.search = "";
		page.hash = "";
		return page.href === PAGE_URL;
	} catch {
		return false;
	}
}

/** The one Settings window. Its IPC answers only its own page. */
export class SettingsWindow {
	readonly #icon: string | undefined;
	#window: BrowserWindow | undefined;
	#installing: AbortController | undefined;

	constructor(
		controller: SettingsController,
		productTips: Pick<ProductTips, "isOn" | "choose">,
		logDirectory: () => string,
		icon?: string,
	) {
		this.#icon = icon;
		const fromPage =
			<T>(handler: (...args: unknown[]) => T) =>
			(event: IpcMainInvokeEvent, ...args: unknown[]): T => {
				if (!isSettingsPage(event.senderFrame?.url ?? "")) {
					throw new Error("Only the settings page may change the settings");
				}
				return handler(...args);
			};
		ipcMain.handle(
			"settings:view",
			fromPage(async () => ({
				...(await controller.view()),
				productTips: productTips.isOn,
			})),
		);
		ipcMain.handle(
			"settings:set-product-tips",
			fromPage((on) => {
				if (typeof on === "boolean") {
					productTips.choose(on);
				}
			}),
		);
		ipcMain.handle(
			"settings:check",
			fromPage((changes) =>
				controller.check(changes as Partial<OwnedSettings>),
			),
		);
		ipcMain.handle(
			"settings:save",
			fromPage((changes) => controller.save(changes as Partial<OwnedSettings>)),
		);
		ipcMain.handle(
			"settings:save-now",
			fromPage((changes) =>
				controller.saveNow(changes as Partial<OwnedSettings>),
			),
		);
		ipcMain.handle(
			"settings:save-when-finished",
			fromPage((changes) =>
				controller.saveWhenFinished(changes as Partial<OwnedSettings>),
			),
		);
		ipcMain.handle(
			"settings:open-file",
			fromPage(async () => {
				const { access } = await controller.view();
				if (access.kind !== "inline") {
					await shell.openPath(access.path);
				}
			}),
		);
		ipcMain.handle(
			"settings:choose-folder",
			fromPage((current) =>
				this.#choose(["openDirectory", "createDirectory"], current),
			),
		);
		ipcMain.handle(
			"settings:choose-program",
			fromPage((current) => this.#choose(["openFile"], current)),
		);
		ipcMain.handle(
			"settings:choose-licence",
			fromPage((current) => this.#choose(["openFile"], current)),
		);
		ipcMain.handle(
			"settings:add-gurobi",
			fromPage(() => this.#addGurobi(controller)),
		);
		ipcMain.handle(
			"settings:update-gurobi",
			fromPage(() =>
				this.#installGurobi((progress, signal) =>
					controller.updateGurobi(progress, signal),
				),
			),
		);
		ipcMain.handle(
			"settings:cancel-gurobi",
			fromPage(() => {
				this.#installing?.abort();
			}),
		);
		ipcMain.handle(
			"settings:open-logs",
			fromPage(async () => {
				await shell.openPath(logDirectory());
			}),
		);
		ipcMain.handle(
			"settings:show-folder",
			fromPage((folder) => {
				if (typeof folder === "string") {
					shell.showItemInFolder(folder);
				}
			}),
		);
	}

	async #choose(
		properties: OpenDialogOptions["properties"],
		current: unknown,
	): Promise<string | undefined> {
		const options: OpenDialogOptions = {
			properties,
			...(typeof current === "string" && current !== ""
				? { defaultPath: current }
				: {}),
		};
		const shown = this.#window;
		const { canceled, filePaths } =
			shown === undefined
				? await dialog.showOpenDialog(options)
				: await dialog.showOpenDialog(shown, options);
		return canceled ? undefined : filePaths[0];
	}

	async #addGurobi(controller: SettingsController): Promise<GurobiInstall> {
		const terms = controller.gurobiTerms();
		if (terms === undefined) {
			return {
				outcome: "refused",
				message: "Gurobi cannot be added on this computer",
			};
		}
		const options: MessageBoxOptions = {
			type: "question",
			message: "Add Gurobi?",
			detail: terms,
			buttons: ["Cancel", "Choose licence file…"],
			defaultId: 1,
			cancelId: 0,
		};
		const shown = this.#window;
		const { response } =
			shown === undefined
				? await dialog.showMessageBox(options)
				: await dialog.showMessageBox(shown, options);
		if (response !== 1) {
			return { outcome: "cancelled" };
		}
		const licenceFile = await this.#choose(["openFile"], undefined);
		if (licenceFile === undefined || shown?.isDestroyed()) {
			return { outcome: "cancelled" };
		}
		const refusal = controller.gurobiLicenceError(licenceFile);
		if (refusal !== undefined) {
			return { outcome: "refused", message: refusal };
		}
		const result = await this.#installGurobi((progress, signal) =>
			controller.installGurobi(progress, signal),
		);
		return result.outcome === "installed" ? { ...result, licenceFile } : result;
	}

	async #installGurobi(
		run: (
			onProgress: (progress: InstallProgress) => void,
			signal: AbortSignal,
		) => Promise<InstallResult>,
	): Promise<GurobiInstall> {
		if (this.#installing !== undefined) {
			return {
				outcome: "refused",
				message: "Gurobi is already being installed",
			};
		}
		const abort = new AbortController();
		this.#installing = abort;
		const target = this.#window;
		try {
			return await run((progress) => {
				if (target !== undefined && !target.isDestroyed()) {
					target.webContents.send("settings:gurobi-progress", progress);
				}
			}, abort.signal);
		} finally {
			this.#installing = undefined;
		}
	}

	/** False when the window is not open. */
	showPending(pending: Pending | undefined, result?: SaveResult): boolean {
		const shown = this.#window;
		if (shown === undefined) {
			return false;
		}
		shown.webContents.send("settings:pending", pending, result);
		return true;
	}

	/** Opens the window, or brings forward the one already open. */
	open(): void {
		const shown = this.#window;
		if (shown !== undefined) {
			if (shown.isMinimized()) {
				shown.restore();
			}
			shown.show();
			shown.focus();
			return;
		}
		const created = new BrowserWindow({
			title: "Settings",
			width: 640,
			height: 440,
			minWidth: 520,
			minHeight: 360,
			show: false,
			fullscreenable: false,
			...(this.#icon === undefined ? {} : { icon: this.#icon }),
			webPreferences: {
				preload: path.join(import.meta.dirname, "preload.cjs"),
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
			},
		});
		created.once("ready-to-show", () => created.show());
		created.on("closed", () => {
			this.#window = undefined;
			this.#installing?.abort();
		});
		this.#window = created;
		void created.loadFile(PAGE);
	}
}
