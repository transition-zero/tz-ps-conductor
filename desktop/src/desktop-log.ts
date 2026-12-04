import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { format } from "node:util";

export const DESKTOP_LOG = "desktop.log";
// 1 MiB.
const MAX_BYTES = 1_048_576;
const LEVELS = {
	debug: "DEBUG",
	info: "INFO",
	log: "INFO",
	warn: "WARN",
	error: "ERROR",
} as const;

type Level = keyof typeof LEVELS;

export interface LogFileOptions {
	readonly maxBytes?: number;
	/** Not `console`, which `teeConsole` sends back here. */
	warn?(message: string): void;
}

/** A file that is moved to `<file>.1`, replacing the copy there, before a line would
 * take it past `maxBytes`. A line that cannot be written is dropped. */
export class LogFile {
	readonly #file: () => string;
	readonly #maxBytes: number;
	readonly #warn: (message: string) => void;
	#failing = false;

	constructor(file: () => string, options: LogFileOptions = {}) {
		this.#file = file;
		this.#maxBytes = options.maxBytes ?? MAX_BYTES;
		this.#warn =
			options.warn ?? ((message) => process.stderr.write(`${message}\n`));
	}

	append(line: string): void {
		let file: string | undefined;
		try {
			file = this.#file();
			const entry = this.#entry(line);
			mkdirSync(path.dirname(file), { recursive: true });
			const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
			if (size > 0 && size + entry.length > this.#maxBytes) {
				renameSync(file, `${file}.1`);
			}
			appendFileSync(file, entry);
			this.#failing = false;
		} catch (error) {
			if (!this.#failing) {
				this.#failing = true;
				this.#warn(
					`The desktop log ${file ?? ""} was not written: ${(error as Error).message}`,
				);
			}
		}
	}

	#entry(line: string): Buffer {
		const entry = Buffer.from(`${line}\n`);
		if (entry.length <= this.#maxBytes) {
			return entry;
		}
		return Buffer.concat([
			entry.subarray(0, this.#maxBytes - 1),
			Buffer.from("\n"),
		]);
	}
}

/** Each line the console prints also goes to `file`, after its time and level. */
export function teeConsole(
	target: Pick<Console, Level>,
	file: LogFile,
	now: () => Date = () => new Date(),
): void {
	for (const level of Object.keys(LEVELS) as Level[]) {
		const print = target[level].bind(target);
		target[level] = (...args: unknown[]) => {
			print(...args);
			file.append(`${now().toISOString()} ${LEVELS[level]} ${format(...args)}`);
		};
	}
}
