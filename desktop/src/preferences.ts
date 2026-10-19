import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { UpdateChannel } from "./updates.ts";

interface Stored {
	updateChannel?: UpdateChannel;
}

/** What the user chose in the app, in a JSON file under Electron's `userData`. A file
 * that cannot be read is treated as empty, and the next choice rewrites it. */
export class Preferences {
	readonly #file: string;
	readonly #defaultChannel: UpdateChannel;
	#stored: Stored;

	constructor(file: string, currentVersion: string) {
		this.#file = file;
		this.#defaultChannel = currentVersion.includes("-") ? "nightly" : "stable";
		this.#stored = read(file);
	}

	get updateChannel(): UpdateChannel {
		return this.#stored.updateChannel ?? this.#defaultChannel;
	}

	set updateChannel(channel: UpdateChannel) {
		this.#stored = { ...this.#stored, updateChannel: channel };
		mkdirSync(path.dirname(this.#file), { recursive: true });
		writeFileSync(this.#file, `${JSON.stringify(this.#stored, null, 2)}\n`);
	}
}

function read(file: string): Stored {
	try {
		const value: unknown = JSON.parse(readFileSync(file, "utf8"));
		const channel = (value as Stored | null)?.updateChannel;
		return channel === "stable" || channel === "nightly"
			? { updateChannel: channel }
			: {};
	} catch {
		return {};
	}
}
