import { accessSync, constants } from "node:fs";
import { firstLine } from "./desktop-log.ts";
import {
	channelOf,
	compare,
	type GitHubRelease,
	newestOnChannel,
	orderOf,
	type UpdateChannel,
} from "./release-channels.ts";
import {
	type ChannelFeedOptions,
	noReleaseOnChannel,
	PublicChannelProvider,
} from "./update-providers.ts";

export type { UpdateChannel } from "./release-channels.ts";

export const OWNER = "transition-zero";
export const REPO = "tz-ps-conductor";
/** A stand-in for github.com, such as `http://127.0.0.1:8123`, served as a GitHub
 * Enterprise host is: the API under `/api/v3`. For tests. */
export const GITHUB_VARIABLE = "TZ_PS_CONDUCTOR_DESKTOP_GITHUB";
const CHECK_EVERY_MS = 4 * 60 * 60 * 1_000;
// Squirrel.Mac copies and checks the whole app before it quits it.
const INSTALL_TIMEOUT_MS = 5 * 60 * 1_000;
const LOOKUP_TIMEOUT_MS = 30_000;
const RUNS_PAGE = 200;
const RUNS_TIMEOUT_MS = 5_000;
const IN_PROGRESS = new Set(["queued", "running"]);
const MAC_DOWNLOAD = /-mac-arm64\.dmg$/;
// electron-updater's codes for a feed that answered but holds no release for the channel.
const NOTHING_ON_CHANNEL = new Set([
	"ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
	"ERR_UPDATER_NO_PUBLISHED_VERSIONS",
]);

export type UpdateStatus =
	| "idle"
	| "checking"
	| "available"
	| "downloading"
	| "ready"
	| "error"
	| "unavailable";

export interface UpdateState {
	readonly status: UpdateStatus;
	readonly channel: UpdateChannel;
	readonly currentVersion: string;
	readonly version?: string;
	readonly percent?: number;
	/** macOS only: the page of the release to download by hand. */
	readonly downloadUrl?: string;
	readonly releasesUrl: string;
}

/** `window.desktop.updates`, which the preload exposes; the frontend's
 * `DesktopUpdates` in `features/updates/desktop-bridge.ts` is the same shape. */
export interface DesktopUpdates {
	getState(): Promise<UpdateState>;
	onStateChange(listener: (state: UpdateState) => void): () => void;
	check(): Promise<void>;
	setChannel(channel: UpdateChannel): Promise<void>;
	/** Does nothing while a run is in progress, and says so in a dialog. */
	restartToInstall(): Promise<void>;
	openDownload(): Promise<void>;
}

export type FeedOptions = ChannelFeedOptions;

/** The part of electron-updater's `AppUpdater` the controller drives. It must emit
 * `checking-for-update`, `update-available`, `update-not-available`,
 * `download-progress`, `update-downloaded` and `error` as `AppUpdater` does. */
export interface Updater {
	channel: string | null;
	allowPrerelease: boolean;
	allowDowngrade: boolean;
	autoDownload: boolean;
	autoInstallOnAppQuit: boolean;
	autoRunAppAfterInstall: boolean;
	setFeedURL(options: FeedOptions): void;
	checkForUpdates(): Promise<CheckResult | null>;
	quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
	on(
		event: "checking-for-update" | "update-not-available",
		listener: () => void,
	): unknown;
	on(
		event: "update-available" | "update-downloaded",
		listener: (info: { readonly version: string }) => void,
	): unknown;
	on(
		event: "download-progress",
		listener: (progress: { readonly percent: number }) => void,
	): unknown;
	on(event: "error", listener: (error: Error) => void): unknown;
}

/** The part of electron-updater's `UpdateCheckResult` the controller reads. */
export interface CheckResult {
	readonly cancellationToken?: { cancel(): void };
	readonly downloadPromise?: Promise<unknown> | null;
}

