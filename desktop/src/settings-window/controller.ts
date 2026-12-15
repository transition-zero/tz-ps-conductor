import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { MessageBoxOptions } from "electron";
import {
	applyChanges,
	type ConfigDocument,
	type ConfigSource,
	calculateSolveMemory,
	checkStorageFolder,
	DEFAULT_ROOT,
	describeSolvesRange,
	expandHome,
	findMeasuresLimit,
	isOvercommitted,
	isProgram,
	type Machine,
	type OwnedKey,
	type OwnedSettings,
	readConfigSource,
	readOwnedSettings,
	validateSettings,
	writeConfigDocument,
} from "../config-document.ts";
import {
	type InstallOptions,
	type InstallProgress,
	type InstallResult,
	parseGurobiFolderName,
	type WheelPin,
} from "../gurobi.ts";
import type { ServedMcp } from "../mcp.ts";
import { ROOT_VARIABLE, readStorageRoot } from "../settings.ts";
import {
	type ApplyResult,
	applySettings,
	applyWrittenSettings,
	type KeptDocument,
	keepDocument,
	type RestartableBackend,
} from "../settings-apply.ts";
import {
	BackendStartError,
	isRefusalExit,
	RootInUseError,
} from "../supervisor.ts";
import type {
	FileManager,
	GurobiInstall,
	GurobiOffer,
	GurobiView,
	Pending,
	PendingListener,
	SaveResult,
	SettingsCheck,
	SettingsErrors,
	SettingsView,
	StorageView,
} from "./bridge.ts";

/** A save is refused on an error in one of these, or in a key it changes, and in both
 * Gurobi keys when it changes either; a bad hand edit elsewhere is left to the rollback. */
const SHOWN_KEYS: readonly OwnedKey[] = [
	"storage.root_path",
	"storage.warehouse_kind",
	"storage.warehouse_settings.git_path",
	"durable.worker_concurrency",
	"compute.solve_memory_fraction",
	"compute.solve_memory_limit_bytes",
	"compute.solve_memory_unlimited",
	"logging.file",
	"logging.file.level",
	"telemetry.enabled",
	"telemetry.endpoint",
	"mcp.enabled",
	"mcp.allow_deletes",
	"durable.max_attempts",
	"durable.backoff_seconds",
	"durable.backoff_rate",
];

const GUROBI_KEYS: readonly OwnedKey[] = [
	"gurobi.package_path",
	"gurobi.licence_file",
];

/** The labels of the window's controls, which a rollback names. */
const SETTING_NAMES: Record<OwnedKey, string> = {
	"storage.root_path": "Data folder",
	"storage.warehouse_kind": "Version history",
	"storage.warehouse_settings.git_path": "Git program",
	"durable.worker_concurrency": "Solves at once",
	"compute.solve_memory_fraction": "Memory for all solves",
	"compute.solve_memory_limit_bytes": "Memory for all solves",
	"compute.solve_memory_unlimited": "Memory for all solves",
	"logging.file": "Write a log file",
	"logging.file.level": "Log file detail",
	"telemetry.enabled": "Send telemetry",
	"telemetry.endpoint": "Telemetry endpoint",
	"mcp.enabled": "Let AI agents connect",
	"mcp.allow_deletes": "Let AI agents delete networks",
	"durable.max_attempts": "Tries",
	"durable.backoff_seconds": "First wait",
	"durable.backoff_rate": "Multiply each wait by",
	"gurobi.package_path": "Gurobi",
	"gurobi.licence_file": "Gurobi",
};

/** What installing Gurobi needs. Gurobi is unavailable without a `pin` for this platform
 * and the payload's `python`, which unzips the wheel. */
export interface GurobiOptions {
	readonly pin: WheelPin | undefined;
	readonly python: string | undefined;
	readonly solversFolder: string;
	install(options: InstallOptions): Promise<InstallResult>;
	remove(folder: string): void;
}

