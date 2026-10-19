import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { BackendCommand } from "./supervisor.ts";

export const BACKEND_VARIABLE = "TZ_PS_COMPOSER_DESKTOP_BACKEND";
export const ROOT_VARIABLE = "TZ_PS_COMPOSER_DESKTOP_ROOT";
export const CONFIG_VARIABLE = "TZ_PS_COMPOSER_CONFIG";
const DEFAULT_BACKEND = "tz-ps-composer";
const DEFAULT_ROOT = "tz-ps-composer";
const DEFAULT_CONFIG_FILE = "config.json";
const LOG_DIRECTORY = "logs";
const PAYLOAD_DIRECTORY = "payload";
const GIT_WAREHOUSE = "GIT";

export interface DesktopSettings {
	readonly backend: BackendCommand;
	readonly logDirectory: string;
}

export interface Installation {
	/** Where electron-builder puts `extraResources`: `process.resourcesPath`. */
	readonly resourcesPath: string;
	readonly home: string;
}

type ConfigDocument = Record<string, unknown>;

interface Bundle {
	readonly python: string;
	readonly git: string;
	readonly gitEnv: NodeJS.ProcessEnv;
}

/** The backend reads one config document, and refuses `--root` or `--port` beside one,
 * so both go into it. It is the one `serve` would read, `TZ_PS_COMPOSER_CONFIG` or else
 * `~/tz-ps-composer/config.json`, with the app's keys laid over it. One that cannot be
 * read is left for the backend to report. */
export function readSettings(
	env: NodeJS.ProcessEnv,
	installation: Installation,
): DesktopSettings {
	const override = env[BACKEND_VARIABLE] || undefined;
	const bundle =
		override === undefined
			? findBundle(installation.resourcesPath, env)
			: undefined;
	const root = env[ROOT_VARIABLE] || undefined;
	const document = readConfigDocument(env, installation.home);
	const args = ["serve", "--no-open", "--stop-on-stdin-close"];
	const backendEnv: NodeJS.ProcessEnv = { ...env };
	let storage: ConfigDocument = {};
	if (document === undefined) {
		args.push("--port", "0");
		if (root !== undefined) {
			args.push("--root", root);
		}
	} else {
		storage = { ...asMapping(document.storage) };
		if (root !== undefined) {
			storage.root_path = root;
		}
		const usesGit = (storage.warehouse_kind ?? GIT_WAREHOUSE) === GIT_WAREHOUSE;
		if (bundle !== undefined && usesGit && storage.git_path === undefined) {
			storage.git_path = bundle.git;
			Object.assign(backendEnv, bundle.gitEnv);
		}
		const configured: ConfigDocument = {
			...document,
			http_server: { ...asMapping(document.http_server), port: 0 },
		};
		if (Object.keys(storage).length > 0) {
			configured.storage = storage;
		}
		backendEnv[CONFIG_VARIABLE] = JSON.stringify(configured);
	}
	const configuredRoot =
		typeof storage.root_path === "string"
			? expandHome(storage.root_path, installation.home)
			: root;
	return {
		backend:
			bundle === undefined
				? { command: override ?? DEFAULT_BACKEND, args, env: backendEnv }
				: {
						command: bundle.python,
						// Isolated, so no PYTHON* variable or user site reaches it; no bytecode
						// written, so a signed bundle is never modified.
						args: ["-I", "-B", "-m", "tz_ps_app", ...args],
						env: backendEnv,
					},
		logDirectory: path.join(
			configuredRoot ?? path.join(installation.home, DEFAULT_ROOT),
			LOG_DIRECTORY,
		),
	};
}

/** The layout `scripts/payload.ts` builds. The git environment is what dugite sets: this
 * git was not built to find its own helpers and templates from where it lies. */
function findBundle(
	resourcesPath: string,
	env: NodeJS.ProcessEnv,
): Bundle | undefined {
	const payload = path.join(resourcesPath, PAYLOAD_DIRECTORY);
	const gitRoot = path.join(payload, "git");
	if (process.platform === "win32") {
		const python = path.join(payload, "python", "python.exe");
		if (!existsSync(python)) {
			return undefined;
		}
		const mingw = path.join(gitRoot, "mingw64");
		const pathKey =
			Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
		return {
			python,
			git: path.join(gitRoot, "cmd", "git.exe"),
			gitEnv: {
				GIT_EXEC_PATH: path.join(mingw, "libexec", "git-core"),
				[pathKey]: [
					path.join(mingw, "bin"),
					path.join(mingw, "usr", "bin"),
					env[pathKey],
				].join(path.delimiter),
			},
		};
	}
	const python = path.join(payload, "python", "bin", "python3");
	if (!existsSync(python)) {
		return undefined;
	}
	return {
		python,
		git: path.join(gitRoot, "bin", "git"),
		gitEnv: {
			GIT_EXEC_PATH: path.join(gitRoot, "libexec", "git-core"),
			GIT_TEMPLATE_DIR: path.join(gitRoot, "share", "git-core", "templates"),
			...(process.platform === "linux" ? { PREFIX: gitRoot } : {}),
		},
	};
}

function readConfigDocument(
	env: NodeJS.ProcessEnv,
	home: string,
): ConfigDocument | undefined {
	const raw = env[CONFIG_VARIABLE];
	try {
		if (raw !== undefined) {
			try {
				return asDocument(JSON.parse(raw));
			} catch {
				return parseDocument(readFileSync(expandHome(raw, home), "utf8"));
			}
		}
		const file = path.join(home, DEFAULT_ROOT, DEFAULT_CONFIG_FILE);
		return existsSync(file) ? parseDocument(readFileSync(file, "utf8")) : {};
	} catch {
		return undefined;
	}
}

function parseDocument(text: string): ConfigDocument | undefined {
	return asDocument(text.trim() === "" ? {} : JSON.parse(text));
}

function asDocument(value: unknown): ConfigDocument | undefined {
	if (!isMapping(value)) {
		return undefined;
	}
	for (const section of ["storage", "http_server"]) {
		if (value[section] !== undefined && !isMapping(value[section])) {
			return undefined;
		}
	}
	return value;
}

function asMapping(value: unknown): ConfigDocument {
	return isMapping(value) ? value : {};
}

function isMapping(value: unknown): value is ConfigDocument {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expandHome(value: string, home: string): string {
	return value === "~" || value.startsWith("~/")
		? path.join(home, value.slice(1))
		: value;
}
