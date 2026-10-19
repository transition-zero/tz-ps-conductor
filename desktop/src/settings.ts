import { homedir } from "node:os";
import path from "node:path";
import type { BackendCommand } from "./supervisor.ts";

export const BACKEND_VARIABLE = "TZ_PS_COMPOSER_DESKTOP_BACKEND";
export const ROOT_VARIABLE = "TZ_PS_COMPOSER_DESKTOP_ROOT";
const DEFAULT_BACKEND = "tz-ps-composer";
const DEFAULT_ROOT = "tz-ps-composer";
const LOG_DIRECTORY = "logs";

export interface DesktopSettings {
	readonly backend: BackendCommand;
	readonly logDirectory: string;
}

/** With no root set, `serve` picks its own default, `~/tz-ps-composer`, which a `serve`
 * started by hand shares. */
export function readSettings(env: NodeJS.ProcessEnv): DesktopSettings {
	const root = env[ROOT_VARIABLE] || undefined;
	const args = ["serve", "--no-open", "--port", "0", "--stop-on-stdin-close"];
	if (root !== undefined) {
		args.push("--root", root);
	}
	return {
		backend: { command: env[BACKEND_VARIABLE] || DEFAULT_BACKEND, args, env },
		logDirectory: path.join(
			root ?? path.join(homedir(), DEFAULT_ROOT),
			LOG_DIRECTORY,
		),
	};
}
