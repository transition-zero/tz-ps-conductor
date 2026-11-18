import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
	CONFIG_VARIABLE,
	DEFAULT_ROOT,
	expandHome,
	FORMER_DEFAULT_ROOT,
	isMapping,
	readConfigSource,
} from "./config-document.ts";
import { ROOT_VARIABLE } from "./settings.ts";
import { type BackendCommand, ROOT_IN_USE_EXIT_CODE } from "./supervisor.ts";

// A guard against a hang only: the move waits for another process that is moving.
const MIGRATE_TIMEOUT_MS = 120_000;

/** `in-use` when another Conductor holds the old folder, which then stays where it is. */
export type RootMigration = "not-needed" | "migrated" | "in-use" | Error;

/** Runs `tz-ps-conductor migrate-root`, which holds the move's rules, before anything
 * reads the config file. Only when the old default folder exists and the new one does
 * not, so most launches start no extra process; the backend logs that the old folder
 * remains each time it starts beside a new one. */
export function migrateDefaultRoot(
	program: BackendCommand,
	env: NodeJS.ProcessEnv,
	home: string,
): RootMigration {
	if (
		env[ROOT_VARIABLE] ||
		isRootNamedByVariable(env, home) ||
		!existsSync(expandHome(FORMER_DEFAULT_ROOT, home)) ||
		existsSync(expandHome(DEFAULT_ROOT, home))
	) {
		return "not-needed";
	}
	const result = spawnSync(program.command, [...program.args, "migrate-root"], {
		env,
		stdio: ["ignore", "inherit", "inherit"],
		timeout: MIGRATE_TIMEOUT_MS,
		killSignal: "SIGKILL",
	});
	if (result.error !== undefined) {
		return result.error;
	}
	if (result.status === ROOT_IN_USE_EXIT_CODE) {
		return "in-use";
	}
	return result.status === 0
		? "migrated"
		: new Error(
				`tz-ps-conductor migrate-root exited with code ${result.status}`,
			);
}

/** The backend moves nothing under such a document either; this only saves the process.
 * One that cannot be read is left for `serve` to report. */
function isRootNamedByVariable(env: NodeJS.ProcessEnv, home: string): boolean {
	if (env[CONFIG_VARIABLE] === undefined) {
		return false;
	}
	const source = readConfigSource(env, home);
	if (source.kind === "unreadable" || source.document === undefined) {
		return true;
	}
	const storage = source.document.storage;
	return isMapping(storage) && Object.hasOwn(storage, "root_path");
}
