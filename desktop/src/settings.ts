import { spawnSync } from "node:child_process";
import {
	accessSync,
	constants,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PathCache } from "./path-cache.ts";
import type { BackendLaunch } from "./supervisor.ts";

export const BACKEND_VARIABLE = "TZ_PS_COMPOSER_DESKTOP_BACKEND";
export const ROOT_VARIABLE = "TZ_PS_COMPOSER_DESKTOP_ROOT";
export const CONFIG_VARIABLE = "TZ_PS_COMPOSER_CONFIG";
const DEFAULT_BACKEND = "tz-ps-composer";
const DEFAULT_ROOT = "tz-ps-composer";
const DEFAULT_CONFIG_FILE = "config.json";
const LOG_DIRECTORY = "logs";
const PAYLOAD_DIRECTORY = "payload";
const LOGIN_SHELL_TIMEOUT_MS = 15_000;
const PATH_FILE_VARIABLE = "TZ_PS_COMPOSER_PATH_FILE";
// Homebrew's prefixes on Apple silicon and on Intel.
const FALLBACK_PATH_DIRECTORIES = ["/opt/homebrew/bin", "/usr/local/bin"];

export interface DesktopSettings {
	readonly backend: BackendLaunch;
	readonly logDirectory: string;
}

export interface Installation {
	/** Where electron-builder puts `extraResources`: `process.resourcesPath`. */
	readonly resourcesPath: string;
	readonly home: string;
	readonly platform: NodeJS.Platform;
	/** Where the login shell's PATH is kept between starts; none reads the shell every time. */
	readonly loginPath?: PathCache;
}

type ConfigDocument = Record<string, unknown>;

/** The backend reads one config document, and refuses `--root` or `--port` beside one,
 * so both go into it, the port at each launch. It is the one `serve` would read, `TZ_PS_COMPOSER_CONFIG` or else
 * `~/tz-ps-composer/config.json`, with the app's keys laid over it. One that cannot be
 * read is left for the backend to report. */
export function readSettings(
	env: NodeJS.ProcessEnv,
	installation: Installation,
): DesktopSettings {
	const override = env[BACKEND_VARIABLE] || undefined;
	const python =
		override === undefined
			? findPython(installation.resourcesPath, installation.platform)
			: undefined;
	const root = env[ROOT_VARIABLE] || undefined;
	const document = readConfigDocument(env, installation.home);
	const serve = ["serve", "--no-open", "--stop-on-stdin-close"];
	const backendEnv: NodeJS.ProcessEnv = { ...env };
	if (installation.platform === "darwin") {
		backendEnv.PATH = loginShellPath(env, installation.loginPath);
	}
	const storage: ConfigDocument = { ...asMapping(document?.storage) };
	if (root !== undefined) {
		storage.root_path = root;
	}
	const atPort = (port: number) => {
		if (document === undefined && env[CONFIG_VARIABLE] !== undefined) {
			return { args: [], env: backendEnv };
		}
		if (document === undefined) {
			const flags = ["--port", String(port)];
			return {
				args: root === undefined ? flags : [...flags, "--root", root],
				env: backendEnv,
			};
		}
		const configured: ConfigDocument = {
			...document,
			http_server: { ...asMapping(document.http_server), port },
		};
		if (Object.keys(storage).length > 0) {
			configured.storage = storage;
		}
		return {
			args: [],
			env: { ...backendEnv, [CONFIG_VARIABLE]: JSON.stringify(configured) },
		};
	};
	const configuredRoot =
		typeof storage.root_path === "string"
			? expandHome(storage.root_path, installation.home)
			: root;
	return {
		backend: (port) => {
			const { args, env } = atPort(port);
			return python === undefined
				? {
						command: override ?? DEFAULT_BACKEND,
						args: [...serve, ...args],
						env,
					}
				: {
						command: python,
						// Isolated, so no PYTHON* variable or user site reaches it; no bytecode
						// written, so a signed bundle is never modified.
						args: ["-I", "-B", "-m", "tz_ps_app", ...serve, ...args],
						env,
					};
		},
		logDirectory: path.join(
			configuredRoot ?? path.join(installation.home, DEFAULT_ROOT),
			LOG_DIRECTORY,
		),
	};
}

/** The layout `scripts/payload.ts` builds. */
function findPython(
	resourcesPath: string,
	platform: NodeJS.Platform,
): string | undefined {
	const python =
		platform === "win32"
			? path.join(resourcesPath, PAYLOAD_DIRECTORY, "python", "python.exe")
			: path.join(resourcesPath, PAYLOAD_DIRECTORY, "python", "bin", "python3");
	return existsSync(python) ? python : undefined;
}

/** An app opened from Finder inherits launchd's PATH, `/usr/bin:/bin:/usr/sbin:/sbin`, so
 * a git from Homebrew or elsewhere is invisible to the backend; the login shell's PATH
 * finds it. A shell takes seconds to start, so its PATH is cached per app version and
 * read again when the cached one has no git, which a user may have installed since. A
 * shell that fails or hangs gets the inherited PATH and Homebrew's directories, and
 * that is not cached. */
function loginShellPath(env: NodeJS.ProcessEnv, cache?: PathCache): string {
	const cached = cache?.recall();
	if (cached !== undefined && hasGit(cached)) {
		return cached;
	}
	const found = readLoginShellPath(env);
	if (found !== undefined) {
		cache?.remember(found);
		return found;
	}
	const inherited = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
	return [
		...inherited,
		...FALLBACK_PATH_DIRECTORIES.filter(
			(directory) => !inherited.includes(directory),
		),
	].join(path.delimiter);
}

/** `printenv` rather than `$PATH`, which fish prints as a list. Written to a file, not a
 * pipe: a job the shell's profile starts in the background inherits the pipe, and
 * `spawnSync` would wait for it to close, up to the timeout. */
function readLoginShellPath(env: NodeJS.ProcessEnv): string | undefined {
	let directory: string | undefined;
	try {
		directory = mkdtempSync(path.join(tmpdir(), "tz-ps-composer-path-"));
		const file = path.join(directory, "path");
		spawnSync(
			env.SHELL || "/bin/zsh",
			["-ilc", `/usr/bin/printenv PATH > "$${PATH_FILE_VARIABLE}"`],
			{
				env: { ...env, [PATH_FILE_VARIABLE]: file },
				stdio: "ignore",
				timeout: LOGIN_SHELL_TIMEOUT_MS,
				killSignal: "SIGKILL",
			},
		);
		return readFileSync(file, "utf8").trim() || undefined;
	} catch {
		return undefined;
	} finally {
		if (directory !== undefined) {
			rmSync(directory, { recursive: true, force: true });
		}
	}
}

/** Looks for an executable `git` rather than running one. `/usr/bin/git` is a stub until
 * the Command Line Tools are installed, and running it asks the user to install them, so
 * it counts only when `xcode-select -p` finds them. */
function hasGit(searchPath: string): boolean {
	return searchPath
		.split(path.delimiter)
		.filter(Boolean)
		.some((directory) => {
			try {
				accessSync(path.join(directory, "git"), constants.X_OK);
			} catch {
				return false;
			}
			return directory !== "/usr/bin" || commandLineToolsInstalled();
		});
}

function commandLineToolsInstalled(): boolean {
	return (
		spawnSync("/usr/bin/xcode-select", ["-p"], { stdio: "ignore" }).status === 0
	);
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
