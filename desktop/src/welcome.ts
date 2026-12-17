import path from "node:path";
import type { IpcMain, IpcMainInvokeEvent, MessageBoxOptions } from "electron";
import type { OwnedSettings } from "./config-document.ts";
import type { InstallProgress } from "./gurobi.ts";
import type { Preferences } from "./preferences.ts";
import type { ProductTips } from "./product-tips.ts";
import type {
	GurobiInstall,
	SaveResult,
	SettingsView,
} from "./settings-window/bridge.ts";
import type { SettingsController } from "./settings-window/controller.ts";

/** Only `shown` once the welcome has been shown, so the page learns nothing more. */
export type WelcomeView = { readonly shown: true } | WelcomeChoices;

export interface WelcomeChoices {
	readonly shown: false;
	/** Starts `~` when it is in the home folder; for display only, as is `defaultFolder`. */
	readonly folder: string;
	readonly defaultFolder: string;
	/** The environment variable that sets the folder; `chooseFolder` does nothing then. */
	readonly folderFixedBy?: string;
	/** Whether `apply` would change the data folder. */
	readonly folderChanged: boolean;
	readonly gurobi: "ready" | "available" | "unavailable";
	readonly aiClients: boolean;
	readonly aiClientsSaved: boolean;
	/** Unset when the build has no Userpilot token. */
	readonly usageData?: boolean;
	/** Unset while the server is down. */
	readonly mcpUrl?: string;
	/** What `apply` would restart for, as its confirmation lists them. */
	readonly changes: readonly string[];
}

export type WelcomeApply = SaveResult | { readonly outcome: "cancelled" };

/** Without the paths, which stay in the desktop process. */
export type WelcomeGurobiInstall =
	| { readonly outcome: "installed" }
	| Exclude<GurobiInstall, { readonly outcome: "installed" }>;

/** `window.desktop.welcome` in the main window, which the web app's
 * `features/welcome` reads. The page never passes a path or a setting: the desktop
 * process stages each choice, and `apply` saves them once the user confirms. */
export interface DesktopWelcome {
	view(): Promise<WelcomeView>;
	chooseFolder(useDefault?: boolean): Promise<void>;
	addGurobi(): Promise<WelcomeGurobiInstall>;
	cancelGurobi(): Promise<void>;
	onGurobiProgress(
		listener: (progress: InstallProgress, licence?: string) => void,
	): () => void;
	set(choices: { aiClients?: boolean; usageData?: boolean }): Promise<void>;
	apply(): Promise<WelcomeApply>;
	/** Marks the welcome shown, stops its download and drops what was staged. */
	dismiss(): Promise<void>;
}

export interface WelcomeOptions {
	readonly ipc: Pick<IpcMain, "handle">;
	isMainWindow(event: IpcMainInvokeEvent): boolean;
	readonly controller: Pick<
		SettingsController,
		"view" | "save" | "saveNow" | "saveWhenFinished" | "addGurobi"
	>;
	readonly preferences: Pick<Preferences, "welcomeShown">;
	readonly productTips: Pick<ProductTips, "hasToken" | "isOn" | "choose">;
	readonly home: string;
	/** A native message box; resolves the index of the button pressed. */
	ask(options: MessageBoxOptions): Promise<number>;
	chooseFolder(current: string): Promise<string | undefined>;
	chooseLicence(): Promise<string | undefined>;
	sendProgress(progress: InstallProgress, licence?: string): void;
}

interface Staged {
	folder?: string;
	aiClients?: boolean;
	usageData?: boolean;
	gurobi?: { readonly folder: string; readonly licenceFile?: string };
}

/** The main window's IPC for the welcome dialog. Once the welcome has been shown it
 * answers only `view`, so a script in the page cannot use it later. */
export class Welcome {
	readonly #options: WelcomeOptions;
	#staged: Staged = {};
	/** Replaced on Cancel, so it stops only the welcome's download. */
	#abort = new AbortController();
	#applying = false;