export interface UpdateOptions {
	readonly platform: NodeJS.Platform;
	readonly currentVersion: string;
	readonly channel: UpdateChannel;
	/** Where the app can install in place; undefined on a Mac build that is not signed,
	 * and on a Linux build that is not an AppImage. */
	readonly updater: Updater | undefined;
	/** See `GITHUB_VARIABLE`; undefined for github.com. */
	readonly github: string | undefined;
	/** A version macOS refused to install, which is not offered again. */
	readonly refusedVersions?: readonly string[];
	readonly installTimeoutMs?: number;
	/** False where Squirrel.Mac cannot replace the app, so nothing installs. */
	canInstall?(): boolean;
	runInProgress(): Promise<boolean>;
	openExternal(url: string): Promise<void>;
	onState(state: UpdateState): void;
	onRefused?(version: string): void;
	log(message: string): void;
	/** An update that failed. */
	logError(message: string): void;
}

/** `unchecked`: the backend could not say whether a run is in progress. */
export type InstallCheck = "install" | "running" | "unchecked" | "nothing";

export type InstallFailure = "refused" | "timed-out" | "failed";

export class InstallFailed extends Error {
	readonly failure: InstallFailure;

	constructor(message: string, failure: InstallFailure) {
		super(message);
		this.failure = failure;
	}
}

export interface HeldUpdate {
	readonly version: string;
	readonly downloadUrl: string;
}

export class UpdateController {
	#state: UpdateState;
	#channel: UpdateChannel;
	#checking: Promise<void> | undefined;
	#download: CheckResult | undefined;
	#timer: NodeJS.Timeout | undefined;
	#lastError: unknown;
	#held: HeldUpdate | undefined;
	#refused: ((error: Error) => void) | undefined;
	#warnedUnavailable = false;
	readonly #options: UpdateOptions;

