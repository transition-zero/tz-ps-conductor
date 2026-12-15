import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { setTimeout as delay } from "node:timers/promises";
import {
	expandHome,
	isMapping,
	readConfigSource,
	readOwnedSettings,
} from "./config-document.ts";

export interface WheelPin {
	readonly version: string;
	readonly pythonTag: "cp313";
	readonly url: string;
	readonly sizeBytes: number;
	readonly sha256: string;
}

/** Under `userData`. */
export const SOLVERS_FOLDER = "solvers";

/** Names a module whose `install` replaces the download, and which stands in for the
 * payload's Python. For the app's tests. */
export const GUROBI_STAND_IN_VARIABLE =
	"TZ_PS_CONDUCTOR_DESKTOP_GUROBI_STAND_IN";

const PYPI_FILES = "https://files.pythonhosted.org/packages";
// Every name an install makes starts with this, so the start-up sweep finds it.
const PREFIX = "gurobipy-";
const STAGING = ".partial-";
const BACKUP = ".backup-";
// Windows refuses a rename for a moment while an antivirus scans a new library.
const RENAME_RETRY_MS = [50, 100, 200, 400, 800];
const TRANSIENT_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const SOLVE_OPTIONS_TIMEOUT_MS = 5_000;

export const GUROBI_PINS: Readonly<Record<string, WheelPin>> = {
	"darwin-arm64": {
		version: "14.0.0",
		pythonTag: "cp313",
		url: `${PYPI_FILES}/c6/bf/0088667900455a2919660a518f3515f8e0b2fb8541b224ff5f48a69ec5fa/gurobipy-14.0.0-cp313-cp313-macosx_10_13_universal2.whl`,
		sizeBytes: 16_661_329,
		sha256: "c215641a34d7ce6e97f6e6d718ce8bb9e38eecab58ebd9cd0e1b78f5895aa8a1",
	},
	"linux-x64": {
		version: "14.0.0",
		pythonTag: "cp313",
		url: `${PYPI_FILES}/11/52/dfe3dd6a90ea061ddc3b014ac299cc47d6050e72b09b20b1afbc869330ae/gurobipy-14.0.0-cp313-cp313-manylinux2014_x86_64.manylinux_2_17_x86_64.whl`,
		sizeBytes: 14_164_309,
		sha256: "62ff053deb19514e52165f270241bb3a22caebfdce733c5f8d45306d41344497",
	},
	"win32-x64": {
		version: "14.0.0",
		pythonTag: "cp313",
		url: `${PYPI_FILES}/1c/dc/65221cda1e76072495b931bf73a7758a838af1c1c4247dcfb046031c4809/gurobipy-14.0.0-cp313-cp313-win_amd64.whl`,
		sizeBytes: 10_374_555,
		sha256: "e27531d3450503a594248f81d77513a25fc25a6d8495454faa159f9aa8db4e48",
	},
};

export interface InstallProgress {
	readonly receivedBytes: number;
	readonly totalBytes: number;
}

export interface InstallOptions {
	readonly pin: WheelPin;
	readonly solversFolder: string;
	/** The payload's Python, which unzips the wheel. */
	readonly python: string;
	readonly fetch: typeof fetch;
	readonly signal?: AbortSignal;
	readonly onProgress?: (progress: InstallProgress) => void;
}

export type InstallResult =
	| { readonly outcome: "installed"; readonly folder: string }
	| { readonly outcome: "cancelled" }
	| { readonly outcome: "refused"; readonly message: string };

let installing = false;

export function findGurobiPin(
	platform: NodeJS.Platform,
	arch: string,
): WheelPin | undefined {
	const key = `${platform}-${arch}`;
	return Object.hasOwn(GUROBI_PINS, key) ? GUROBI_PINS[key] : undefined;
}

export function gurobiFolderName(pin: WheelPin): string {
	return `${PREFIX}${pin.version}-${pin.pythonTag}`;
}

export function parseGurobiFolderName(
	name: string,
): { readonly version: string; readonly pythonTag: string } | undefined {
	const match = new RegExp(`^${PREFIX}(.+)-(cp\\d+)$`).exec(name);
	return match === null
		? undefined
		: { version: match[1] as string, pythonTag: match[2] as string };
}

interface SolveOptionPage {
	readonly items: readonly {
		readonly name: string;
		readonly allowed_values?: readonly { readonly value: string }[] | null;
	}[];
}

/** Whether the backend at `origin` accepts Gurobi as a PyPSA solve's solver;
 * `undefined` when it does not answer. */
export async function isGurobiOffered(
	origin: string,
): Promise<boolean | undefined> {
	let page: SolveOptionPage;
	try {
		const response = await fetch(
			`${origin}/api/frameworks/pypsa/solve-options`,
			{ signal: AbortSignal.timeout(SOLVE_OPTIONS_TIMEOUT_MS) },
		);
		if (response.status === 404) {
			return false;
		}
		if (!response.ok) {
			return undefined;
		}
		page = (await response.json()) as SolveOptionPage;
	} catch {
		return undefined;
	}
	const solver = page.items?.find((option) => option.name === "solver");
	return (
		solver?.allowed_values?.some((choice) => choice.value === "gurobi") ?? false
	);
}