	constructor(options: WelcomeOptions) {
		this.#options = options;
		const handle = (
			channel: string,
			handler: (...args: unknown[]) => unknown,
		) =>
			options.ipc.handle(`welcome:${channel}`, (event, ...args) => {
				if (!options.isMainWindow(event)) {
					throw new Error("Only Conductor's main window may use the welcome");
				}
				if (channel !== "view" && options.preferences.welcomeShown) {
					throw new Error("The welcome has been shown");
				}
				return handler(...args);
			});
		handle("view", () => this.#view());
		handle("choose-folder", (useDefault) => this.#chooseFolder(useDefault));
		handle("add-gurobi", () => this.#addGurobi());
		handle("cancel-gurobi", () => this.#cancelGurobi());
		handle("set", (choices) => {
			const { aiClients, usageData } = (choices ?? {}) as Record<
				string,
				unknown
			>;
			if (typeof aiClients === "boolean") {
				this.#staged.aiClients = aiClients;
			}
			if (typeof usageData === "boolean") {
				this.#staged.usageData = usageData;
			}
		});
		handle("apply", () => this.#apply());
		handle("dismiss", () => {
			this.#cancelGurobi();
			options.preferences.welcomeShown = true;
			this.#staged = {};
		});
	}

	async #view(): Promise<WelcomeView> {
		if (this.#options.preferences.welcomeShown) {
			return { shown: true };
		}
		const view = await this.#options.controller.view();
		if (this.#options.preferences.welcomeShown) {
			return { shown: true };
		}
		const { storage, settings, gurobi } = view;
		const changes = this.#changes(view);
		return {
			shown: false,
			folder: this.#display(this.#staged.folder ?? storage.folder),
			defaultFolder: this.#display(storage.defaultFolder),
			...(storage.fixedBy === undefined
				? {}
				: { folderFixedBy: storage.fixedBy }),
			folderChanged: changes.settings["storage.root_path"] !== undefined,
			gurobi:
				this.#staged.gurobi !== undefined ||
				gurobi.kind === "hand-set" ||
				(gurobi.kind !== "unavailable" &&
					(gurobi.offered === "yes" || gurobi.offered === "pending"))
					? "ready"
					: gurobi.kind === "unavailable"
						? "unavailable"
						: "available",
			aiClients: this.#staged.aiClients ?? settings["mcp.enabled"],
			aiClientsSaved: settings["mcp.enabled"],
			...(this.#options.productTips.hasToken
				? {
						usageData: this.#staged.usageData ?? this.#options.productTips.isOn,
					}
				: {}),
			...(view.mcpUrl === undefined ? {} : { mcpUrl: view.mcpUrl }),
			changes: changes.labels,
		};
	}

	async #chooseFolder(useDefault: unknown): Promise<void> {
		const { storage } = await this.#options.controller.view();
		if (
			this.#options.preferences.welcomeShown ||
			storage.fixedBy !== undefined
		) {
			return;
		}
		const chosen =
			useDefault === true
				? storage.defaultFolder
				: await this.#options.chooseFolder(
						this.#staged.folder ?? storage.folder,
					);
		if (chosen !== undefined && !this.#options.preferences.welcomeShown) {
			this.#staged.folder = path.resolve(chosen);
		}
	}

	#cancelGurobi(): void {
		this.#abort.abort();
		this.#abort = new AbortController();
	}

	async #addGurobi(): Promise<WelcomeGurobiInstall> {
		let licence: string | undefined;
		const { signal } = this.#abort;
		const result = await this.#options.controller.addGurobi(
			{
				ask: this.#options.ask,
				chooseLicence: async () => {
					licence = await this.#options.chooseLicence();
					return licence;
				},
				onProgress: (progress) =>
					this.#options.sendProgress(
						progress,
						licence === undefined ? undefined : this.#displayFile(licence),
					),
			},
			signal,
		);
		if (result.outcome !== "installed") {
			return result;
		}
		// Publishing cannot be stopped, so an install can finish after Cancel.
		if (signal.aborted || this.#options.preferences.welcomeShown) {
			return { outcome: "cancelled" };
		}
		this.#staged.gurobi = {
			folder: result.folder,
			...(result.licenceFile === undefined
				? {}
				: { licenceFile: result.licenceFile }),
		};
		return { outcome: "installed" };
	}

	async #apply(): Promise<WelcomeApply> {
		if (this.#applying) {
			return { outcome: "cancelled" };
		}
		this.#applying = true;
		try {
			return await this.#confirmAndSave();
		} finally {
			this.#applying = false;
		}
	}

	async #confirmAndSave(): Promise<WelcomeApply> {
		const { controller, ask, preferences } = this.#options;
		const { settings, labels } = this.#changes(await controller.view());
		if (labels.length === 0) {
			try {
				preferences.welcomeShown = true;
				this.#chooseUsageData();
				this.#staged = {};
			} catch (error) {
				try {
					preferences.welcomeShown = false;
				} catch {}
				throw error;
			}
			return { outcome: "applied" };
		}
		const restart = await ask({
			type: "question",
			message: "Restart Conductor to use these settings?",
			detail: labels.join("\n"),
			buttons: ["Cancel", "Restart"],
			defaultId: 1,
			cancelId: 0,
		});
		if (restart !== 1 || preferences.welcomeShown) {
			return { outcome: "cancelled" };
		}
		let result: WelcomeApply;
		let replaced: boolean;
		// Before the save, because the backend reads the choice as the restart launches it.
		const usageBefore = this.#chooseUsageData();
		const putUsageBack = () => {
			if (usageBefore !== undefined) {
				try {
					this.#options.productTips.choose(usageBefore);
				} catch {}
			}
		};
		try {
			preferences.welcomeShown = true;
			({ result, replaced } = await this.#save(settings));
		} catch (error) {
			try {
				// Resets in memory even when the file cannot be written.
				preferences.welcomeShown = false;
			} catch {}
			putUsageBack();
			throw error;
		}
		if (
			result.outcome === "applied" ||
			result.outcome === "waiting" ||
			result.outcome === "stopped"
		) {
			this.#staged = {};
		} else {
			putUsageBack();
			try {
				preferences.welcomeShown = false;
			} catch {}
		}
		// A replaced page cannot show it; one still on W5 shows it there.
		if (replaced && "message" in result) {
			await ask({
				type: "warning",
				message: "Conductor could not apply the settings",
				detail: result.message,
			});
		}
		return result;
	}

	/** Answers the choice as it was, for a failed apply to put back. The backend reads the
	 * choice from its environment as it launches, so an apply that restarts it must
	 * commit the choice first. */
	#chooseUsageData(): boolean | undefined {
		const { usageData } = this.#staged;
		if (usageData === undefined) {
			return undefined;
		}
		const before = this.#options.productTips.isOn;
		try {
			this.#options.productTips.choose(usageData);
		} catch (error) {
			// Taken in memory before the write failed, so it goes back as `welcomeShown` does.
			try {
				this.#options.productTips.choose(before);
			} catch {}
			throw error;
		}
		return before === usageData ? undefined : before;
	}

	/** `replaced` is whether "Applying settings…" has replaced the page. Only Apply when
	 * they finish leaves it, as every other save that gets as far as writing restarts. */
	async #save(
		settings: Partial<OwnedSettings>,
	): Promise<{ result: WelcomeApply; replaced: boolean }> {
		const { controller, ask } = this.#options;
		const result = await controller.save(settings);
		if (
			result.outcome === "runs in progress" ||
			result.outcome === "runs unknown"
		) {
			const when = await ask({
				type: "warning",
				message:
					result.outcome === "runs unknown"
						? "Conductor cannot tell whether solves are running"
						: result.count === 1
							? "1 solve is running"
							: `${result.count} solves are running`,
				detail:
					"If you restart now, they start again from their last checkpoint.",
				buttons: ["Cancel", "Apply when they finish", "Restart now"],
				defaultId: 1,
				cancelId: 0,
			});
			return when === 2
				? { result: await controller.saveNow(settings), replaced: true }
				: when === 1
					? {
							result: await controller.saveWhenFinished(settings),
							replaced: false,
						}
					: { result: { outcome: "cancelled" }, replaced: false };
		}
		return { result, replaced: true };
	}

	#changes({ settings, storage }: SettingsView): {
		settings: Partial<OwnedSettings>;
		labels: string[];
	} {
		const changed: Partial<Record<keyof OwnedSettings, unknown>> = {};
		const labels: string[] = [];
		const { folder, gurobi, aiClients, usageData } = this.#staged;
		if (folder !== undefined && folder !== storage.folder) {
			changed["storage.root_path"] = folder;
			labels.push(`Data folder: ${this.#display(folder)}`);
		}
		if (gurobi !== undefined) {
			changed["gurobi.package_path"] = gurobi.folder;
			changed["gurobi.licence_file"] = gurobi.licenceFile;
			labels.push("Gurobi: added");
		}
		if (aiClients !== undefined && aiClients !== settings["mcp.enabled"]) {
			changed["mcp.enabled"] = aiClients;
			labels.push(`AI agents: ${aiClients ? "on" : "off"}`);
		}
		// No owned key carries it: the backend reads the choice from its environment, so
		// the label is here to make the restart that applies it one the user agrees to.
		if (
			this.#options.productTips.hasToken &&
			usageData !== undefined &&
			usageData !== this.#options.productTips.isOn
		) {
			labels.push(`Usage data: ${usageData ? "on" : "off"}`);
		}
		return { settings: changed as Partial<OwnedSettings>, labels };
	}

	/** Its name alone when it is outside the home folder. */
	#displayFile(file: string): string {
		const shown = this.#display(file);
		return path.isAbsolute(shown) ? path.basename(file) : shown;
	}

	#display(folder: string): string {
		const relative = path.relative(this.#options.home, folder);
		return relative === "" ||
			relative.startsWith("..") ||
			path.isAbsolute(relative)
			? folder
			: path.join("~", relative);
	}
}
