import { readFileSync, rmSync } from "node:fs";
import {
	type ConfigDocument,
	writeConfigDocument,
	writeFileAtomically,
} from "./config-document.ts";
import type { ReadyBackend, TrialStart } from "./supervisor.ts";

export type RestartableBackend = {
	start(): void;
	startTrial(): Promise<TrialStart>;
	stop(): Promise<void>;
};

export type ApplyResult =
	| { readonly outcome: "applied"; readonly backend: ReadyBackend }
	/** The previous document is back and the backend starting on it. A `RootInUseError`
	 * means another Conductor holds the folder; a `BackendStartError` has the exit. */
	| { readonly outcome: "rolled back"; readonly error: Error }
	/** The new document could not be written; the previous one is in the file, and the
	 * backend starting on it. */
	| { readonly outcome: "not written"; readonly error: Error }
	/** The previous document could not be put back, so the backend is starting on the
	 * new one, without a rollback to protect it. */
	| { readonly outcome: "not restored"; readonly error: Error }
	/** Stopped before it listened, as when the app quits: the new document stays. */
	| { readonly outcome: "stopped" };

/** A config file's bytes, kept to roll back to; `undefined` when there was no file. */
export type KeptDocument = { readonly bytes: Buffer | undefined };

export function keepDocument(file: string): KeptDocument {
	return { bytes: readPrevious(file) };
}

/** Stops the backend, writes `document` to `file`, and starts the backend on it. One that
 * exits before it listens, with any code, gets the previous file back, byte for byte, and
 * is started again, with the supervisor's usual handling. `kept` is that previous file
 * when it is not what `file` holds now, as when an earlier save already wrote it. Every
 * outcome but `stopped` leaves the backend starting. */
export async function applySettings(
	backend: RestartableBackend,
	file: string,
	document: ConfigDocument,
	kept?: KeptDocument,
): Promise<ApplyResult> {
	await backend.stop();
	let previous: Buffer | undefined;
	try {
		previous = (kept ?? keepDocument(file)).bytes;
		writeConfigDocument(file, document);
	} catch (error) {
		const notWritten = {
			outcome: "not written",
			error: error as Error,
		} as const;
		// The rename never happened, so the file holds what it held: the previous document,
		// unless an earlier save already wrote over it.
		if (kept === undefined) {
			backend.start();
			return notWritten;
		}
		return restore(backend, file, kept.bytes, notWritten);
	}
	return startTrial(backend, file, previous);
}

/** As `applySettings`, for a file that already holds the new document. */
export async function applyWrittenSettings(
	backend: RestartableBackend,
	file: string,
	kept: KeptDocument,
): Promise<ApplyResult> {
	await backend.stop();
	return startTrial(backend, file, kept.bytes);
}

async function startTrial(
	backend: RestartableBackend,
	file: string,
	previous: Buffer | undefined,
): Promise<ApplyResult> {
	const result = await backend.startTrial();
	if (result.outcome === "listening") {
		return { outcome: "applied", backend: result.backend };
	}
	if (result.outcome === "stopped") {
		return result;
	}
	return restore(backend, file, previous, {
		outcome: "rolled back",
		error: result.error,
	});
}

function restore(
	backend: RestartableBackend,
	file: string,
	previous: Buffer | undefined,
	restored: ApplyResult,
): ApplyResult {
	try {
		if (previous === undefined) {
			rmSync(file, { force: true });
		} else {
			writeFileAtomically(file, previous);
		}
	} catch (error) {
		return { outcome: "not restored", error: error as Error };
	} finally {
		backend.start();
	}
	return restored;
}

function readPrevious(file: string): Buffer | undefined {
	try {
		return readFileSync(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return undefined;
		}
		throw error;
	}
}