/** Always downloads: a folder already on disk is replaced, never trusted. One install
 * runs at a time; a call while one runs is refused. */
export async function installGurobi(
	options: InstallOptions,
): Promise<InstallResult> {
	if (installing) {
		return { outcome: "refused", message: "Gurobi is already being installed" };
	}
	installing = true;
	try {
		return await install(options);
	} finally {
		installing = false;
	}
}

async function install(options: InstallOptions): Promise<InstallResult> {
	const { pin, solversFolder, signal } = options;
	const name = gurobiFolderName(pin);
	const folder = path.join(solversFolder, name);
	let staging: string | undefined;
	let publishing = false;
	try {
		mkdirSync(solversFolder, { recursive: true });
		staging = mkdtempSync(path.join(solversFolder, `${name}${STAGING}`));
		const wheel = path.join(staging, `${name}.whl`);
		const unzipped = path.join(staging, name);
		await download(options, wheel);
		await unzip(options.python, wheel, unzipped, signal);
		signal?.throwIfAborted();
		publishing = true;
		await publish(unzipped, folder, staging);
		return { outcome: "installed", folder };
	} catch (error) {
		// Publishing cannot be cancelled, so its failure is reported as it is.
		if (signal?.aborted && !publishing) {
			return { outcome: "cancelled" };
		}
		return { outcome: "refused", message: (error as Error).message };
	} finally {
		if (staging !== undefined) {
			removeQuietly(staging);
		}
	}
}

async function download(options: InstallOptions, wheel: string): Promise<void> {
	const { pin, signal, onProgress } = options;
	const response = await options.fetch(pin.url, { signal });
	const body = response.body;
	if (!response.ok || body === null) {
		await body?.cancel().catch(() => undefined);
		throw new Error(`PyPI answered ${response.status} for ${pin.url}`);
	}
	const hash = createHash("sha256");
	let receivedBytes = 0;
	let file: FileHandle;
	try {
		file = await open(wheel, "wx");
	} catch (error) {
		await body.cancel().catch(() => undefined);
		throw error;
	}
	try {
		for await (const chunk of Readable.fromWeb(body as ReadableStream)) {
			const bytes = chunk as Buffer;
			receivedBytes += bytes.length;
			if (receivedBytes > pin.sizeBytes) {
				throw new Error(
					`The download is larger than the pinned ${pin.sizeBytes} bytes`,
				);
			}
			hash.update(bytes);
			let written = 0;
			while (written < bytes.length) {
				written += (await file.write(bytes, written)).bytesWritten;
			}
			onProgress?.({ receivedBytes, totalBytes: pin.sizeBytes });
		}
	} finally {
		await file.close();
	}
	if (receivedBytes !== pin.sizeBytes) {
		throw new Error(
			`The download stopped at ${receivedBytes} of ${pin.sizeBytes} bytes`,
		);
	}
	const digest = hash.digest("hex");
	if (digest !== pin.sha256) {
		throw new Error(
			`The download has SHA-256 ${digest}, not the pinned ${pin.sha256}`,
		);
	}
}

/** A cancel stops the Python and settles only once it has exited, so nothing writes into
 * the folder after the caller deletes it. */
function unzip(
	python: string,
	wheel: string,
	folder: string,
	signal: AbortSignal | undefined,
): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason);
			return;
		}
		const child = spawn(python, ["-I", "-m", "zipfile", "-e", wheel, folder], {
			stdio: ["ignore", "ignore", "pipe"],
		});
		const stop = () => child.kill();
		signal?.addEventListener("abort", stop, { once: true });
		let stderr = "";
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (text: string) => {
			stderr += text;
		});
		child.once("error", (error) => {
			// Only a child that never started has no `close` to wait for.
			if (child.pid === undefined) {
				signal?.removeEventListener("abort", stop);
				reject(error);
			}
		});
		child.once("close", (code) => {
			signal?.removeEventListener("abort", stop);
			if (signal?.aborted) {
				reject(signal.reason);
			} else if (code === 0) {
				resolve();
			} else {
				reject(
					new Error(
						`Unzipping the wheel failed (exit ${code}): ${stderr.trim()}`,
					),
				);
			}
		});
	});
}

/** The old folder is moved aside, not deleted, so a folder Windows holds open fails
 * before anything changes, and the start-up sweep restores a backup a crash left. */
async function publish(
	unzipped: string,
	folder: string,
	staging: string,
): Promise<void> {
	const backup = `${folder}${BACKUP}${randomBytes(4).toString("hex")}`;
	let backedUp = true;
	try {
		await renameWithRetry(folder, backup);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw error;
		}
		backedUp = false;
	}
	try {
		await renameWithRetry(unzipped, folder);
	} catch (error) {
		if (backedUp) {
			try {
				await renameWithRetry(backup, folder);
			} catch {
				throw new Error(
					`${(error as Error).message}. The previous install is kept at ${backup}`,
				);
			}
		}
		throw error;
	}
	if (backedUp) {
		// Only a backup no replacement has committed to keeps its name, so the sweep
		// never restores one this left.
		const committed = path.join(staging, path.basename(backup));
		try {
			await renameWithRetry(backup, committed);
		} catch {
			removeQuietly(backup);
		}
	}
}

