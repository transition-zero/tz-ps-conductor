import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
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

// Twice the backend's own wait for another process that is moving, so that wait ends first.
const MIGRATE_TIMEOUT_MS = 120_000;
const CONFIG_ERROR_EXIT_CODE = 2;
const ERROR_LINE = /^\S+: error: (.*)$/m;

/** A refusal leaves the start to stop: `in-use` and `failed` say the old folder is
 * whole where it was, `config-error` that the folder may already have moved. `detail` is
 * the backend's own reason, and `log` the file that holds all it printed. */
export type RootMigration =
	| { readonly outcome: "not-needed" | "migrated" }
	| {
			readonly outcome: "in-use" | "config-error" | "failed";
			readonly detail: string;
			readonly log: string;
	  };

/** Runs `tz-ps-conductor migrate-root`, which holds the move's rules, before anything
 * reads the config file, writing what it prints to `log` as well. Only when the old
 * default folder exists and the new one does not, so most launches start no extra
 * process; the backend logs that the old folder remains each time it starts beside a new
 * one. `env` is the backend's own, so the same Python and PATH run it. */
export function migrateDefaultRoot(
	program: BackendCommand,
	env: NodeJS.ProcessEnv,
	home: string,
	log: string,
): RootMigration {
	if (
		env[ROOT_VARIABLE] ||
		isRootNamedByVariable(env, home) ||
		!existsSync(expandHome(FORMER_DEFAULT_ROOT, home)) ||
		existsSync(expandHome(DEFAULT_ROOT, home))
	) {
		return { outcome: "not-needed" };
	}
	console.log(
		`Moving ${expandHome(FORMER_DEFAULT_ROOT, home)} to ${expandHome(DEFAULT_ROOT, home)}`,
	);
	const result = spawnSync(program.command, [...program.args, "migrate-root"], {
		env,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: MIGRATE_TIMEOUT_MS,
		killSignal: "SIGKILL",
	});
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
	process.stderr.write(output);
	try {
		writeFileSync(log, output);
	} catch {}
	if (result.error === undefined && result.status === 0) {
		return { outcome: "migrated" };
	}
	const detail =
		result.error?.message ??
		ERROR_LINE.exec(output)?.[1] ??
		`tz-ps-conductor migrate-root exited with code ${result.status}`;
	const outcome =
		result.status === ROOT_IN_USE_EXIT_CODE
			? "in-use"
			: result.status === CONFIG_ERROR_EXIT_CODE
				? "config-error"
				: "failed";
	return { outcome, detail, log };
}

/** Only a document that reads and names a root: the backend moves nothing under it
 * either, so this only saves the process. Any other runs the move, and the backend
 * refuses what it cannot read. */
function isRootNamedByVariable(env: NodeJS.ProcessEnv, home: string): boolean {
	if (env[CONFIG_VARIABLE] === undefined) {
		return false;
	}
	const source = readConfigSource(env, home);
	if (source.kind === "unreadable" || source.document === undefined) {
		return false;
	}
	const storage = source.document.storage;
	return isMapping(storage) && Object.hasOwn(storage, "root_path");
}
