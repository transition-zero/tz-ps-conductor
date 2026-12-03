/** The desktop app's `WelcomeView` (`desktop/src/welcome.ts`). */
export interface WelcomeView {
	readonly shown: boolean;
	readonly folder: string;
	readonly defaultFolder: string;
	/** Unset when the config file sets another storage, such as POSTGRESQL. */
	readonly history?: boolean;
	readonly gitFound: boolean;
	readonly gurobi: "ready" | "available" | "unavailable";
	readonly aiClients: boolean;
	readonly aiClientsSaved: boolean;
	readonly mcpUrl?: string;
	readonly changes: readonly string[];
}

export type GurobiInstall =
	| { readonly outcome: "installed" }
	| { readonly outcome: "cancelled" }
	| { readonly outcome: "refused"; readonly message: string };

export interface GurobiProgress {
	readonly receivedBytes: number;
	readonly totalBytes: number;
}

/** The desktop app's `WelcomeApply`, loosely: the dialog tells apart only a few
 * outcomes, and shows the rest by their `message` or `errors`. */
export interface WelcomeApply {
	readonly outcome: string;
	readonly message?: string;
	readonly errors?: Readonly<Record<string, string>>;
}

/** The desktop app's `DesktopWelcome` (`desktop/src/welcome.ts`). */
export interface DesktopWelcome {
	view(): Promise<WelcomeView>;
	chooseFolder(): Promise<string | undefined>;
	chooseDefaultFolder(): Promise<void>;
	addGurobi(): Promise<GurobiInstall>;
	cancelGurobi(): Promise<void>;
	onGurobiProgress(
		listener: (progress: GurobiProgress, licenceFile?: string) => void,
	): () => void;
	setHistory(on: boolean): Promise<void>;
	setAiClients(on: boolean): Promise<void>;
	apply(): Promise<WelcomeApply>;
	dismiss(): Promise<void>;
}
