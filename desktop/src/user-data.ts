import {
	closeSync,
	cpSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const OLD_USER_DATA_FOLDER = "TZ Power System Composer";
export const USER_DATA_FOLDER = "tz-ps-conductor";

// Chromium rebuilds these, so the copy leaves them out to stay small and quick.
const DISPOSABLE = new Set([
	"Cache",
	"Code Cache",
	"Crashpad",
	"DawnCache",
	"DawnGraphiteCache",
	"DawnWebGPUCache",
	"GPUCache",
	"GPUPersistentCache",
	"GrShaderCache",
	"GraphiteDawnCache",
	"ShaderCache",
]);
const LOCK_POLL_MS = 250;
const COPY_ATTEMPTS = 3;
const COPY_RETRY = new Set(
	process.platform === "win32" ? ["ENOENT", "EBUSY", "EPERM"] : ["ENOENT"],
);
// ImportantFileWriter's: `.org.chromium.*` on macOS and Linux, `<name><uuid>.tmp` held
// open on Windows.
const CHROMIUM_TEMPORARY =
	/^\.org\.chromium\.|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;
// Defender or the indexer can hold a fresh tree's handles for a moment on Windows.
const RENAME_RETRY_MS = 3_000;
const RENAME_BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

export type UserDataCopy = "copied" | "not-needed" | "old-app-running";

export interface CopyOptions {
	/** How long an old app that holds its lock has to quit, as one an AppImage update
	 * replaces does, before the copy gives up. */
	readonly lockWaitMs?: number;
}

/** On the first launch, copies the old app's user data folder, the sibling of `userData`
 * named `OLD_USER_DATA_FOLDER`, into `userData`, which must be empty or missing. Run it
 * before taking the single-instance lock, which writes `Singleton*` files into
 * `userData`. The copy goes into a folder of this process's own and is renamed into
 * place, so a copy a crash interrupted never counts as done and is removed at the next
 * launch. A folder that cannot be read rejects, rather than counting as missing. */
export async function copyOldUserData(
	userData: string,
	{ lockWaitMs = 5_000 }: CopyOptions = {},
): Promise<UserDataCopy> {
	const parent = path.dirname(userData);
	const old = path.join(parent, OLD_USER_DATA_FOLDER);
	const partialPrefix = `${path.basename(userData)}.copying-`;
	removeAbandonedCopies(parent, partialPrefix);
	if (old === userData || !isEmpty(userData) || entries(old) === undefined) {
		return "not-needed";
	}
	if (!(await lockClears(old, lockWaitMs))) {
		return "old-app-running";
	}
	const partial = path.join(parent, `${partialPrefix}${process.pid}`);
	// A crashed launch whose pid this one reused may have left this folder, and cpSync
	// merges into it rather than replacing it.
	rmSync(partial, { recursive: true, force: true });
	try {
		await copyProfile(old, partial);
		await renameIntoPlace(partial, userData);
	} catch (error) {
		rmSync(partial, { recursive: true, force: true });
		// Another first launch renamed its copy into place first.
		if (!isEmpty(userData)) {
			return "not-needed";
		}
		throw error;
	}
	return "copied";
}

/** An old app that has just let go of its lock may still be writing Chromium's
 * temporary files and renaming them into place, so a file that vanishes or is held
 * mid-copy starts the copy again. */
async function copyProfile(old: string, partial: string): Promise<void> {
	// The contents, not the link, when the old folder was moved behind a symlink.
	const source = realpathSync(old);
	for (let attempt = 1; ; attempt++) {
		try {
			cpSync(source, partial, {
				recursive: true,
				filter: (from) => {
					const name = path.basename(from);
					return !(
						CHROMIUM_TEMPORARY.test(name) ||
						(path.dirname(from) === source &&
							(name.startsWith("Singleton") || DISPOSABLE.has(name)))
					);
				},
			});
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code ?? "";
			if (!COPY_RETRY.has(code) || attempt >= COPY_ATTEMPTS) {
				throw error;
			}
			rmSync(partial, { recursive: true, force: true });
		}
		await sleep(100);
	}
}

/** Leaves `userData` not empty, so no later launch copies the old folder into it. */
export function skipOldUserData(userData: string): void {
	mkdirSync(userData, { recursive: true });
	writeFileSync(path.join(userData, "old-settings-skipped"), "");
}

function entries(folder: string): string[] | undefined {
	try {
		return readdirSync(folder);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") {
			return undefined;
		}
		throw error;
	}
}