export interface SettingsControllerOptions {
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly platform: NodeJS.Platform;
	readonly machine: Machine;
	readonly backend: RestartableBackend;
	/** Runs queued or running; `undefined` while the backend is down. */
	countRuns(): Promise<number | undefined>;
	/** Whether the running backend accepts Gurobi as a solver; `undefined` while it is
	 * down. */
	offersGurobi(): Promise<boolean | undefined>;
	/** Whether the backend finds a git with no `storage.warehouse_settings.git_path`. */
	isGitInstalled(): boolean;
	readonly gurobi?: GurobiOptions;
	/** Called as an apply begins, before the backend stops. */
	onApplying(): void;
	onPending: PendingListener;
	/** The running backend's origin; `undefined` while it is down. */
	backendOrigin(): string | undefined;
	/** What the running backend serves of MCP; `undefined` while it is down. */
	readServedMcp(): Promise<ServedMcp | undefined>;
	/** How often a pending restart counts the runs; 10 s by default. */
	readonly pollMs?: number;
}

/** The new document is already in `file`. */
interface PendingRestart {
	readonly file: string;
	/** The file before the first of the waiting saves, to roll back to. */
	readonly kept: KeptDocument;
	/** Every key the waiting saves changed. */
	readonly keys: readonly OwnedKey[];
	/** Installed Gurobi folders the waiting saves stopped naming. */
	readonly obsolete: readonly string[];
	/** What the last waiting save wrote. */
	readonly written: ConfigDocument;
	readonly shown: Pending;
}

/** The native dialogs and progress target of the window that asked. */
export interface GurobiPrompts {
	/** A native message box; resolves the index of the button pressed. */
	ask(options: MessageBoxOptions): Promise<number>;
	/** `undefined` when cancelled, or when the window has closed. */
	chooseLicence(): Promise<string | undefined>;
	onProgress(progress: InstallProgress): void;
}

type WritableSource = Extract<ConfigSource, { kind: "file" }>;

/** What the settings page's IPC handlers answer. Each call reads the document again, so
 * a hand edit since the window opened is not lost. */
export class SettingsController {
	readonly #options: SettingsControllerOptions;
	#saving: Promise<unknown> = Promise.resolve();
	/** In memory only: the next launch reads the file, which already holds it. */
	#pending: PendingRestart | undefined;
	#poll: NodeJS.Timeout | undefined;
	#installing = false;
	/** Saves running or queued, which an install must not overlap. */
	#saves = 0;

	constructor(options: SettingsControllerOptions) {
		this.#options = options;
	}

