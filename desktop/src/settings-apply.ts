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
	 * means another Composer holds the folder; any other error's message is the
	 * backend's last error line. */
	| { readonly outcome: "rolled back"; readonly error: Error }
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
 * when it is not what `file` holds now, as when an earlier save already wrote it. */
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
		backend.start();
		throw error;
	}
	const result = await backend.startTrial();
	if (result.outcome === "listening") {
		return { outcome: "applied", backend: result.backend };
	}
	if (result.outcome === "stopped") {
		return result;
	}
	if (previous === undefined) {
		rmSync(file, { force: true });
	} else {
		writeFileAtomically(file, previous);
	}
	backend.start();
	return { outcome: "rolled back", error: result.error };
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
