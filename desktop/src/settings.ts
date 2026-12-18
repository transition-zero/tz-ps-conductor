import { spawnSync } from "node:child_process";
import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	CONFIG_VARIABLE,
	type ConfigDocument,
	DEFAULT_ROOT,
	expandHome,
	isMapping,
	readConfigSource,
	withAppDefaults,
} from "./config-document.ts";
import { desktopLogName } from "./desktop-log.ts";
import type { PathCache } from "./path-cache.ts";
import type { BackendCommand, BackendLaunch } from "./supervisor.ts";

export const BACKEND_VARIABLE = "TZ_PS_CONDUCTOR_DESKTOP_BACKEND";
export const ROOT_VARIABLE = "TZ_PS_CONDUCTOR_DESKTOP_ROOT";
export const USAGE_EVENTS_VARIABLE = "TZ_PS_CONDUCTOR_USAGE_EVENTS";
export const USAGE_APP_TOKEN_VARIABLE = "TZ_PS_CONDUCTOR_USAGE_APP_TOKEN";
export { CONFIG_VARIABLE };

const DEFAULT_BACKEND = "tz-ps-conductor";
const LOG_DIRECTORY = "logs";
const PAYLOAD_DIRECTORY = "payload";
const LOGIN_SHELL_TIMEOUT_MS = 15_000;
const PATH_FILE_VARIABLE = "TZ_PS_CONDUCTOR_PATH_FILE";
// Homebrew's prefixes on Apple silicon and on Intel.
const FALLBACK_PATH_DIRECTORIES = ["/opt/homebrew/bin", "/usr/local/bin"];

export interface DesktopSettings {
	readonly backend: BackendLaunch;
	/** Whether the backend finds a git on its PATH. */
	isGitInstalled(): boolean;
	/** Read from the document as it is now, as each launch is. */
	readonly logDirectory: string;
	/** In `logDirectory`. */
	readonly desktopLog: string;
}

export interface UsageEvents {
	readonly token: string | undefined;
	/** The choice this launch sends under, taken once for each launch. */
	takeChoice(): boolean;
}

export interface Installation {
	/** Where electron-builder puts `extraResources`: `process.resourcesPath`. */
	readonly resourcesPath: string;
	readonly home: string;
	readonly platform: NodeJS.Platform;
	/** Where the login shell's PATH is kept between starts; none reads the shell every time. */
	readonly loginPath?: PathCache;
}

/** The backend reads one config document, and refuses `--root` or `--port` beside one,
 * so both go into it, the port at each launch. It is the one `serve` would read, `TZ_PS_CONDUCTOR_CONFIG` or else
 * `~/tz-ps-conductor/config.json`, read again at each launch, with the app's keys laid
 * over it. One that cannot be read is left for the backend to report. */
export function readSettings(
	env: NodeJS.ProcessEnv,
	installation: Installation,
	usageEvents?: UsageEvents,
): DesktopSettings {
	const program = findBackendProgram(env, installation);
	const root = env[ROOT_VARIABLE] || undefined;
	const serve = ["serve", "--no-open", "--stop-on-stdin-close"];
	const backendEnv: NodeJS.ProcessEnv = { ...env };
	if (installation.platform === "darwin") {
		backendEnv.PATH = loginShellPath(env, installation.loginPath);
	}
	const readDocument = () => {
		const source = readConfigSource(env, installation.home);
		return source.kind === "unreadable" ? undefined : source.document;
	};
	const storageOf = (document: ConfigDocument | undefined): ConfigDocument => {
		const storage: ConfigDocument = { ...asMapping(document?.storage) };
		if (root !== undefined) {
			storage.root_path = root;
		}
		return storage;
	};
	const rootOf = (document: ConfigDocument | undefined): string =>
		readStorageRoot(document, env, installation.home);
	const logFileOf = (
		document: ConfigDocument | undefined,
	): { directory: string; file: string | undefined } => {
		const named = asMapping(asMapping(document?.logging).file).path;
		const root = rootOf(document);
		if (typeof named !== "string") {
			return { directory: path.join(root, LOG_DIRECTORY), file: undefined };
		}
		const file = path.resolve(root, expandHome(named, installation.home));
		return { directory: path.dirname(file), file };
	};
	// The backend reads a relative `logging.file.path` against its working folder, so it
	// starts in the storage root. A root that cannot be made is left for the backend to
	// report.
	const startingFolder = (
		document: ConfigDocument | undefined,
	): string | undefined => {
		const folder = rootOf(document);
		if (!path.isAbsolute(folder)) {
			return undefined;
		}
		try {
			mkdirSync(folder, { recursive: true });
		} catch {
			return undefined;
		}
		return folder;
	};
	const atPort = (port: number, document: ConfigDocument | undefined) => {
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
			...withAppDefaults(document),
			http_server: { ...asMapping(document.http_server), port },
		};
		const storage = storageOf(document);
		if (Object.keys(storage).length > 0) {
			configured.storage = storage;
		}
		return {
			args: [],
			env: { ...backendEnv, [CONFIG_VARIABLE]: JSON.stringify(configured) },
		};
	};
	// The choice governs whatever the build carries: a no removes both variables, so a
	// value the launching shell set cannot send events the user refused, and a yes adds
	// them only from a stamped token. A build with no stamped token therefore sends only
	// what the shell set, which is how these are tried by hand.
	const withUsageEvents = (launchEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
		if (usageEvents === undefined) {
			return launchEnv;
		}
		if (!usageEvents.takeChoice()) {
			return withoutUsageVariables(launchEnv, installation.platform);
		}
		return usageEvents.token === undefined
			? launchEnv
			: {
					...launchEnv,
					[USAGE_EVENTS_VARIABLE]: "true",
					[USAGE_APP_TOKEN_VARIABLE]: usageEvents.token,
				};
	};
	// The running backend keeps writing the file it was started with until it restarts.
	let launchedLogFile: string | undefined;
	return {
		isGitInstalled: () =>
			isGitOnPath(backendEnv.PATH ?? "", installation.platform),
		backend: (port) => {
			const document = readDocument();
			launchedLogFile = logFileOf(document).file;
			const { args, env } = atPort(port, document);
			return {
				command: program.command,
				args: [...program.args, ...serve, ...args],
				env: withUsageEvents(env),
				cwd: startingFolder(document),
			};
		},
		get logDirectory() {
			return logFileOf(readDocument()).directory;
		},
		get desktopLog() {
			const source = readConfigSource(env, installation.home);
			const { directory, file } = logFileOf(
				source.kind === "unreadable" ? undefined : source.document,
			);
			const config = source.kind === "inline" ? undefined : source.path;
			return path.join(
				directory,
				desktopLogName(directory, file, launchedLogFile, config),
			);
		},
	};
}

