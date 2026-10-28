import type { Machine, OwnedKey, OwnedSettings } from "../config-document.ts";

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
}

export interface SettingsView {
	readonly access: SettingsAccess;
	/** As the document holds them, unchecked; `check` checks them. */
	readonly settings: OwnedSettings;
	readonly machine: Machine;
	readonly storage: StorageView;
	readonly fileManager: FileManager;
}

export interface SettingsCheck {
	readonly errors: SettingsErrors;
	readonly solveBytes: number;
	/** The solves together may use more than 80% of the memory. */
	readonly overcommitted: boolean;
}

export type SaveResult =
	| { readonly outcome: "applied" }
	| { readonly outcome: "runs in progress"; readonly count: number }
	| { readonly outcome: "invalid"; readonly errors: SettingsErrors }
	| { readonly outcome: "read-only" }
	| { readonly outcome: "rolled back"; readonly message: string }
	| { readonly outcome: "stopped" };

/** `window.settings` on the settings page. A change set holds only the keys the user
 * changed; a key present as `undefined` removes it from the document. */
export interface SettingsBridge {
	view(): Promise<SettingsView>;
	check(changes: Partial<OwnedSettings>): Promise<SettingsCheck>;
	save(
		changes: Partial<OwnedSettings>,
		restartNow: boolean,
	): Promise<SaveResult>;
	/** Opens the unreadable document in the system's editor. */
	openFile(): Promise<void>;
	/** The system's folder picker; `undefined` when cancelled. */
	chooseFolder(current: string): Promise<string | undefined>;
	showFolder(folder: string): Promise<void>;
	/** The folder of the log file, as the document now says. */
	openLogs(): Promise<void>;
}
