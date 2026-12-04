import {
	appendFileSync,
	mkdirSync,
	realpathSync,
	renameSync,
	statSync,
	writeSync,
} from "node:fs";
import path from "node:path";
import { format } from "node:util";

export const DESKTOP_LOG = "desktop.log";
const OTHER_DESKTOP_LOG = "conductor-desktop.log";
const MAX_BYTES = 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024;
// MacUpdater serves the update to Squirrel.Mac at a random path of 128 hex digits.
const PROXY_PATH = /\/[0-9a-f]{32,}\.zip/gi;
// A signed download's query holds its credentials (`sig`, `jwt`).
const URL_QUERY = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#'"]*)\?[^\s#'"]*/gi;
const NEWLINE = Buffer.from("\n");

export type Level = "INFO" | "WARN" | "ERROR";

export interface LogFileOptions {
	readonly maxBytes?: number;
	now?(): Date;
	warn?(message: string): void;
}

/** Of electron-updater's `Logger`. */
export interface UpdaterLogger {
	info(message?: unknown): void;
	warn(message?: unknown): void;
	error(message?: unknown): void;
	debug?(message: string): void;
}

export function firstLine(text: string): string {
	return text.split(/[\r\n]/, 1)[0] ?? "";
}

/** The first name in `directory` that none of `others` takes, as itself or as a rotated
 * copy, by name, by path resolving links, or as the same file: the backend's files and
 * the config file. */
export function desktopLogName(
	directory: string,
	...others: (string | undefined)[]
): string {
	const files = others.filter((other) => other !== undefined);
	const resolved = new Set(files.map(resolve));
	const identities = new Set(
		files.map(identity).filter((id) => id !== undefined),
	);
	const names = files.map((file) => path.basename(file).toLowerCase());
	const taken = (candidate: string) =>
		names.some(
			(name) => name === candidate || name.startsWith(`${candidate}.`),
		) ||
		[candidate, `${candidate}.1`].some((name) => {
			const file = path.join(directory, name);
			const id = identity(file);
			return (
				resolved.has(resolve(file)) || (id !== undefined && identities.has(id))
			);
		});
	let candidate = DESKTOP_LOG;
	for (let n = 1; taken(candidate); n += 1) {
		candidate =
			n === 1
				? OTHER_DESKTOP_LOG
				: `${path.parse(OTHER_DESKTOP_LOG).name}-${n}.log`;
	}
	return candidate;
}

/** Before a line would take the file past `maxBytes`, it moves to `<file>.1`, replacing
 * the copy there. A line that cannot be written is dropped. */
export class LogFile {
	readonly #file: () => string;
	readonly #maxBytes: number;
	readonly #now: () => Date;
	readonly #warn: (message: string) => void;
	#failing = false;

	constructor(file: () => string, options: LogFileOptions = {}) {
		this.#file = file;
		this.#maxBytes = options.maxBytes ?? MAX_BYTES;
		this.#now = options.now ?? (() => new Date());
		this.#warn = options.warn ?? toStderr;
	}

	append(level: Level, ...args: unknown[]): void {
		let file = "";
		try {
			file = this.#file();
			const message = format(...args)
				.replace(PROXY_PATH, "/<redacted>.zip")
				.replace(URL_QUERY, "$1?…")
				.replaceAll("\r", "\\r")
				.replaceAll("\n", "\\n");
			const entry = entryOf(`${localTime(this.#now())} ${level} ${message}`);
			mkdirSync(path.dirname(file), { recursive: true });
			const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
			if (size > 0 && size + entry.length > this.#maxBytes) {
				try {
					renameSync(file, `${file}.1`);
				} catch {
					// Locked, as Windows can hold it: past the cap until the lock goes.
				}
			}
			appendFileSync(file, entry);
			this.#failing = false;
		} catch (error) {
			this.#report(file, error);
		}
	}

	#report(file: string, error: unknown): void {
		if (this.#failing) {
			return;
		}
		this.#failing = true;
		try {
			this.#warn(
				`The desktop log ${file} was not written: ${(error as Error).message}`,
			);
		} catch {}
	}
}

/** Its info and debug carry the proxy's path and every download step, so they reach
 * the console only. Of an error, only the first line reaches the file: the rest is a
 * stack, or for a channel with no release the whole releases feed. What it relays of an
 * error the controller sees reaches the console only, as the controller writes its own
 * line. */
export function updaterLogger(
	file: LogFile,
	print: Required<UpdaterLogger> = console,
): UpdaterLogger {
	return {
		info: (message) => print.info(message),
		debug: (message) => print.debug(message),
		warn: (message) => {
			print.warn(message);
			// MacUpdater warns Squirrel.Mac's native error, then emits it to the controller,
			// whose line carries its domain and code. AppUpdater.executeDownload (6.8.11)
			// warns this text, then emits the checksum error the controller writes.
			if (
				!(message instanceof Error) &&
				!String(message).startsWith(
					"sha512 checksum mismatch after full download of ",
				)
			) {
				file.append("WARN", message);
			}
		},
		error: (message) => {
			print.error(message);
			// AppUpdater's constructor (6.8.11) relays each `error` event as the string
			// `Error: ${stack}`; nothing else it logs starts so.
			if (typeof message === "string" && message.startsWith("Error: ")) {
				return;
			}
			try {
				file.append("ERROR", firstLine(format(message)));
			} catch {}
		},
	};
}

function entryOf(line: string): Buffer {
	const bytes = Buffer.from(line);
	if (bytes.length < MAX_LINE_BYTES) {
		return Buffer.concat([bytes, NEWLINE]);
	}
	let end = MAX_LINE_BYTES - 1;
	while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
		end -= 1;
	}
	return Buffer.concat([bytes.subarray(0, end), NEWLINE]);
}

function localTime(date: Date): string {
	const pad = (value: number, width = 2) =>
		String(Math.abs(value)).padStart(width, "0");
	const offset = -date.getTimezoneOffset();
	return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${offset < 0 ? "-" : "+"}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

// A hard link shares the file's device and inode under another path and name.
function identity(file: string): string | undefined {
	try {
		const { dev, ino } = statSync(file);
		return `${dev}:${ino}`;
	} catch {
		return undefined;
	}
}

function resolve(file: string): string {
	try {
		return realpathSync(file);
	} catch {
		return path.resolve(file);
	}
}

function toStderr(message: string): void {
	try {
		writeSync(2, `${message}\n`);
	} catch {}
}
