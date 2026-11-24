export type DesktopUpdateChannel = "stable" | "rc" | "beta" | "nightly";

export type DesktopUpdateStatus =
	| "idle"
	| "checking"
	| "available"
	| "downloading"
	| "ready"
	| "error"
	| "unavailable";

/** The desktop app's `UpdateState` (`desktop/src/updates.ts`). */
export interface DesktopUpdateState {
	readonly status: DesktopUpdateStatus;
	readonly channel: DesktopUpdateChannel;
	readonly currentVersion: string;
	readonly version?: string;
	readonly percent?: number;
	/** macOS only: the page of the release that carries the dmg. */
	readonly downloadUrl?: string;
	readonly releasesUrl: string;
}

/** The desktop app's `DesktopUpdates` (`desktop/src/updates.ts`), which its preload
 * exposes. */
export interface DesktopUpdates {
	getState(): Promise<DesktopUpdateState>;
	onStateChange(listener: (state: DesktopUpdateState) => void): () => void;
	check(): Promise<void>;
	setChannel(channel: DesktopUpdateChannel): Promise<void>;
	/** Does nothing while a run is in progress, and says so in a dialog. */
	restartToInstall(): Promise<void>;
	openDownload(): Promise<void>;
}

/** The desktop app's `DesktopProductTips` (`desktop/src/product-tips.ts`). */
export interface DesktopProductTips {
	/** `undefined` until Userpilot may load. */
	token(): Promise<string | undefined>;
	onTokenChange(listener: (token: string | undefined) => void): () => void;
	/** Blocks Userpilot until the app restarts. */
	stop(): Promise<void>;
}

export interface DesktopBridge {
	/** Absent from a desktop build older than its updater. */
	readonly updates?: DesktopUpdates;
	/** Absent from a desktop build older than its product tips. */
	readonly productTips?: DesktopProductTips;
}

declare global {
	interface Window {
		desktop?: DesktopBridge;
	}
}

export function isInDesktopApp(): boolean {
	return window.desktop !== undefined;
}
