import path from "node:path";
import {
	applyChanges,
	type ConfigDocument,
	type ConfigSource,
	calculateSolveMemory,
	checkStorageFolder,
	DEFAULT_ROOT,
	describeSolvesRange,
	expandHome,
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
	Pending,
	PendingListener,
	SaveResult,
	SettingsCheck,
	SettingsErrors,
	SettingsView,
	StorageView,
} from "./bridge.ts";

/** The keys the window has a control for. A save is refused on an error in one of
 * these, or in a key it changes; a bad hand edit elsewhere is left to the rollback. */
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
	"durable.max_attempts",
	"durable.backoff_seconds",
	"durable.backoff_rate",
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
	"mcp.enabled": "Let AI clients connect",
	"durable.max_attempts": "Tries",
	"durable.backoff_seconds": "First wait",
	"durable.backoff_rate": "Multiply each wait by",
};

export interface SettingsControllerOptions {
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly platform: NodeJS.Platform;
	readonly machine: Machine;
	readonly backend: RestartableBackend;
	/** Runs queued or running; `undefined` while the backend is down. */
	countRuns(): Promise<number | undefined>;
	/** Whether the backend finds a git with no `storage.warehouse_settings.git_path`. */
	isGitInstalled(): boolean;
	/** Called as an apply begins, before the backend stops. */
	onApplying(): void;
	onPending: PendingListener;
	/** The running backend's origin; `undefined` while it is down. */
	backendOrigin(): string | undefined;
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
	readonly shown: Pending;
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

	constructor(options: SettingsControllerOptions) {
		this.#options = options;
	}

	view(): SettingsView {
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
			...(this.#pending === undefined ? {} : { pending: this.#pending.shown }),
			...(origin === undefined ? {} : { mcpUrl: `${origin}/api/mcp` }),
		};
	}

	check(changes: Partial<OwnedSettings>): SettingsCheck {
		const source = readConfigSource(this.#options.env, this.#options.home);
		const document =
			source.kind === "unreadable" ? {} : (source.document ?? {});
		const settings = readOwnedSettings(this.#apply(document, changes));
		const { memoryBytes } = this.#options.machine;
		const limit = settings["compute.solve_memory_limit_bytes"];
		const solves = settings["durable.worker_concurrency"];
		const memory =
			settings["compute.solve_memory_unlimited"] === true
				? { solveBytes: undefined, overcommitted: false }
				: limit === undefined
					? calculateSolveMemory(
							memoryBytes,
							settings["compute.solve_memory_fraction"],
							solves,
						)
					: {
							solveBytes: limit,
							overcommitted: isOvercommitted(memoryBytes, solves, limit),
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
		return this.#queue(async () => {
			const source = this.#writableSource(changes);
			return "outcome" in source ? source : this.#applyNow(source, changes);
		});
	}

	/** A second save while one waits writes over it, and keeps the one restart. */
	saveWhenFinished(changes: Partial<OwnedSettings>): Promise<SaveResult> {
		return this.#queue(() => this.#saveWhenFinished(changes));
	}

	dropPending(): void {
		clearTimeout(this.#poll);
		this.#poll = undefined;
		this.#pending = undefined;
	}

	#queue<T>(task: () => Promise<T>): Promise<T> {
		const done = this.#saving.then(task);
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
		const result = await applySettings(
			this.#options.backend,
			source.path,
			this.#apply(source.document, changes),
			pending?.kept,
		);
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
		try {
			writeConfigDocument(source.path, this.#apply(source.document, changes));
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
		this.#options.onPending(
			undefined,
			describeResult(result, pending.keys, pending.file),
		);
	}

	#storage(document: ConfigDocument): Omit<StorageView, "gitFound"> {
		const { env, home } = this.#options;
		const folder = path.resolve(readStorageRoot(document, env, home));
		const defaultFolder = resolveFolder(DEFAULT_ROOT, home);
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
			resolveFolder(folder, this.#options.home) ===
				resolveFolder(DEFAULT_ROOT, this.#options.home);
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
		const all: SettingsErrors = validateSettings(settings, machine);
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
		const gitError = this.#checkGit(settings, changes);
		if (gitError !== undefined) {
			all["storage.warehouse_settings.git_path"] = gitError;
		}
		const checked = new Set([...SHOWN_KEYS, ...keysOf(changes)]);
		return Object.fromEntries(
			Object.entries(all).filter(([key]) => checked.has(key as OwnedKey)),
		);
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
		const expanded = expandHome(String(program), this.#options.home);
		if (!expanded.includes("/") && !expanded.includes(path.sep)) {
			return undefined;
		}
		return isProgram(expanded) ? undefined : "No program at this path";
	}
}

const POLL_MS = 10_000;
const ROLLED_BACK = "so Conductor went back to the previous settings.";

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

function resolveFolder(folder: string, home: string): string {
	return path.resolve(expandHome(folder, home));
}