function isEmpty(folder: string): boolean {
	return (entries(folder) ?? []).length === 0;
}

async function renameIntoPlace(from: string, to: string): Promise<void> {
	const deadline = Date.now() + RENAME_RETRY_MS;
	for (;;) {
		try {
			removeIfEmpty(to);
			renameSync(from, to);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code ?? "";
			if (!RENAME_BUSY.has(code) || Date.now() >= deadline || !isEmpty(to)) {
				throw error;
			}
		}
		await sleep(100);
	}
}

/** A folder that is not empty is left for the rename to refuse. */
function removeIfEmpty(folder: string): void {
	try {
		rmdirSync(folder);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") {
			throw error;
		}
	}
}

/** Folders named `<prefix><pid>…` whose process has stopped. */
function removeAbandonedCopies(parent: string, prefix: string): void {
	for (const name of entries(parent) ?? []) {
		const pid = Number.parseInt(name.slice(prefix.length), 10);
		if (name.startsWith(prefix) && !(Number.isInteger(pid) && isAlive(pid))) {
			rmSync(path.join(parent, name), { recursive: true, force: true });
		}
	}
}

async function lockClears(old: string, waitMs: number): Promise<boolean> {
	const deadline = Date.now() + waitMs;
	while (await isOldAppRunning(old)) {
		if (Date.now() >= deadline) {
			return false;
		}
		await sleep(LOCK_POLL_MS);
	}
	return true;
}

/** Chromium's single-instance lock. On Windows, `lockfile` held open without write
 * sharing. Elsewhere the app listens on the socket `SingletonSocket` links to, which is
 * what Chromium itself tries: a pid and hostname in `SingletonLock` can outlive the app,
 * or change while it runs. */
async function isOldAppRunning(old: string): Promise<boolean> {
	if (process.platform === "win32") {
		try {
			closeSync(openSync(path.join(old, "lockfile"), "r+"));
			return false;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			return code === "EBUSY" || code === "EPERM";
		}
	}
	const link = path.join(old, "SingletonSocket");
	try {
		lstatSync(path.join(old, "SingletonLock"));
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ENOENT";
	}
	let socket: string;
	try {
		// The link's short target, since a socket path has a length limit of about 100.
		socket = path.resolve(old, readlinkSync(link));
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		// Chromium makes SingletonLock before SingletonSocket, so a lock with no socket yet
		// is an app still starting.
		if (code !== "EINVAL") {
			return true;
		}
		socket = link;
	}
	// Only a socket that is gone or refuses shows the lock is stale; anything else, a
	// timeout included, may be a live app.
	return await new Promise<boolean>((resolve) => {
		const connection = createConnection(socket);
		connection.once("connect", () => {
			connection.destroy();
			resolve(true);
		});
		connection.once("error", (error: NodeJS.ErrnoException) =>
			resolve(error.code !== "ECONNREFUSED" && error.code !== "ENOENT"),
		);
		connection.setTimeout(1_000, () => {
			connection.destroy();
			resolve(true);
		});
	});
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** A folder in `temp` for a launch that stops before it starts, so Chromium's profile
 * files stay out of `userData`. Those of launches that have stopped are removed, since
 * Windows cannot remove one while its app is quitting. */
export function throwawayUserData(temp: string): string {
	const prefix = "tz-ps-conductor-refused-";
	removeAbandonedCopies(temp, prefix);
	return mkdtempSync(path.join(temp, `${prefix}${process.pid}-`));
}
