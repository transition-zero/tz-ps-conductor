import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import {
	type ConfigDocument,
	expandHome,
	isMapping,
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

const PYPI_FILES = "https://files.pythonhosted.org/packages";
const PARTIAL = ".partial";

// The Python tag must stay the payload's Python version (scripts/payload.ts).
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

export function findGurobiPin(
	platform: NodeJS.Platform,
	arch: string,
): WheelPin | undefined {
	const key = `${platform}-${arch}`;
	return Object.hasOwn(GUROBI_PINS, key) ? GUROBI_PINS[key] : undefined;
}

export function gurobiFolderName(pin: WheelPin): string {
	return `gurobipy-${pin.version}-${pin.pythonTag}`;
}

/** `gurobi.package_path`, `~` expanded, when the document sets one. */
export function gurobiPackagePath(
	document: ConfigDocument,
	home: string,
): string | undefined {
	const section = document.gurobi;
	const named = isMapping(section) ? section.package_path : undefined;
	return typeof named === "string" ? expandHome(named, home) : undefined;
}

/** Always downloads: a folder already on disk is replaced, never trusted. Every outcome
 * but `installed` leaves no file behind. */
export async function installGurobi(
	options: InstallOptions,
): Promise<InstallResult> {
	const { pin, solversFolder, signal } = options;
	const name = gurobiFolderName(pin);
	const folder = path.join(solversFolder, name);
	const wheel = path.join(solversFolder, `${name}.whl${PARTIAL}`);
	const unzipped = path.join(solversFolder, `${name}${PARTIAL}`);
	const replaced = path.join(solversFolder, `${name}.replaced${PARTIAL}`);
	try {
		mkdirSync(solversFolder, { recursive: true });
		await download(options, wheel);
		await unzip(options.python, wheel, unzipped, signal);
		signal?.throwIfAborted();
		// Moved aside rather than deleted, so a folder Windows holds open fails before
		// anything changes.
		rmSync(replaced, { recursive: true, force: true });
		let hadFolder = true;
		try {
			renameSync(folder, replaced);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				throw error;
			}
			hadFolder = false;
		}
		try {
			renameSync(unzipped, folder);
		} catch (error) {
			if (hadFolder) {
				renameSync(replaced, folder);
			}
			throw error;
		}
		if (hadFolder) {
			removeQuietly(replaced);
		}
		return { outcome: "installed", folder };
	} catch (error) {
		if (signal?.aborted) {
			return { outcome: "cancelled" };
		}
		return { outcome: "refused", message: (error as Error).message };
	} finally {
		removeQuietly(wheel);
		removeQuietly(unzipped);
	}
}

async function download(options: InstallOptions, wheel: string): Promise<void> {
	const { pin, signal, onProgress } = options;
	const response = await options.fetch(pin.url, { signal });
	if (!response.ok || response.body === null) {
		throw new Error(`PyPI answered ${response.status} for ${pin.url}`);
	}
	const hash = createHash("sha256");
	let receivedBytes = 0;
	const file = await open(wheel, "w");
	try {
		for await (const chunk of Readable.fromWeb(
			response.body as ReadableStream,
		)) {
			const bytes = chunk as Buffer;
			receivedBytes += bytes.length;
			if (receivedBytes > pin.sizeBytes) {
				throw new Error(
					`The download is larger than the pinned ${pin.sizeBytes} bytes`,
				);
			}
			hash.update(bytes);
			await file.write(bytes);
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

function unzip(
	python: string,
	wheel: string,
	folder: string,
	signal: AbortSignal | undefined,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(python, ["-I", "-m", "zipfile", "-e", wheel, folder], {
			stdio: ["ignore", "ignore", "pipe"],
			signal,
		});
		let stderr = "";
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (text: string) => {
			stderr += text;
		});
		child.once("error", reject);
		child.once("close", (code) => {
			if (code === 0) {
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

/** Deletes every `gurobipy-*` entry but `keep`, a folder's path, which takes every
 * `.partial` an install left. Logs what it cannot delete, and never throws. */
export function sweepSolversFolder(
	solversFolder: string,
	keep: string | undefined,
): void {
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
	const kept = keep === undefined ? undefined : path.resolve(keep);
	for (const name of names) {
		const entry = path.join(solversFolder, name);
		if (name.startsWith("gurobipy-") && path.resolve(entry) !== kept) {
			removeQuietly(entry);
		}
	}
}

export function removeGurobiFolder(folder: string): void {
	removeQuietly(folder);
}

/** Logs what it cannot delete, such as a library Windows still holds, and never throws. */
function removeQuietly(entry: string): void {
	try {
		rmSync(entry, { recursive: true, force: true });
	} catch (error) {
		console.error(`${entry} was not deleted: ${(error as Error).message}`);
	}
}