	async view(): Promise<SettingsView> {
		const { env, home, machine, platform } = this.#options;
		const source = readConfigSource(env, home);
		const access =
			source.kind === "file"
				? { kind: source.kind, path: source.path }
				: source.kind === "unreadable"
					? { kind: source.kind, path: source.path, error: source.error }
					: source.error === undefined
						? { kind: source.kind }
						: { kind: source.kind, error: source.error };
		const document =
			source.kind === "unreadable" ? {} : (source.document ?? {});
		const origin = this.#options.backendOrigin();
		return {
			access,
			settings: readOwnedSettings(document),
			machine,
			storage: {
				...this.#storage(document),
				gitFound: this.#options.isGitInstalled(),
			},
			fileManager: FILE_MANAGERS[platform] ?? "Files",
			gurobi: await this.#gurobiView(readOwnedSettings(document)),
			...(this.#pending === undefined ? {} : { pending: this.#pending.shown }),
			...(origin === undefined
				? {}
				: {
						mcpUrl: `${origin}/api/mcp`,
						...(await this.#readMcpView()),
					}),
		};
	}

	check(changes: Partial<OwnedSettings>): SettingsCheck {
		const source = readConfigSource(this.#options.env, this.#options.home);
		const document =
			source.kind === "unreadable" ? {} : (source.document ?? {});
		const settings = readOwnedSettings(this.#apply(document, changes));
		const limit = settings["compute.solve_memory_limit_bytes"];
		const plan = {
			memoryBytes: this.#options.machine.memoryBytes,
			solves: settings["durable.worker_concurrency"],
			measuresBytes: findMeasuresLimit(document),
		};
		const memory =
			settings["compute.solve_memory_unlimited"] === true
				? { solveBytes: undefined, overcommitted: false }
				: limit === undefined
					? calculateSolveMemory(
							plan,
							settings["compute.solve_memory_fraction"],
						)
					: {
							solveBytes: limit,
							overcommitted: isOvercommitted(plan, limit),
						};
		return {
			errors: this.#errors(document, changes),
			solveBytes: memory.solveBytes,
			overcommitted: memory.overcommitted,
		};
	}

	/** Saves one change set at a time, in the order asked, first asking when solves are
	 * queued or running, or cannot be counted. */
	save(changes: Partial<OwnedSettings>): Promise<SaveResult> {
		if (this.#installing) {
			return Promise.resolve(INSTALLING);
		}
		return this.#queue(async () => {
			const source = this.#writableSource(changes);
			if ("outcome" in source) {
				return source;
			}
			return (await this.#askFirst()) ?? this.#applyNow(source, changes);
		});
	}

	/** Saves and restarts even while solves run. */
	saveNow(changes: Partial<OwnedSettings>): Promise<SaveResult> {
		if (this.#installing) {
			return Promise.resolve(INSTALLING);
		}
		return this.#queue(async () => {
			const source = this.#writableSource(changes);
			return "outcome" in source ? source : this.#applyNow(source, changes);
		});
	}

	/** A second save while one waits writes over it, and keeps the one restart. */
	saveWhenFinished(changes: Partial<OwnedSettings>): Promise<SaveResult> {
		if (this.#installing) {
			return Promise.resolve(INSTALLING);
		}
		return this.#queue(() => this.#saveWhenFinished(changes));
	}

	/** The text of the confirmation before a download; `undefined` when Gurobi cannot be
	 * added. */
	gurobiTerms(): string | undefined {
		const pin = this.#installable()?.pin;
		return pin === undefined
			? undefined
			: `This downloads Gurobi (gurobipy ${pin.version}, about ${Math.round(pin.sizeBytes / 1e6)} MB) from PyPI. Your Gurobi licence and Gurobi's terms apply.`;
	}

	async addGurobi(
		prompts: GurobiPrompts,
		signal: AbortSignal,
	): Promise<GurobiInstall> {
		if (this.#installing) {
			return ALREADY_INSTALLING;
		}
		this.#installing = true;
		try {
			return await this.#addGurobi(prompts, signal);
		} finally {
			this.#installing = false;
		}
	}

	async #addGurobi(
		prompts: GurobiPrompts,
		signal: AbortSignal,
	): Promise<GurobiInstall> {
		const terms = this.gurobiTerms();
		if (terms === undefined) {
			return { outcome: "refused", message: CANNOT_ADD };
		}
		const response = await prompts.ask({
			type: "question",
			message: "Add Gurobi?",
			detail: terms,
			buttons: ["Cancel", "Choose licence file…"],
			defaultId: 1,
			cancelId: 0,
		});
		if (response !== 1) {
			return { outcome: "cancelled" };
		}
		const licenceFile = await prompts.chooseLicence();
		if (licenceFile === undefined) {
			return { outcome: "cancelled" };
		}
		const refusal = this.gurobiLicenceError(licenceFile);
		if (refusal !== undefined) {
			return { outcome: "refused", message: refusal };
		}
		const result = await this.#install(prompts.onProgress, signal);
		return result.outcome === "installed" ? { ...result, licenceFile } : result;
	}

	async installGurobi(
		onProgress: (progress: InstallProgress) => void,
		signal: AbortSignal,
	): Promise<InstallResult> {
		if (this.#installing) {
			return ALREADY_INSTALLING;
		}
		this.#installing = true;
		try {
			return await this.#install(onProgress, signal);
		} finally {
			this.#installing = false;
		}
	}

