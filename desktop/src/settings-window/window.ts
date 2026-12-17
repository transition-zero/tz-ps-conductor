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
import type { InstallProgress } from "../gurobi.ts";
import type { ProductTips } from "../product-tips.ts";
import type { Pending, SaveResult } from "./bridge.ts";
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

/** The outcomes that leave the backend starting on the staged choice, or starting on it
 * once the solves finish. */
const KEPT_BY: ReadonlySet<SaveResult["outcome"]> = new Set([
	"applied",
	"waiting",
	"stopped",
]);

/** The one Settings window. Its IPC answers only its own page. */
export class SettingsWindow {
	readonly #icon: string | undefined;
	#window: BrowserWindow | undefined;
	/** Replaced on Cancel, so it stops only this window's downloads. */
	#abort = new AbortController();

	constructor(
		controller: SettingsController,
		productTips: Pick<
			ProductTips,
			"isOn" | "choose" | "stageForLaunch" | "dropStagedForLaunch"
		>,
		canSendUsageEvents: boolean,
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
				canSendUsageEvents,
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
		let stagedTips: boolean | undefined;
		ipcMain.handle(
			"settings:stage-product-tips",
			fromPage((on) => {
				if (typeof on === "boolean") {
					stagedTips = on;
					productTips.stageForLaunch(on);
				}
			}),
		);
		// The restart the save runs is what gives the backend the staged choice, so a save
		// that does not restart must leave the saved choice as it was.
		const keepStagedTips = (result: SaveResult): SaveResult => {
			if (stagedTips === undefined) {
				return result;
			}
			if (KEPT_BY.has(result.outcome)) {
				productTips.choose(stagedTips);
			} else {
				productTips.dropStagedForLaunch();
			}
			stagedTips = undefined;
			return result;
		};
		ipcMain.handle(
			"settings:check",
			fromPage((changes) =>
				controller.check(changes as Partial<OwnedSettings>),
			),
		);
		ipcMain.handle(
			"settings:save",
			fromPage(async (changes) =>
				keepStagedTips(
					await controller.save(changes as Partial<OwnedSettings>),
				),
			),
		);
		ipcMain.handle(
			"settings:save-now",
			fromPage(async (changes) =>
				keepStagedTips(
					await controller.saveNow(changes as Partial<OwnedSettings>),
				),
			),
		);
		ipcMain.handle(
			"settings:save-when-finished",
			fromPage(async (changes) =>
				keepStagedTips(
					await controller.saveWhenFinished(changes as Partial<OwnedSettings>),
				),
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
			fromPage(() => {
				const shown = this.#window;
				return controller.addGurobi(
					{
						ask: (options) => this.#ask(options),
						chooseLicence: async () => {
							const chosen = await this.#choose(["openFile"], undefined);
							return shown?.isDestroyed() ? undefined : chosen;
						},
						onProgress: (progress) => sendProgress(shown, progress),
					},
					this.#abort.signal,
				);
			}),
		);
		ipcMain.handle(
			"settings:update-gurobi",
			fromPage(() => {
				const shown = this.#window;
				return controller.updateGurobi(
					(progress) => sendProgress(shown, progress),
					this.#abort.signal,
				);
			}),
		);
		ipcMain.handle(
			"settings:cancel-gurobi",
			fromPage(() => this.#cancelGurobi()),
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

	#cancelGurobi(): void {
		this.#abort.abort();
		this.#abort = new AbortController();
	}

	async #ask(options: MessageBoxOptions): Promise<number> {
		const shown = this.#window;
		const { response } =
			shown === undefined
				? await dialog.showMessageBox(options)
				: await dialog.showMessageBox(shown, options);
		return response;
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
			this.#cancelGurobi();
		});
		this.#window = created;
		void created.loadFile(PAGE);
	}
}

function sendProgress(
	shown: BrowserWindow | undefined,
	progress: InstallProgress,
): void {
	if (shown !== undefined && !shown.isDestroyed()) {
		shown.webContents.send("settings:gurobi-progress", progress);
	}
}
