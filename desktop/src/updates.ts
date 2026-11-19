import { spawnSync } from "node:child_process";

export const OWNER = "transition-zero";
export const REPO = "tz-ps-composer";
/** A stand-in for github.com, such as `http://127.0.0.1:8123`, served as a GitHub
 * Enterprise host is: the API under `/api/v3`. For tests. */
export const GITHUB_VARIABLE = "TZ_PS_CONDUCTOR_DESKTOP_GITHUB";
const CHECK_EVERY_MS = 4 * 60 * 60 * 1_000;
const LOOKUP_TIMEOUT_MS = 30_000;
const GH_TIMEOUT_MS = 5_000;
const RUNS_PAGE = 200;
const RUNS_TIMEOUT_MS = 5_000;
const IN_PROGRESS = new Set(["queued", "running"]);
const MAC_DOWNLOAD = /-mac-arm64\.dmg$/;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-nightly\.(\d{8}))?$/;
// electron-updater's codes for a feed that answered but holds no release for the channel.
const NOTHING_ON_CHANNEL = new Set([
	"ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
	"ERR_UPDATER_NO_PUBLISHED_VERSIONS",
]);
// The private GitHub provider gives this code for any failure to read the releases, a
// refused connection or a 401 among them, with the cause only in the message.
const LATEST_NOT_FOUND = "ERR_UPDATER_LATEST_VERSION_NOT_FOUND";
const HTTP_404 = /: 404\b/;

export type UpdateChannel = "stable" | "nightly";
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
	/** macOS only: the page of the release that carries the dmg. */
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

/** electron-updater's `GithubOptions`. With a `token` it builds its private GitHub
 * provider, and without one its public provider. `private` is left out: set, it would
 * prefer a `GH_TOKEN` or `GITHUB_TOKEN` in the environment to the token given. */
export interface FeedOptions {
	readonly provider: "github";
	readonly owner: string;
	readonly repo: string;
	readonly token?: string;
	readonly host?: string;
	readonly protocol?: "http" | "https";
}

/** The part of electron-updater's `AppUpdater` the controller drives. It must emit
 * `checking-for-update`, `update-available`, `update-not-available`,
 * `download-progress`, `update-downloaded` and `error` as `AppUpdater` does. */
export interface Updater {
	channel: string | null;
	allowPrerelease: boolean;
	allowDowngrade: boolean;
	autoDownload: boolean;
	autoInstallOnAppQuit: boolean;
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
	/** Where the app can install in place; undefined on macOS, which is unsigned, and on
	 * a Linux build that is not an AppImage. */
	readonly updater: Updater | undefined;
	/** See `GITHUB_VARIABLE`; undefined for github.com. */
	readonly github: string | undefined;
	/** Read at every check and never kept, so it is not stored or logged. */
	readToken(): string | undefined;
	runInProgress(): Promise<boolean>;
	openExternal(url: string): Promise<void>;
	onState(state: UpdateState): void;
	log(message: string): void;
}

interface GitHubAsset {
	readonly name?: unknown;
}

interface GitHubRelease {
	readonly tag_name?: unknown;
	readonly draft?: unknown;
	readonly prerelease?: unknown;
	readonly html_url?: unknown;
	readonly assets?: readonly GitHubAsset[];
}

type Order = readonly [number, number, number, number, number];