	constructor(options: UpdateOptions) {
		this.#options = options;
		this.#channel = options.channel;
		this.#state = this.#base();
		const updater = options.updater;
		if (updater === undefined) {
			return;
		}
		updater.autoDownload = true;
		updater.autoInstallOnAppQuit = false;
		updater.on("checking-for-update", () =>
			this.#setState({ status: "checking" }),
		);
		updater.on("update-available", (info: { version: string }) =>
			this.#setState(
				this.#options.refusedVersions?.includes(info.version)
					? {
							status: "error",
							version: info.version,
							downloadUrl: this.#releasePage(info.version),
						}
					: { status: "available", version: info.version },
			),
		);
		updater.on("update-not-available", () =>
			this.#setState({ status: "idle" }),
		);
		updater.on("download-progress", (progress: { percent: number }) => {
			if (this.#state.status === "error") {
				return;
			}
			this.#setState({
				status: "downloading",
				version: this.#state.version,
				percent: progress.percent,
			});
		});
		updater.on("update-downloaded", (info: { version: string }) => {
			if (!this.#takes(info.version)) {
				this.#options.log(
					`${info.version} is not on the ${this.#channel} channel, so it is not installed`,
				);
				return;
			}
			if (this.#options.refusedVersions?.includes(info.version)) {
				this.#options.log(
					`macOS refused ${info.version} before, so it is not installed: its signature check failed (SQRLCodeSignatureErrorDomain -1)`,
				);
				this.#setState({
					status: "error",
					version: info.version,
					downloadUrl: this.#releasePage(info.version),
				});
				return;
			}
			this.#setState({ status: "ready", version: info.version });
		});
		updater.on("error", (error: Error) => {
			if (this.#refused !== undefined) {
				this.#refused(error);
			} else if (this.#held !== undefined) {
				this.#options.logError(
					`After the install had ended, the updater failed${nativeCode(error)}: ${firstLine(error.message)}`,
				);
			} else {
				this.#fail(error);
			}
		});
	}

	get state(): UpdateState {
		return this.#state;
	}

	/** An update is on its way or ready, but this copy cannot install it. */
	get needsMove(): boolean {
		return (
			["available", "downloading", "ready"].includes(this.#state.status) &&
			!(this.#options.canInstall?.() ?? true)
		);
	}

	get #releasesUrl(): string {
		return `${this.#options.github ?? "https://github.com"}/${OWNER}/${REPO}/releases`;
	}

	start(): void {
		void this.check();
		this.#timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
	}

	dispose(): void {
		clearInterval(this.#timer);
	}

	check(): Promise<void> {
		if (this.#state.status === "ready" || this.#held !== undefined) {
			return Promise.resolve();
		}
		this.#checking ??= this.#check().finally(() => {
			this.#checking = undefined;
		});
		return this.#checking;
	}

	/** False when an update is held, which keeps the channel. */
	async setChannel(channel: UpdateChannel): Promise<boolean> {
		await this.#checking;
		const download = this.#download;
		this.#download = undefined;
		download?.cancellationToken?.cancel();
		await download?.downloadPromise?.catch(() => {});
		if (this.#held !== undefined) {
			return false;
		}
		this.#channel = channel;
		this.#setState({ status: "idle" });
		// Answers before the check, which a later check() joins.
		void this.check();
		return true;
	}

	/** Asks the backend about runs, so call it while the backend still runs. */
	async checkInstall(): Promise<InstallCheck> {
		if (!this.#installable()) {
			return "nothing";
		}
		const version = this.#state.version;
		let check: InstallCheck;
		try {
			check = (await this.#options.runInProgress()) ? "running" : "install";
		} catch (error) {
			this.#options.log(
				`The runs could not be counted, so ${version} installs at a later quit: ${(error as Error).message}`,
			);
			check = "unchecked";
		}
		if (this.#state.status !== "ready" || this.#state.version !== version) {
			return "nothing";
		}
		if (check === "running") {
			this.#options.log(
				`A run is in progress, so ${version} installs at a later quit`,
			);
		}
		return check;
	}

	/** Holds the ready update for `install`: until `release`, the controller checks
	 * nothing and keeps its channel. */
	hold(): HeldUpdate | undefined {
		const version = this.#state.version;
		if (!this.#installable() || version === undefined) {
			return undefined;
		}
		this.#held = { version, downloadUrl: this.#releasePage(version) };
		return this.#held;
	}

	release(): void {
		this.#held = undefined;
	}

	/** Installs the held update. On macOS, Squirrel.Mac checks the update only now and
	 * quits the app itself, so the promise only rejects: on the updater's `error`, or
	 * after a timeout. */
	install(restart: boolean): Promise<void> {
		const updater = this.#options.updater;
		const held = this.#held;
		if (updater === undefined || held === undefined) {
			return Promise.resolve();
		}
		// MacUpdater ignores quitAndInstall's arguments and reads this instead.
		updater.autoRunAppAfterInstall = restart;
		if (this.#options.platform !== "darwin") {
			// An installer that cannot start emits `error` during the call and schedules no
			// quit.
			let failed: Error | undefined;
			this.#refused = (error) => {
				failed = error;
			};
			try {
				updater.quitAndInstall(true, restart);
			} finally {
				this.#refused = undefined;
			}
			if (failed === undefined) {
				return Promise.resolve();
			}
			this.#options.logError(
				`The installer for ${held.version} did not start: ${firstLine(failed.message)}`,
			);
			this.#setState({ status: "error", version: held.version });
			return Promise.reject(new InstallFailed(failed.message, "failed"));
		}
		const timeoutMs = this.#options.installTimeoutMs ?? INSTALL_TIMEOUT_MS;
		return new Promise((_resolve, reject) => {
			const refuse = (
				error: Error,
				message: string,
				state: Partial<UpdateState>,
			) => {
				clearTimeout(timer);
				this.#refused = undefined;
				this.#options.logError(message);
				this.#setState({ status: "error", ...state });
				reject(error);
			};
			const timer = setTimeout(() => {
				const error = new InstallFailed(
					`macOS did not install ${held.version} within ${timeoutMs / 1_000} s`,
					"timed-out",
				);
				refuse(error, error.message, { version: held.version });
			}, timeoutMs);
			timer.unref();
			this.#refused = (error) => {
				if (!rejectsUpdate(error)) {
					refuse(
						new InstallFailed(error.message, "failed"),
						`macOS did not install ${held.version}${nativeCode(error)}: ${firstLine(error.message)}`,
						{ version: held.version },
					);
					return;
				}
				refuse(
					new InstallFailed(error.message, "refused"),
					`macOS refused the update to ${held.version}${nativeCode(error)}: ${firstLine(error.message)}`,
					held,
				);
				try {
					this.#options.onRefused?.(held.version);
				} catch (failure) {
					this.#options.logError(
						`The refusal of ${held.version} was not saved: ${firstLine((failure as Error).message)}`,
					);
				}
			};
			updater.quitAndInstall(true, restart);
		});
	}

	async openDownload(): Promise<void> {
		await this.#options.openExternal(
			this.#state.downloadUrl ?? this.#releasesUrl,
		);
	}

	async #check(): Promise<void> {
		if (this.#options.updater !== undefined) {
			await this.#checkFeed(this.#options.updater);
		} else if (this.#options.platform === "darwin") {
			await this.#checkReleases();
		} else {
			this.#unavailable("this build cannot update itself");
		}
	}

	/** The provider picks the release for the channel, and reads its update metadata
	 * under the label's own names. */
	async #checkFeed(updater: Updater): Promise<void> {
		updater.channel = "latest";
		updater.allowPrerelease = false;
		updater.allowDowngrade = !this.#onChannel();
		updater.setFeedURL({
			provider: "custom",
			updateProvider: PublicChannelProvider,
			owner: OWNER,
			repo: REPO,
			updateChannel: this.#channel,
			...this.#feedHost(),
		});
		try {
			const result = await updater.checkForUpdates();
			if (result == null) {
				this.#setState({ status: "idle" });
			} else if (result.cancellationToken !== undefined) {
				// The updater also emits `error` for a failed download, which ends the state.
				result.downloadPromise?.catch(() => {});
				this.#download = result;
			}
		} catch (error) {
			this.#fail(error);
		}
	}

	#feedHost(): Pick<FeedOptions, "host" | "protocol"> {
		if (this.#options.github === undefined) {
			return {};
		}
		const url = new URL(this.#options.github);
		return {
			host: url.host,
			protocol: url.protocol === "http:" ? "http" : "https",
		};
	}

	async #checkReleases(): Promise<void> {
		this.#setState({ status: "checking" });
		const api =
			this.#options.github === undefined
				? "https://api.github.com"
				: `${this.#options.github}/api/v3`;
		let releases: GitHubRelease[];
		try {
			const response = await fetch(
				`${api}/repos/${OWNER}/${REPO}/releases?per_page=100`,
				{
					headers: {
						accept: "application/vnd.github+json",
						"user-agent": "tz-ps-conductor-desktop",
					},
					signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
				},
			);
			if (!response.ok) {
				throw new Error(`GitHub answered ${response.status}`);
			}
			releases = (await response.json()) as GitHubRelease[];
		} catch (error) {
			this.#fail(error);
			return;
		}
		const newest = this.#newestDownload(releases);
		const current = orderOf(this.#options.currentVersion);
		const offered =
			newest !== undefined &&
			(current === undefined ||
				compare(newest.order, current) > 0 ||
				(!this.#onChannel() && compare(newest.order, current) !== 0));
		this.#setState(
			offered
				? {
						status: "available",
						version: newest.version,
						downloadUrl: newest.url,
					}
				: { status: "idle" },
		);
	}

	#newestDownload(releases: readonly GitHubRelease[]) {
		const newest = newestOnChannel(
			releases,
			this.#channel,
			(release) =>
				typeof release.html_url === "string" &&
				(release.assets ?? []).some(
					(asset) =>
						typeof asset.name === "string" && MAC_DOWNLOAD.test(asset.name),
				),
		);
		if (newest === undefined) {
			return undefined;
		}
		const page = String(newest.release.html_url);
		return {
			version: newest.tag.replace(/^v/, ""),
			url: page.startsWith(`${this.#releasesUrl}/`) ? page : this.#releasesUrl,
			order: newest.order,
		};
	}

	/** Whether the running version is a build of the chosen channel. Off it, switching
	 * channel moves to the channel's newest build, even an older one. */
	#onChannel(): boolean {
		return channelOf(this.#options.currentVersion) === this.#channel;
	}

	#takes(version: string): boolean {
		const channel = channelOf(version);
		return channel === this.#channel || channel === "stable";
	}

	#fail(error: unknown): void {
		if (error === this.#lastError) {
			return;
		}
		this.#lastError = error;
		const message = error instanceof Error ? error.message : String(error);
		const checking = this.#state.status === "checking";
		// The GitHub provider wraps the error in a code of its own, so it is matched by its
		// message, which it pads with the whole releases feed, so it is not logged.
		if (
			checking &&
			message.includes(noReleaseOnChannel(OWNER, REPO, this.#channel))
		) {
			this.#nothingOnChannel();
			return;
		}
		const code = (error as { code?: unknown } | null)?.code;
		if (checking && typeof code === "string" && NOTHING_ON_CHANNEL.has(code)) {
			this.#nothingOnChannel(firstLine(message));
			return;
		}
		this.#options.logError(`The update failed: ${firstLine(message)}`);
		this.#setState({ status: "error" });
	}

	#installable(): boolean {
		return (
			this.#state.status === "ready" && (this.#options.canInstall?.() ?? true)
		);
	}

	#releasePage(version: string): string {
		return `${this.#releasesUrl}/tag/v${version}`;
	}

	#nothingOnChannel(message?: string): void {
		this.#options.log(
			`No ${this.#channel} release to update to${message === undefined ? "" : `: ${message}`}`,
		);
		this.#setState({ status: "idle" });
	}

	#unavailable(reason: string): void {
		if (!this.#warnedUnavailable) {
			this.#warnedUnavailable = true;
			this.#options.log(
				`Updates are unavailable: ${reason}. ${this.#releasesUrl}`,
			);
		}
		this.#setState({ status: "unavailable" });
	}

	#base(): UpdateState {
		return {
			status: "idle",
			channel: this.#channel,
			currentVersion: this.#options.currentVersion,
			releasesUrl: this.#releasesUrl,
		};
	}

	#setState(change: Partial<UpdateState>): void {
		const next: UpdateState = { ...this.#base(), ...change };
		if (JSON.stringify(next) === JSON.stringify(this.#state)) {
			return;
		}
		this.#state = next;
		this.#options.onState(next);
	}
}

