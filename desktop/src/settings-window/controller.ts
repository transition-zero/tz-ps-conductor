import {
	applyChanges,
	type ConfigDocument,
	calculateSolveMemory,
	type Machine,
	type OwnedKey,
	type OwnedSettings,
	readConfigSource,
	readOwnedSettings,
	validateSettings,
} from "../config-document.ts";
import { applySettings, type RestartableBackend } from "../settings-apply.ts";
import { RootInUseError } from "../supervisor.ts";
import type {
	SaveResult,
	SettingsCheck,
	SettingsErrors,
	SettingsView,
} from "./bridge.ts";

/** The keys the window has a control for. A save is refused on an error in one of
 * these, or in a key it changes; a bad hand edit elsewhere is left to the rollback. */
const SHOWN_KEYS: readonly OwnedKey[] = [
	"durable.worker_concurrency",
	"compute.solve_memory_fraction",
	"compute.solve_memory_limit_bytes",
];

export interface SettingsControllerOptions {
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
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
		const { env, home, machine } = this.#options;
		const source = readConfigSource(env, home);
		const access =
			source.kind === "file"
				? { kind: source.kind, path: source.path }
				: source.kind === "unreadable"
					? { kind: source.kind, path: source.path, error: source.error }
					: source.error === undefined
						? { kind: source.kind }
						: { kind: source.kind, error: source.error };
		return {
			access,
			settings: readOwnedSettings(
				source.kind === "unreadable" ? {} : (source.document ?? {}),
			),
			machine,
		};
	}

	check(changes: Partial<OwnedSettings>): SettingsCheck {
		const settings = { ...this.view().settings, ...changes };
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
			errors: this.#errors(settings, changes),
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
		const errors = this.#errors(
			{ ...readOwnedSettings(source.document), ...changes },
			changes,
		);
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
		const document: ConfigDocument = applyChanges(source.document, changes);
		const result = await applySettings(backend, source.path, document);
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

	#errors(
		settings: OwnedSettings,
		changes: Partial<OwnedSettings>,
	): SettingsErrors {
		const all = validateSettings(settings, this.#options.machine);
		const checked = new Set([
			...SHOWN_KEYS,
			...(Object.keys(changes) as OwnedKey[]),
		]);
		return Object.fromEntries(
			Object.entries(all).filter(([key]) => checked.has(key as OwnedKey)),
		);
	}
}
