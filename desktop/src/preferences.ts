import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { UpdateChannel } from "./updates.ts";

interface Stored {
	updateChannel?: UpdateChannel;
	productTips?: boolean;
	productTipsNoticeShown?: boolean;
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

	set updateChannel(updateChannel: UpdateChannel) {
		this.#write({ updateChannel });
	}

	get productTips(): boolean {
		return this.#stored.productTips ?? true;
	}

	set productTips(productTips: boolean) {
		this.#write({ productTips });
	}

	get productTipsNoticeShown(): boolean {
		return this.#stored.productTipsNoticeShown ?? false;
	}

	set productTipsNoticeShown(productTipsNoticeShown: boolean) {
		this.#write({ productTipsNoticeShown });
	}

	#write(change: Stored): void {
		this.#stored = { ...this.#stored, ...change };
		mkdirSync(path.dirname(this.#file), { recursive: true });
		writeFileSync(this.#file, `${JSON.stringify(this.#stored, null, 2)}\n`);
	}
}

function read(file: string): Stored {
	let value: Partial<Record<keyof Stored, unknown>>;
	try {
		value = JSON.parse(readFileSync(file, "utf8")) ?? {};
	} catch {
		return {};
	}
	const stored: Stored = {};
	if (value.updateChannel === "stable" || value.updateChannel === "nightly") {
		stored.updateChannel = value.updateChannel;
	}
	if (typeof value.productTips === "boolean") {
		stored.productTips = value.productTips;
	}
	if (typeof value.productTipsNoticeShown === "boolean") {
		stored.productTipsNoticeShown = value.productTipsNoticeShown;
	}
	return stored;
}