/** Squirrel.Mac's NSError domain and code, which Electron puts on the error. */
function nativeCode(error: Error): string {
	const { domain, code } = error as { domain?: unknown; code?: unknown };
	return typeof domain === "string" && code !== undefined
		? ` (${domain} ${String(code)})`
		: "";
}

// Squirrel.Mac's SQRLCodeSignatureErrorDidNotPass: the update's signature does not meet
// the running app's designated requirement. Every other error, such as a cancelled
// administrator prompt (NSOSStatusErrorDomain -60006), says nothing about the update.
function rejectsUpdate(error: Error): boolean {
	const { domain, code } = error as { domain?: unknown; code?: unknown };
	return domain === "SQRLCodeSignatureErrorDomain" && code === -1;
}

/** Whether Squirrel.Mac cannot replace the app at `bundle`: on its disk image, or run
 * by App Translocation from a read-only copy. */
export function cannotInstallInPlace(
	bundle: string,
	checkWritable = (file: string) => accessSync(file, constants.W_OK),
): boolean {
	if (bundle.includes("/AppTranslocation/")) {
		return true;
	}
	try {
		checkWritable(bundle);
		return false;
	} catch (error) {
		// Not EACCES: an external drive another user owns answers that too, and moving
		// the app off it is not what screen A says.
		return (error as NodeJS.ErrnoException).code === "EROFS";
	}
}

export async function isRunInProgress(origin: string): Promise<boolean> {
	return (await countRunsInProgress(origin, 1)) > 0;
}

/** The runs queued or running on the backend at `origin`, stopping at the page where the
 * count reaches `atLeast`. `GET /api/runs` has no status filter, so otherwise every page
 * is read. */
export async function countRunsInProgress(
	origin: string,
	atLeast = Number.POSITIVE_INFINITY,
): Promise<number> {
	let count = 0;
	for (let offset = 0; ; offset += RUNS_PAGE) {
		const response = await fetch(
			`${origin}/api/runs?limit=${RUNS_PAGE}&offset=${offset}`,
			{ signal: AbortSignal.timeout(RUNS_TIMEOUT_MS) },
		);
		if (!response.ok) {
			throw new Error(`GET /api/runs answered ${response.status}`);
		}
		const page = (await response.json()) as {
			items: readonly { status: string }[];
			total: number;
		};
		count += page.items.filter((run) => IN_PROGRESS.has(run.status)).length;
		if (
			count >= atLeast ||
			page.items.length === 0 ||
			offset + page.items.length >= page.total
		) {
			return count;
		}
	}
}
