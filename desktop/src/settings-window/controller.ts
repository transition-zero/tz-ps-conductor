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
} from "../config-document.ts";
import { ROOT_VARIABLE } from "../settings.ts";
import { applySettings, type RestartableBackend } from "../settings-apply.ts";
import { RootInUseError } from "../supervisor.ts";
import type {
	FileManager,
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
	/** Runs queued or running; 0 while the backend is down. */
	countRuns(): Promise<number>;
	/** Called as an apply begins, before the backend stops. */
	onApplying(): void;
}

/** What the settings page's IPC handlers answer. Each call reads the document again, so
 * a hand edit since the window opened is not lost. */
export class SettingsController {
	readonly #options: SettingsControllerOptions;
	#saving: Promise<unknown> = Promise.resolve();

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
		const saved = this.#saving.then(() => this.#save(changes, restartNow));
		this.#saving = saved.catch(() => {});
		return saved;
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
			const count = await countRuns();
			if (count > 0) {
				return { outcome: "runs in progress", count };
			}
		}
		onApplying();
		const result = await applySettings(
			backend,
			source.path,
			this.#apply(source.document, changes),
		);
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

const FILE_MANAGERS: Partial<Record<NodeJS.Platform, FileManager>> = {
	darwin: "Finder",
	win32: "Explorer",
};

function resolveFolder(folder: string, home: string): string {
	return path.resolve(expandHome(folder, home));
}