	async #install(
		onProgress: (progress: InstallProgress) => void,
		signal: AbortSignal,
	): Promise<InstallResult> {
		const gurobi = this.#installable();
		if (gurobi === undefined) {
			return { outcome: "refused", message: CANNOT_ADD };
		}
		if (this.#saves > 0 || this.#pending !== undefined) {
			return { outcome: "refused", message: APPLY_FIRST };
		}
		onProgress({ receivedBytes: 0, totalBytes: gurobi.pin.sizeBytes });
		return gurobi.install({
			pin: gurobi.pin,
			solversFolder: gurobi.solversFolder,
			python: gurobi.python,
			fetch: globalThis.fetch,
			signal,
			onProgress,
		});
	}

	/** Refused unless Gurobi is installed at a version other than the pinned one. */
	async updateGurobi(
		onProgress: (progress: InstallProgress) => void,
		signal: AbortSignal,
	): Promise<InstallResult> {
		const { gurobi } = await this.view();
		if (
			gurobi.kind !== "managed" ||
			gurobi.installedVersion === undefined ||
			gurobi.installedVersion === gurobi.pinnedVersion
		) {
			return { outcome: "refused", message: "Gurobi is not out of date" };
		}
		return this.installGurobi(onProgress, signal);
	}

	dropPending(): void {
		clearTimeout(this.#poll);
		this.#poll = undefined;
		this.#pending = undefined;
	}

	#queue<T>(task: () => Promise<T>): Promise<T> {
		this.#saves++;
		const done = this.#saving.then(task).finally(() => {
			this.#saves--;
		});
		this.#saving = done.catch(() => {});
		return done;
	}

	#writableSource(
		changes: Partial<OwnedSettings>,
	): WritableSource | SaveResult {
		const source = readConfigSource(this.#options.env, this.#options.home);
		if (source.kind !== "file") {
			return { outcome: "read-only" };
		}
		const errors = this.#errors(source.document, changes);
		return Object.keys(errors).length > 0
			? { outcome: "invalid", errors }
			: source;
	}

	async #askFirst(): Promise<SaveResult | undefined> {
		let count: number | undefined;
		try {
			count = await this.#options.countRuns();
		} catch {
			return { outcome: "runs unknown" };
		}
		return count !== undefined && count > 0
			? { outcome: "runs in progress", count }
			: undefined;
	}

	async #applyNow(
		source: WritableSource,
		changes: Partial<OwnedSettings>,
	): Promise<SaveResult> {
		const pending = this.#pending;
		this.dropPending();
		this.#options.onApplying();
		const written = this.#apply(source.document, changes);
		const result = await applySettings(
			this.#options.backend,
			source.path,
			written,
			pending?.kept,
		);
		if (result.outcome === "applied") {
			this.#deleteObsolete(
				[
					...(pending?.obsolete ?? []),
					...this.#obsoleteFolders(source.document, changes),
				],
				written,
			);
		}
		return describeResult(
			result,
			[...(pending?.keys ?? []), ...keysOf(changes)],
			source.path,
		);
	}

	async #saveWhenFinished(
		changes: Partial<OwnedSettings>,
	): Promise<SaveResult> {
		const source = this.#writableSource(changes);
		if ("outcome" in source) {
			return source;
		}
		const kept = this.#pending?.kept ?? keepDocument(source.path);
		const written = this.#apply(source.document, changes);
		try {
			writeConfigDocument(source.path, written);
		} catch (error) {
			return describeResult(
				{ outcome: "not written", error: error as Error },
				keysOf(changes),
				source.path,
			);
		}
		const shown = await this.#waitingFor();
		this.#pending = {
			file: source.path,
			kept,
			keys: [...(this.#pending?.keys ?? []), ...keysOf(changes)],
			obsolete: [
				...(this.#pending?.obsolete ?? []),
				...this.#obsoleteFolders(source.document, changes),
			],
			written,
			shown,
		};
		this.#schedule();
		return { outcome: "waiting", pending: shown };
	}

	async #waitingFor(): Promise<Pending> {
		let count: number | undefined;
		try {
			count = await this.#options.countRuns();
		} catch {}
		return count === undefined
			? { waitingFor: "backend" }
			: { waitingFor: "runs", count };
	}

	#schedule(): void {
		if (this.#poll === undefined) {
			this.#poll = setTimeout(() => {
				this.#poll = undefined;
				void this.#queue(() => this.#check());
			}, this.#options.pollMs ?? POLL_MS);
		}
	}

	/** Restarts once nothing is queued or running, and otherwise looks again later. */
	async #check(): Promise<void> {
		const pending = this.#pending;
		if (pending === undefined) {
			return;
		}
		const shown = await this.#waitingFor();
		if (this.#pending !== pending) {
			return;
		}
		if (shown.waitingFor === "backend" || shown.count > 0) {
			this.#pending = { ...pending, shown };
			this.#options.onPending(shown);
			this.#schedule();
			return;
		}
		this.dropPending();
		this.#options.onApplying();
		const result = await applyWrittenSettings(
			this.#options.backend,
			pending.file,
			pending.kept,
		);
		if (result.outcome === "applied") {
			this.#deleteObsolete(pending.obsolete, pending.written);
		}
		this.#options.onPending(
			undefined,
			describeResult(result, pending.keys, pending.file),
		);
	}

	#installable():
		| (GurobiOptions & { readonly pin: WheelPin; readonly python: string })
		| undefined {
		const gurobi = this.#options.gurobi;
		return gurobi?.pin === undefined || gurobi.python === undefined
			? undefined
			: { ...gurobi, pin: gurobi.pin, python: gurobi.python };
	}

	async #readMcpView(): Promise<{
		mcpServed: boolean;
		mcpAllowsDeletes?: boolean;
	}> {
		const served = await this.#options.readServedMcp();
		return served === undefined
			? { mcpServed: false }
			: { mcpServed: served.isServed, mcpAllowsDeletes: served.allowsDeletes };
	}

	async #gurobiView(settings: OwnedSettings): Promise<GurobiView> {
		const { home, platform } = this.#options;
		const installable = this.#installable();
		const packagePath = settings["gurobi.package_path"];
		const licence = settings["gurobi.licence_file"];
		const applyFirst =
			this.#pending === undefined ? {} : { applyFirst: true as const };
		if (packagePath === undefined && licence === undefined) {
			return installable === undefined
				? { kind: "unavailable" }
				: {
						kind: "managed",
						pinnedVersion: installable.pin.version,
						installedVersion: undefined,
						offered: await this.#gurobiOffer(),
						licenceFound: false,
						...applyFirst,
					};
		}
		const offered = await this.#gurobiOffer();
		const licenceFound =
			typeof licence === "string" &&
			isFile(expandHome(licence, home, platform));
		const folder =
			typeof packagePath === "string"
				? expandHome(packagePath, home, platform)
				: undefined;
		const version =
			installable === undefined || folder === undefined
				? undefined
				: folderVersion(installable.solversFolder, folder);
		return installable === undefined ||
			folder === undefined ||
			version === undefined
			? { kind: "hand-set", offered, licenceFound }
			: {
					kind: "managed",
					pinnedVersion: installable.pin.version,
					installedVersion: isFolder(folder) ? version : undefined,
					offered,
					licenceFound,
					...applyFirst,
				};
	}

	/** A saved Gurobi change that waits for its restart is not yet what the backend
	 * answers for. */
	async #gurobiOffer(): Promise<GurobiOffer> {
		if (this.#pending?.keys.some((key) => GUROBI_KEYS.includes(key))) {
			return "pending";
		}
		let offered: boolean | undefined;
		try {
			offered = await this.#options.offersGurobi();
		} catch {}
		return offered === undefined ? "unreachable" : offered ? "yes" : "no";
	}

	/** The installed folder `changes` moves the document away from. A folder set by hand
	 * is never listed. */
	#obsoleteFolders(
		document: ConfigDocument,
		changes: Partial<OwnedSettings>,
	): string[] {
		const gurobi = this.#options.gurobi;
		const old = readOwnedSettings(document)["gurobi.package_path"];
		if (
			gurobi === undefined ||
			!Object.hasOwn(changes, "gurobi.package_path") ||
			typeof old !== "string"
		) {
			return [];
		}
		const folder = path.resolve(
			expandHome(old, this.#options.home, this.#options.platform),
		);
		return folderVersion(gurobi.solversFolder, folder) === undefined
			? []
			: [folder];
	}

	/** Not a folder the document written by the save still names, which a removal and a
	 * new install of the same version leave in place. */
	#deleteObsolete(folders: readonly string[], written: ConfigDocument): void {
		const named = readOwnedSettings(written)["gurobi.package_path"];
		const keep =
			typeof named === "string"
				? canonical(
						expandHome(named, this.#options.home, this.#options.platform),
					)
				: undefined;
		for (const folder of new Set(folders)) {
			if (keep === undefined || !isWithin(keep, canonical(folder))) {
				this.#options.gurobi?.remove(folder);
			}
		}
	}

	#storage(document: ConfigDocument): Omit<StorageView, "gitFound"> {
		const { env, home, platform } = this.#options;
		const folder = path.resolve(readStorageRoot(document, env, home));
		const defaultFolder = resolveFolder(DEFAULT_ROOT, home, platform);
		return env[ROOT_VARIABLE]
			? { folder, defaultFolder, fixedBy: ROOT_VARIABLE }
			: { folder, defaultFolder };
	}

	/** The default folder is written as the default, so `applyChanges` removes it. */
	#apply(
		document: ConfigDocument,
		changes: Partial<OwnedSettings>,
	): ConfigDocument {
		const folder = changes["storage.root_path"];
		const isDefault =
			folder !== undefined &&
			resolveFolder(folder, this.#options.home, this.#options.platform) ===
				resolveFolder(DEFAULT_ROOT, this.#options.home, this.#options.platform);
		return applyChanges(
			document,
			isDefault ? { ...changes, "storage.root_path": DEFAULT_ROOT } : changes,
		);
	}

	/** Checks the document as `changes` would leave it. A value the user did not touch is
	 * held only to the backend's rules. */
	#errors(
		document: ConfigDocument,
		changes: Partial<OwnedSettings>,
	): SettingsErrors {
		const { machine } = this.#options;
		const settings = readOwnedSettings(this.#apply(document, changes));
		const all: SettingsErrors = validateSettings(
			settings,
			machine,
			this.#options.platform,
		);
		const solves = settings["durable.worker_concurrency"];
		if (
			Object.hasOwn(changes, "durable.worker_concurrency") &&
			typeof solves === "number" &&
			solves > machine.cpus
		) {
			all["durable.worker_concurrency"] = describeSolvesRange(machine);
		}
		const folder = changes["storage.root_path"];
		if (folder !== undefined) {
			const storage = this.#storage(document);
			const error =
				storage.fixedBy === undefined
					? checkStorageFolder(folder, storage.folder, this.#options.home)
					: `Set by ${storage.fixedBy}`;
			if (error !== undefined) {
				all["storage.root_path"] = error;
			}
		}
		const licence = settings["gurobi.licence_file"];
		const licenceError =
			typeof licence === "string"
				? this.gurobiLicenceError(licence)
				: undefined;
		if (licenceError !== undefined) {
			all["gurobi.licence_file"] = licenceError;
		}
		const gitError = this.#checkGit(settings, changes);
		if (gitError !== undefined) {
			all["storage.warehouse_settings.git_path"] = gitError;
		}
		const checked = new Set([...SHOWN_KEYS, ...keysOf(changes)]);
		if (GUROBI_KEYS.some((key) => checked.has(key))) {
			for (const key of GUROBI_KEYS) {
				checked.add(key);
			}
		}
		return Object.fromEntries(
			Object.entries(all).filter(([key]) => checked.has(key as OwnedKey)),
		);
	}

	/** An install or a removal deletes the folder, and a licence file inside it. */
	gurobiLicenceError(licence: string): string | undefined {
		const gurobi = this.#options.gurobi;
		if (gurobi === undefined) {
			return undefined;
		}
		const { home, platform } = this.#options;
		const relative = path.relative(
			canonical(gurobi.solversFolder),
			canonical(expandHome(licence, home, platform)),
		);
		return relative !== "" && !leavesFolder(relative)
			? "Keep the licence file outside Conductor's Gurobi folder"
			: undefined;
	}

	/** The git the backend would run, when the save turns history on or names one. A bare
	 * name, which the backend looks up on its PATH, is left to the rollback. */
	#checkGit(
		settings: OwnedSettings,
		changes: Partial<OwnedSettings>,
	): string | undefined {
		const touched =
			Object.hasOwn(changes, "storage.warehouse_kind") ||
			Object.hasOwn(changes, "storage.warehouse_settings.git_path");
		if (!touched || settings["storage.warehouse_kind"] !== "GIT") {
			return undefined;
		}
		const program = settings["storage.warehouse_settings.git_path"];
		if (program === undefined) {
			return this.#options.isGitInstalled()
				? undefined
				: "Git is not installed. Install git, or choose the program.";
		}
		const expanded = expandHome(
			String(program),
			this.#options.home,
			this.#options.platform,
		);
		if (!expanded.includes("/") && !expanded.includes(path.sep)) {
			return undefined;
		}
		return isProgram(expanded) ? undefined : "No program at this path";
	}
}

const POLL_MS = 10_000;
const APPLY_FIRST = "Apply the waiting change first";
const CANNOT_ADD = "Gurobi cannot be added on this computer";
const ALREADY_INSTALLING = {
	outcome: "refused",
	message: "Gurobi is already being installed",
} as const;
const INSTALLING: SaveResult = { outcome: "installing" };
const ROLLED_BACK = "so Conductor went back to the previous settings.";

function isFile(file: string): boolean {
	try {
		return statSync(file).isFile();
	} catch {
		return false;
	}
}

function isFolder(folder: string): boolean {
	try {
		return statSync(folder).isDirectory();
	} catch {
		return false;
	}
}

/** The version in the name of `folder`, when it is a direct child of the solvers folder
 * that an install makes, and otherwise `undefined`; whether it exists is not checked.
 * Links are followed, so a path that reaches the folder another way still matches. */
function folderVersion(
	solversFolder: string,
	folder: string,
): string | undefined {
	const resolved = path.resolve(folder);
	return canonical(path.dirname(resolved)) === canonical(solversFolder)
		? parseGurobiFolderName(path.basename(resolved))?.version
		: undefined;
}

/** Whether `child` is `folder` or inside it. */
function isWithin(child: string, folder: string): boolean {
	return !leavesFolder(path.relative(folder, child));
}

function leavesFolder(relative: string): boolean {
	return (
		relative === ".." ||
		relative.startsWith(`..${path.sep}`) ||
		path.isAbsolute(relative)
	);
}

/** The real path of `folder`, or of its nearest existing ancestor with the rest joined
 * on, so a path that does not exist yet still compares equal to one that does. */
function canonical(folder: string): string {
	const resolved = path.resolve(folder);
	try {
		return realpathSync.native(resolved);
	} catch {
		const parent = path.dirname(resolved);
		return parent === resolved
			? resolved
			: path.join(canonical(parent), path.basename(resolved));
	}
}

function keysOf(changes: Partial<OwnedSettings>): OwnedKey[] {
	return Object.keys(changes) as OwnedKey[];
}

function describeResult(
	result: ApplyResult,
	keys: readonly OwnedKey[],
	file: string,
): SaveResult {
	switch (result.outcome) {
		case "applied":
		case "stopped":
			return { outcome: result.outcome };
		case "not written":
			return {
				outcome: result.outcome,
				message: `Conductor could not write ${file}, so it kept the previous settings.`,
			};
		case "not restored":
			return {
				outcome: result.outcome,
				message: `Conductor could not put back the previous settings in ${file}.`,
			};
		case "rolled back":
			return {
				outcome: result.outcome,
				message: describeRollback(result.error, keys),
			};
	}
}

function describeRollback(error: Error, keys: readonly OwnedKey[]): string {
	if (error instanceof RootInUseError) {
		return `Another Conductor is using that folder, ${ROLLED_BACK}`;
	}
	const names = joinNames([...new Set(keys.map((key) => SETTING_NAMES[key]))]);
	return error instanceof BackendStartError && isRefusalExit(error.exit)
		? `The server refused the new ${names}, ${ROLLED_BACK}`
		: `The server stopped as it started with the new ${names}, ${ROLLED_BACK}`;
}

function joinNames(names: readonly string[]): string {
	if (names.length === 0) {
		return "settings";
	}
	const last = names.at(-1) as string;
	return names.length === 1
		? last
		: `${names.slice(0, -1).join(", ")} and ${last}`;
}

const FILE_MANAGERS: Partial<Record<NodeJS.Platform, FileManager>> = {
	darwin: "Finder",
	win32: "Explorer",
};

function resolveFolder(
	folder: string,
	home: string,
	platform: NodeJS.Platform,
): string {
	return path.resolve(expandHome(folder, home, platform));
}
