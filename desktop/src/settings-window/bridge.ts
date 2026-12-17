import type { Machine, OwnedKey, OwnedSettings } from "../config-document.ts";
import type { InstallProgress } from "../gurobi.ts";

export type SettingsErrors = Partial<Record<OwnedKey, string>>;

export type SettingsAccess =
	| { readonly kind: "file"; readonly path: string }
	| { readonly kind: "inline"; readonly error?: string }
	| {
			readonly kind: "unreadable";
			readonly path: string;
			readonly error: string;
	  };

export type FileManager = "Finder" | "Explorer" | "Files";

/** Folders are absolute, `~` expanded. */
export interface StorageView {
	/** The folder the backend uses. */
	readonly folder: string;
	readonly defaultFolder: string;
	/** The variable that sets the folder, which then cannot be changed here. */
	readonly fixedBy?: string;
	/** Whether the backend finds a git with no `storage.warehouse_settings.git_path`. */
	readonly gitFound: boolean;
}

/** Settings already in the file, whose restart waits for the solves to finish. */
export type Pending =
	| { readonly waitingFor: "runs"; readonly count: number }
	| { readonly waitingFor: "backend" };

/** Whether the running server accepts Gurobi as a solver. `unreachable` while it does
 * not answer; `pending` while a saved Gurobi change waits for its restart. */
export type GurobiOffer = "yes" | "no" | "unreachable" | "pending";

/** `licenceFound` is whether the file the document names exists now. */
export type GurobiView =
	| { readonly kind: "unavailable" }
	/** In the solvers folder, which Conductor installs into, or not added yet. A folder
	 * the document names that no longer exists has no `installedVersion`. */
	| {
			readonly kind: "managed";
			readonly pinnedVersion: string;
			readonly installedVersion: string | undefined;
			readonly offered: GurobiOffer;
			readonly licenceFound: boolean;
			/** A saved change waits for its restart, so nothing may be installed yet. */
			readonly applyFirst?: true;
	  }
	/** Set by hand to a folder Conductor did not install. */
	| {
			readonly kind: "hand-set";
			readonly offered: GurobiOffer;
			readonly licenceFound: boolean;
	  };

export type GurobiInstall =
	| {
			readonly outcome: "installed";
			readonly folder: string;
			/** Set when the user chose it in the same step. */
			readonly licenceFile?: string;
	  }
	| { readonly outcome: "cancelled" }
	| { readonly outcome: "refused"; readonly message: string };

export interface SettingsView {
	readonly access: SettingsAccess;
	/** As the document holds them, unchecked; `check` checks them. */
	readonly settings: OwnedSettings;
	readonly machine: Machine;
	readonly storage: StorageView;
	readonly fileManager: FileManager;
	readonly gurobi: GurobiView;
	readonly pending?: Pending;
	/** Unset while the backend is not running. */
	readonly mcpUrl?: string;
	/** Whether the running backend serves MCP at `mcpUrl`. */
	readonly mcpServed?: boolean;
	/** Whether the running backend's MCP server has delete_network. */
	readonly mcpAllowsDeletes?: boolean;
}

export interface SettingsCheck {
	readonly errors: SettingsErrors;
	/** `undefined` when a solve has no limit. */
	readonly solveBytes: number | undefined;
	/** The solves together may use more than 80% of the memory. */
	readonly overcommitted: boolean;
}

export type SaveResult =
	| { readonly outcome: "applied" }
	| { readonly outcome: "runs in progress"; readonly count: number }
	/** The runs could not be counted, so some may be running. */
	| { readonly outcome: "runs unknown" }
	| { readonly outcome: "invalid"; readonly errors: SettingsErrors }
	| { readonly outcome: "read-only" }
	/** Not applied; `message` is a sentence that says why, and what Conductor did. */
	| {
			readonly outcome: "rolled back" | "not written" | "not restored";
			readonly message: string;
	  }
	/** A Gurobi download is running, and its keys would be left out of the save. */
	| { readonly outcome: "installing" }
	| { readonly outcome: "stopped" }
	| { readonly outcome: "waiting"; readonly pending: Pending };

/** `result` is set once the pending restart has happened, and `pending` is then unset. */
export type PendingListener = (
	pending: Pending | undefined,
	result?: SaveResult,
) => void;

/** `window.settings` on the settings page. A change set holds only the keys the user
 * changed; a key present as `undefined` removes it from the document. */
export interface SettingsBridge {
	/** `productTips` is a desktop preference, outside the config document.
	 * `canSendUsageEvents` is whether the backend sends MCP usage events of its own while
	 * `productTips` is on, which needs a token this build or the shell carries. */
	view(): Promise<
		SettingsView & {
			readonly productTips: boolean;
			readonly canSendUsageEvents: boolean;
		}
	>;
	/** Takes effect at once, for a choice no backend launch reads. */
	setProductTips(on: boolean): Promise<void>;
	/** Hands the choice to the next backend launch, which a save then restarts. The save
	 * keeps the choice, or drops it when it does not restart, so the page and the backend
	 * never hold different choices. */
	stageProductTips(on: boolean): Promise<void>;
	check(changes: Partial<OwnedSettings>): Promise<SettingsCheck>;
	/** Asks first while solves are queued or running. */
	save(changes: Partial<OwnedSettings>): Promise<SaveResult>;
	saveNow(changes: Partial<OwnedSettings>): Promise<SaveResult>;
	/** Writes the file now, and restarts once no solve is queued or running. */
	saveWhenFinished(changes: Partial<OwnedSettings>): Promise<SaveResult>;
	onPending(listener: PendingListener): void;
	/** Opens the unreadable document in the system's editor. */
	openFile(): Promise<void>;
	/** The system's folder picker; `undefined` when cancelled. */
	chooseFolder(current: string): Promise<string | undefined>;
	/** The system's file picker; `undefined` when cancelled. */
	chooseProgram(current: string): Promise<string | undefined>;
	chooseLicence(current: string): Promise<string | undefined>;
	/** Confirms, asks for the licence file, then downloads, with progress to
	 * `onGurobiProgress`. Changes no setting: the page stages the result. */
	addGurobi(): Promise<GurobiInstall>;
	/** Downloads the pinned version, keeping the licence file. */
	updateGurobi(): Promise<GurobiInstall>;
	cancelGurobi(): Promise<void>;
	onGurobiProgress(listener: (progress: InstallProgress) => void): void;
	showFolder(folder: string): Promise<void>;
	/** The folder of the log file, as the document now says. */
	openLogs(): Promise<void>;
}