async function renameWithRetry(from: string, to: string): Promise<void> {
	for (const wait of [...RENAME_RETRY_MS, undefined]) {
		try {
			renameSync(from, to);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code ?? "";
			if (wait === undefined || !TRANSIENT_CODES.has(code)) {
				throw error;
			}
			await delay(wait);
		}
	}
}

/** Sweeps with the folder the config document names. An absent document counts as
 * naming none; one that cannot be read or reached, or a `gurobi` section or folder that
 * is not the shape the backend reads, skips the sweep, since it may name the installed
 * folder. */
export function sweepSolversAtStartUp(
	env: NodeJS.ProcessEnv,
	home: string,
	solversFolder: string,
): void {
	const source = readConfigSource(env, home);
	const document = source.kind === "unreadable" ? undefined : source.document;
	if (
		document === undefined ||
		(source.kind === "file" && !canTellWhetherFileExists(source.path))
	) {
		console.error(
			"The solvers folder was not swept: the config document cannot be read",
		);
		return;
	}
	const named = readOwnedSettings(document)["gurobi.package_path"];
	if (
		(document.gurobi !== undefined && !isMapping(document.gurobi)) ||
		(named !== undefined && typeof named !== "string")
	) {
		console.error(
			"The solvers folder was not swept: the gurobi section cannot be read",
		);
		return;
	}
	sweepSolversFolder(
		solversFolder,
		named === undefined ? undefined : expandHome(named, home),
	);
}

function canTellWhetherFileExists(file: string): boolean {
	try {
		statSync(file);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT";
	}
	return true;
}

/** Deletes every `gurobipy-*` entry except the configured folder, `keep`, and an entry
 * that holds it, including any `.partial` an install left. A missing configured folder is
 * first restored from the backup an interrupted replacement left; while it is still
 * missing, only unfinished installs are deleted. Logs, and never throws. */
export function sweepSolversFolder(
	solversFolder: string,
	keep: string | undefined,
): void {
	if (keep !== undefined) {
		restoreBackup(solversFolder, keep);
	}
	let names: string[];
	try {
		names = readdirSync(solversFolder);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			console.error(
				`The solvers folder was not swept: ${(error as Error).message}`,
			);
		}
		return;
	}
	const kept = keep === undefined ? new Set<string>() : identitiesUpTo(keep);
	if (kept === undefined) {
		console.error(
			`${keep} cannot be found, so only unfinished installs are swept`,
		);
	}
	for (const name of names.filter((name) => name.startsWith(PREFIX))) {
		const entry = path.join(solversFolder, name);
		if (kept === undefined) {
			if (name.includes(STAGING)) {
				removeQuietly(entry);
			}
			continue;
		}
		const id = identity(entry);
		if (id !== undefined && !kept.has(id)) {
			removeQuietly(entry);
		}
	}
}

function restoreBackup(solversFolder: string, keep: string): void {
	const parent = identity(solversFolder);
	if (
		existsSync(keep) ||
		parent === undefined ||
		identity(path.dirname(keep)) !== parent
	) {
		return;
	}
	try {
		const backup = readdirSync(solversFolder).find((name) =>
			name.startsWith(`${path.basename(keep)}${BACKUP}`),
		);
		if (backup !== undefined) {
			renameSync(path.join(solversFolder, backup), keep);
			console.log(`Restored ${keep} from ${backup}`);
		}
	} catch (error) {
		console.error(`${keep} was not restored: ${(error as Error).message}`);
	}
}

/** The identity of `folder` and of every folder above it, so a path that differs in
 * letter case, runs through a link or uses a short name still matches. */
function identitiesUpTo(folder: string): Set<string> | undefined {
	let current: string;
	try {
		current = realpathSync.native(folder);
	} catch {
		return undefined;
	}
	const ids = new Set<string>();
	for (;;) {
		const id = identity(current);
		if (id !== undefined) {
			ids.add(id);
		}
		const parent = path.dirname(current);
		if (parent === current) {
			return ids;
		}
		current = parent;
	}
}

function identity(entry: string): string | undefined {
	try {
		const stats = statSync(entry, { bigint: true });
		return `${stats.dev}:${stats.ino}`;
	} catch {
		return undefined;
	}
}

export function removeGurobiFolder(folder: string): void {
	removeQuietly(folder);
}

/** Logs what it cannot delete, such as a library Windows still holds, and never throws. */
function removeQuietly(entry: string): void {
	try {
		rmSync(entry, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 100,
		});
	} catch (error) {
		console.error(`${entry} was not deleted: ${(error as Error).message}`);
	}
}