/** Windows environment names ignore case, and Python upper-cases them, so a name the shell
 * spelled in any case would otherwise survive the user's no. */
function withoutUsageVariables(
	launchEnv: NodeJS.ProcessEnv,
	platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
	const refused = { ...launchEnv };
	const names = [USAGE_EVENTS_VARIABLE, USAGE_APP_TOKEN_VARIABLE];
	for (const name of Object.keys(refused)) {
		const matches =
			platform === "win32"
				? names.some((usage) => usage.toUpperCase() === name.toUpperCase())
				: names.includes(name);
		if (matches) {
			delete refused[name];
		}
	}
	return refused;
}

/** What runs `tz-ps-conductor`, with the arguments that come before its subcommand:
 * `TZ_PS_CONDUCTOR_DESKTOP_BACKEND`, else the bundled Python, else the one on the PATH. */
function findBackendProgram(
	env: NodeJS.ProcessEnv,
	installation: Pick<Installation, "resourcesPath" | "platform">,
): BackendCommand {
	const override = env[BACKEND_VARIABLE] || undefined;
	if (override !== undefined) {
		return { command: override, args: [] };
	}
	const python = findPython(installation.resourcesPath, installation.platform);
	return python === undefined
		? { command: DEFAULT_BACKEND, args: [] }
		: // Isolated, so no PYTHON* variable or user site reaches it; no bytecode written, so
			// a signed bundle is never modified.
			{ command: python, args: ["-I", "-B", "-m", "tz_ps_app"] };
}

/** The storage root the backend uses, `~` expanded: `TZ_PS_CONDUCTOR_DESKTOP_ROOT`, else
 * the document's `storage.root_path`, else the default. */
export function readStorageRoot(
	document: ConfigDocument | undefined,
	env: NodeJS.ProcessEnv,
	home: string,
): string {
	const configured =
		env[ROOT_VARIABLE] || asMapping(document?.storage).root_path;
	return expandHome(
		typeof configured === "string" ? configured : DEFAULT_ROOT,
		home,
	);
}

/** The layout `scripts/payload.ts` builds. */
export function findPython(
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
	if (cached !== undefined && isGitOnPath(cached, "darwin")) {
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
		directory = mkdtempSync(path.join(tmpdir(), "tz-ps-conductor-path-"));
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

/** Looks for an executable `git` rather than running one. On macOS `/usr/bin/git` is a
 * stub until the Command Line Tools are installed, and running it asks the user to
 * install them, so it counts only when `xcode-select -p` finds them. */
function isGitOnPath(searchPath: string, platform: NodeJS.Platform): boolean {
	const program = platform === "win32" ? "git.exe" : "git";
	return searchPath
		.split(path.delimiter)
		.filter(Boolean)
		.some((directory) => {
			try {
				accessSync(path.join(directory, program), constants.X_OK);
			} catch {
				return false;
			}
			return (
				platform !== "darwin" ||
				directory !== "/usr/bin" ||
				commandLineToolsInstalled()
			);
		});
}

function commandLineToolsInstalled(): boolean {
	return (
		spawnSync("/usr/bin/xcode-select", ["-p"], { stdio: "ignore" }).status === 0
	);
}

function asMapping(value: unknown): ConfigDocument {
	return isMapping(value) ? value : {};
}
