import {
	closeSync,
	cpSync,
	openSync,
	readdirSync,
	readlinkSync,
	renameSync,
	rmdirSync,
	rmSync,
} from "node:fs";
import { hostname } from "node:os";
import path from "node:path";

export const OLD_USER_DATA_FOLDER = "TZ Power System Composer";
export const USER_DATA_FOLDER = "tz-ps-conductor";

export type UserDataCopy = "copied" | "not-needed" | "old-app-running";

/** On the first launch, copies the old app's user data folder, the sibling of `userData`
 * named `OLD_USER_DATA_FOLDER`, into `userData`, which must be empty or missing. Run it
 * before taking the single-instance lock, which writes `Singleton*` files into
 * `userData`. The copy goes into a folder of this process's own and is renamed into
 * place, so a copy a crash interrupted never counts as done and is removed at the next
 * launch. Nothing is copied while the old app runs, since its profile is live. */
export function copyOldUserData(userData: string): UserDataCopy {
	const parent = path.dirname(userData);
	const old = path.join(parent, OLD_USER_DATA_FOLDER);
	const partialPrefix = `${path.basename(userData)}.copying-`;
	removeAbandonedCopies(parent, partialPrefix);
	if (old === userData || !isEmpty(userData) || entries(old) === undefined) {
		return "not-needed";
	}
	if (isOldAppRunning(old)) {
		return "old-app-running";
	}
	const partial = path.join(parent, `${partialPrefix}${process.pid}`);
	try {
		cpSync(old, partial, {
			recursive: true,
			filter: (from) =>
				!(
					path.dirname(from) === old &&
					path.basename(from).startsWith("Singleton")
				),
		});
		try {
			rmdirSync(userData);
		} catch {}
		renameSync(partial, userData);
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

function entries(folder: string): string[] | undefined {
	try {
		return readdirSync(folder);
	} catch {
		return undefined;
	}
}

function isEmpty(folder: string): boolean {
	return (entries(folder) ?? []).length === 0;
}

function removeAbandonedCopies(parent: string, prefix: string): void {
	for (const name of entries(parent) ?? []) {
		const pid = Number(name.slice(prefix.length));
		if (name.startsWith(prefix) && !(Number.isInteger(pid) && isAlive(pid))) {
			rmSync(path.join(parent, name), { recursive: true, force: true });
		}
	}
}

/** Chromium's single-instance lock: on Windows `lockfile`, held open without write
 * sharing; elsewhere `SingletonLock`, a symlink to `<hostname>-<pid>`. */
function isOldAppRunning(old: string): boolean {
	if (process.platform === "win32") {
		try {
			closeSync(openSync(path.join(old, "lockfile"), "r+"));
			return false;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			return code === "EBUSY" || code === "EPERM";
		}
	}
	let target: string;
	try {
		target = readlinkSync(path.join(old, "SingletonLock"));
	} catch {
		return false;
	}
	const dash = target.lastIndexOf("-");
	const pid = Number(target.slice(dash + 1));
	return (
		target.slice(0, dash) === hostname() &&
		Number.isInteger(pid) &&
		isAlive(pid)
	);
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}
