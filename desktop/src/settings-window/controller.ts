import path from "node:path";
import {
	applyChanges,
	type ConfigDocument,
	calculateSolveMemory,
	checkStorageFolder,
	DEFAULT_ROOT,
	expandHome,
	type Machine,
	type OwnedKey,
	type OwnedSettings,
	readConfigSource,
	readOwnedSettings,
	validateSettings,
	writeConfigDocument,
} from "../config-document.ts";
import { ROOT_VARIABLE } from "../settings.ts";
import {
	type ApplyResult,
	applySettings,
	type KeptDocument,
	keepDocument,
	type RestartableBackend,
} from "../settings-apply.ts";
import { RootInUseError } from "../supervisor.ts";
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
	"storage.git_path",
	"durable.worker_concurrency",
	"compute.solve_memory_fraction",
	"compute.solve_memory_limit_bytes",
	"logging.file",
	"logging.file.level",
	"telemetry.enabled",
	"telemetry.endpoint",
	"durable.max_attempts",
	"durable.backoff_seconds",
	"durable.backoff_rate",
];

export interface SettingsControllerOptions {
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly platform: NodeJS.Platform;
	readonly machine: Machine;
	readonly backend: RestartableBackend;
	/** Runs queued or running; `undefined` while the backend is down. */
	countRuns(): Promise<number | undefined>;
	/** Called as an apply begins, before the backend stops. */
	onApplying(): void;
	onPending: PendingListener;
	/** How often a pending restart counts the runs; 10 s by default. */
	readonly pollMs?: number;
}

interface PendingRestart {
	readonly file: string;
	readonly document: ConfigDocument;
	/** The file before the first of the waiting saves, to roll back to. */
	readonly kept: KeptDocument;
	readonly shown: Pending;
}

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
		const settings = readOwnedSettings(
			source.kind === "unreadable" ? {} : (source.document ?? {}),
		);
		return {
			access,
			settings,
			machine,
			storage: this.#storage(settings),
			fileManager: FILE_MANAGERS[platform] ?? "Files",
			...(this.#pending === undefined ? {} : { pending: this.#pending.shown }),
		};
	}

	check(changes: Partial<OwnedSettings>): SettingsCheck {
		const source = readConfigSource(this.#options.env, this.#options.home);
		const document =
			source.kind === "unreadable" ? {} : (source.document ?? {});
		const settings = readOwnedSettings(this.#apply(document, changes));
		const { memoryBytes } = this.#options.machine;
		const limit = settings["compute.solve_memory_limit_bytes"];
		const memory =
			limit === undefined
				? calculateSolveMemory(
						memoryBytes,
						settings["compute.solve_memory_fraction"],
						settings["durable.worker_concurrency"],
					)
				: { solveBytes: limit, overcommitted: false };
		return {
			errors: this.#errors(document, changes),
			solveBytes: memory.solveBytes,
			overcommitted: memory.overcommitted,
		};
	}

	/** Saves one change set at a time, in the order asked. */
	save(
		changes: Partial<OwnedSettings>,
		restartNow: boolean,
	): Promise<SaveResult> {
		return this.#queue(() => this.#save(changes, restartNow));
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

	async #save(
		changes: Partial<OwnedSettings>,
		restartNow: boolean,
	): Promise<SaveResult> {
		const { env, home, backend, countRuns, onApplying } = this.#options;
		const source = readConfigSource(env, home);
		if (source.kind !== "file") {
			return { outcome: "read-only" };
		}
		const errors = this.#errors(source.document, changes);
		if (Object.keys(errors).length > 0) {
			return { outcome: "invalid", errors };
		}
		if (!restartNow) {
			const count = (await countRuns()) ?? 0;
			if (count > 0) {
				return { outcome: "runs in progress", count };
			}
		}
		const kept = this.#pending?.kept;
		this.dropPending();
		onApplying();
		return saveResult(
			await applySettings(
				backend,
				source.path,
				this.#apply(source.document, changes),
				kept,
			),
		);
	}

	async #saveWhenFinished(
		changes: Partial<OwnedSettings>,
	): Promise<SaveResult> {
		const { env, home } = this.#options;
		const source = readConfigSource(env, home);
		if (source.kind !== "file") {
			return { outcome: "read-only" };
		}
		const errors = this.#errors(source.document, changes);
		if (Object.keys(errors).length > 0) {
			return { outcome: "invalid", errors };
		}
		const kept = this.#pending?.kept ?? keepDocument(source.path);
		const document = this.#apply(source.document, changes);
		writeConfigDocument(source.path, document);
		const shown = await this.#waitingFor();
		this.#pending = { file: source.path, document, kept, shown };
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
		const current = readConfigSource(this.#options.env, this.#options.home);
		let result: SaveResult;
		try {
			result = saveResult(
				await applySettings(
					this.#options.backend,
					pending.file,
					current.kind === "file" ? current.document : pending.document,
					pending.kept,
				),
			);
		} catch (error) {
			result = { outcome: "rolled back", message: (error as Error).message };
		}
		this.#options.onPending(undefined, result);
	}

	#storage(settings: OwnedSettings): StorageView {
		const { env, home } = this.#options;
		const fixed = env[ROOT_VARIABLE] || undefined;
		const named = settings["storage.root_path"];
		const defaultFolder = resolveFolder(DEFAULT_ROOT, home);
		return fixed === undefined
			? {
					folder:
						typeof named === "string"
							? resolveFolder(named, home)
							: defaultFolder,
					defaultFolder,
				}
			: {
					folder: resolveFolder(fixed, home),
					defaultFolder,
					fixedBy: ROOT_VARIABLE,
				};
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

	/** Checks the document as `changes` would leave it. */
	#errors(
		document: ConfigDocument,
		changes: Partial<OwnedSettings>,
	): SettingsErrors {
		const all: SettingsErrors = validateSettings(
			readOwnedSettings(this.#apply(document, changes)),
			this.#options.machine,
		);
		const folder = changes["storage.root_path"];
		if (folder !== undefined) {
			const storage = this.#storage(readOwnedSettings(document));
			const error =
				storage.fixedBy === undefined
					? checkStorageFolder(folder, storage.folder, this.#options.home)
					: `Set by ${storage.fixedBy}`;
			if (error !== undefined) {
				all["storage.root_path"] = error;
			}
		}
		const checked = new Set([
			...SHOWN_KEYS,
			...(Object.keys(changes) as OwnedKey[]),
		]);
		return Object.fromEntries(
			Object.entries(all).filter(([key]) => checked.has(key as OwnedKey)),
		);
	}
}

const POLL_MS = 10_000;

function saveResult(result: ApplyResult): SaveResult {
	if (result.outcome === "rolled back") {
		return {
			outcome: "rolled back",
			message:
				result.error instanceof RootInUseError
					? "That folder is in use by another Composer"
					: result.error.message,
		};
	}
	return { outcome: result.outcome };
}

const FILE_MANAGERS: Partial<Record<NodeJS.Platform, FileManager>> = {
	darwin: "Finder",
	win32: "Explorer",
};

function resolveFolder(folder: string, home: string): string {
	return path.resolve(expandHome(folder, home));
}