export class UpdateController {
	#state: UpdateState;
	#channel: UpdateChannel;
	#checking: Promise<void> | undefined;
	#download: CheckResult | undefined;
	#timer: NodeJS.Timeout | undefined;
	#token: string | undefined;
	#lastError: unknown;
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
			this.#setState({ status: "available", version: info.version }),
		);
		updater.on("update-not-available", () =>
			this.#setState({ status: "idle" }),
		);
		updater.on("download-progress", (progress: { percent: number }) =>
			this.#setState({
				status: "downloading",
				version: this.#state.version,
				percent: progress.percent,
			}),
		);
		updater.on("update-downloaded", (info: { version: string }) => {
			if (this.#channel === "stable" && info.version.includes("-")) {
				this.#log(
					`${info.version} is not a stable version, so it is not installed`,
				);
				return;
			}
			this.#setState({ status: "ready", version: info.version });
		});
		updater.on("error", (error: Error) => this.#fail(error));
	}

	get state(): UpdateState {
		return this.#state;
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
		if (this.#state.status === "ready") {
			return Promise.resolve();
		}
		this.#checking ??= this.#check().finally(() => {
			this.#checking = undefined;
		});
		return this.#checking;
	}

	async setChannel(channel: UpdateChannel): Promise<void> {
		await this.#checking;
		const download = this.#download;
		this.#download = undefined;
		download?.cancellationToken?.cancel();
		await download?.downloadPromise?.catch(() => {});
		this.#channel = channel;
		this.#setState({ status: "idle" });
		await this.check();
	}

	/** Asks the backend about runs, so call it while the backend still runs. */
	async shouldInstallOnQuit(): Promise<boolean> {
		if (this.#state.status !== "ready") {
			return false;
		}
		let running = false;
		try {
			running = await this.#options.runInProgress();
		} catch {}
		if (running) {
			this.#log(
				`A run is in progress, so ${this.#state.version} installs at a later quit`,
			);
		}
		return !running;
	}

	install(restart: boolean): void {
		this.#options.updater?.quitAndInstall(true, restart);
	}

	async openDownload(): Promise<void> {
		await this.#options.openExternal(
			this.#state.downloadUrl ?? this.#releasesUrl,
		);
	}

	async #check(): Promise<void> {
		this.#token = this.#options.readToken();
		try {
			if (this.#options.platform === "darwin") {
				await this.#checkReleases();
			} else if (this.#options.updater === undefined) {
				this.#unavailable("this build cannot update itself");
			} else {
				await this.#checkFeed(this.#options.updater);
			}
		} finally {
			this.#token = undefined;
		}
	}

	async #checkFeed(updater: Updater): Promise<void> {
		const nightly = this.#channel === "nightly";
		updater.channel = nightly ? "nightly" : "latest";
		updater.allowPrerelease = nightly;
		updater.allowDowngrade =
			!nightly && this.#options.currentVersion.includes("-");
		updater.setFeedURL({
			provider: "github",
			owner: OWNER,
			repo: REPO,
			...this.#feedHost(),
			...(this.#token === undefined ? {} : { token: this.#token }),
		});
		try {
			const result = await updater.checkForUpdates();
			if (result == null) {
				this.#setState({ status: "idle" });
			} else if (result.cancellationToken !== undefined) {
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

	/** electron-updater's MacUpdater needs a signed app and a zip, so macOS looks for the
	 * dmg itself. */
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
						...(this.#token === undefined
							? {}
							: { authorization: `Bearer ${this.#token}` }),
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
				(this.#channel === "stable" &&
					current[3] === 0 &&
					compare(newest.order, current) !== 0));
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

	#newestDownload(
		releases: readonly GitHubRelease[],
	): { version: string; url: string; order: Order } | undefined {
		let newest: { version: string; url: string; order: Order } | undefined;
		for (const release of Array.isArray(releases) ? releases : []) {
			const tag = release.tag_name;
			const order = typeof tag === "string" ? orderOf(tag) : undefined;
			if (
				order === undefined ||
				typeof tag !== "string" ||
				typeof release.html_url !== "string" ||
				release.draft === true ||
				(this.#channel === "stable" &&
					(release.prerelease === true || order[3] === 0)) ||
				!(release.assets ?? []).some(
					(asset: GitHubAsset) =>
						typeof asset.name === "string" && MAC_DOWNLOAD.test(asset.name),
				)
			) {
				continue;
			}
			if (newest === undefined || compare(order, newest.order) > 0) {
				newest = {
					version: tag.replace(/^v/, ""),
					url: release.html_url.startsWith(`${this.#releasesUrl}/`)
						? release.html_url
						: this.#releasesUrl,
					order,
				};
			}
		}
		return newest;
	}

	#fail(error: unknown): void {
		if (error === this.#lastError) {
			return;
		}
		this.#lastError = error;
		const message = error instanceof Error ? error.message : String(error);
		const checking = this.#state.status === "checking";
		if (checking && this.#token === undefined) {
			this.#unavailable(
				"GitHub refused an update check without a token; log in with `gh auth login` to get updates while the repository is private",
			);
			return;
		}
		const code = (error as { code?: unknown } | null)?.code;
		const nothingOnChannel =
			typeof code === "string" &&
			(NOTHING_ON_CHANNEL.has(code) ||
				(code === LATEST_NOT_FOUND && HTTP_404.test(message)));
		if (checking && nothingOnChannel) {
			this.#log(`No ${this.#channel} release to update to: ${message}`);
			this.#setState({ status: "idle" });
			return;
		}
		this.#log(`The update failed: ${message}`);
		this.#setState({ status: "error" });
	}

	#unavailable(reason: string): void {
		if (!this.#warnedUnavailable) {
			this.#warnedUnavailable = true;
			this.#log(`Updates are unavailable: ${reason}. ${this.#releasesUrl}`);
		}
		this.#setState({ status: "unavailable" });
	}

	#log(message: string): void {
		const token = this.#token;
		this.#options.log(
			token === undefined ? message : message.replaceAll(token, "***"),
		);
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

/** Major, minor, patch, then 1 for a release or 0 for a nightly, then the nightly's
 * date, so a nightly sorts below the release of the same number and above the one
 * before it. */
function orderOf(version: string): Order | undefined {
	const match = VERSION.exec(version);
	if (match === null) {
		return undefined;
	}
	const [, major, minor, patch, date] = match;
	return [
		Number(major),
		Number(minor),
		Number(patch),
		date === undefined ? 1 : 0,
		Number(date ?? 0),
	];
}

function compare(left: Order, right: Order): number {
	for (let index = 0; index < left.length; index += 1) {
		const difference = (left[index] ?? 0) - (right[index] ?? 0);
		if (difference !== 0) {
			return difference;
		}
	}
	return 0;
}

/** The token of the user's own `gh` login for github.com, or undefined with no `gh` or
 * no login. On macOS pass the login shell's PATH, where Homebrew's `gh` is. */
export function readGhToken(env: NodeJS.ProcessEnv): string | undefined {
	const result = spawnSync(
		"gh",
		["auth", "token", "--hostname", "github.com"],
		{
			env,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: GH_TIMEOUT_MS,
			windowsHide: true,
		},
	);
	const token = result.status === 0 ? result.stdout.trim() : "";
	return token === "" ? undefined : token;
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
