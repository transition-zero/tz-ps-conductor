import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	channelOf,
	isUpdateChannel,
	type UpdateChannel,
} from "./release-channels.ts";
import type { SavedWindow } from "./window-bounds.ts";

const REFUSED_KEPT = 10;

interface Stored {
	updateChannel?: UpdateChannel;
	productTips?: boolean;
	productTipsNoticeShown?: boolean;
	welcomeShown?: boolean;
	refusedUpdates?: string[];
	mainWindow?: SavedWindow;
}

/** What the user chose in the app, in a JSON file under Electron's `userData`. A file
 * that cannot be read is treated as empty, and the next choice rewrites it. */
export class Preferences {
	readonly #file: string;
	readonly #defaultChannel: UpdateChannel;
	#stored: Stored;

	constructor(file: string, currentVersion: string) {
		this.#file = file;
		this.#defaultChannel = channelOf(currentVersion) ?? "stable";
		this.#stored = read(file);
		// The Nightly channel also takes stable releases, so without this a nightly user
		// who never chose would read Stable from the next stable release they install.
		if (
			this.#stored.updateChannel === undefined &&
			this.#defaultChannel === "nightly"
		) {
			// The app starts without it: #write keeps the change in memory first.
			try {
				this.#write({ updateChannel: "nightly" });
			} catch {}
		}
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

	get welcomeShown(): boolean {
		return this.#stored.welcomeShown ?? false;
	}

	set welcomeShown(welcomeShown: boolean) {
		this.#write({ welcomeShown });
	}

	get mainWindow(): SavedWindow | undefined {
		return this.#stored.mainWindow;
	}

	set mainWindow(mainWindow: SavedWindow) {
		this.#write({ mainWindow });
	}

	get refusedUpdates(): readonly string[] {
		return this.#stored.refusedUpdates ?? [];
	}

	/** Keeps the latest few, which is all a check can still be offered. */
	refuseUpdate(version: string): void {
		const kept = this.refusedUpdates.filter((refused) => refused !== version);
		this.#write({
			refusedUpdates: [...kept, version].slice(-REFUSED_KEPT),
		});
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
	if (isUpdateChannel(value.updateChannel)) {
		stored.updateChannel = value.updateChannel;
	}
	if (typeof value.productTips === "boolean") {
		stored.productTips = value.productTips;
	}
	if (typeof value.productTipsNoticeShown === "boolean") {
		stored.productTipsNoticeShown = value.productTipsNoticeShown;
	}
	if (typeof value.welcomeShown === "boolean") {
		stored.welcomeShown = value.welcomeShown;
	}
	if (
		Array.isArray(value.refusedUpdates) &&
		value.refusedUpdates.every((refused) => typeof refused === "string")
	) {
		stored.refusedUpdates = value.refusedUpdates;
	}
	if (isSavedWindow(value.mainWindow)) {
		stored.mainWindow = value.mainWindow;
	}
	return stored;
}

function isSavedWindow(value: unknown): value is SavedWindow {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const saved = value as Record<string, unknown>;
	return (
		["x", "y", "width", "height"].every((key) => Number.isFinite(saved[key])) &&
		typeof saved.fullScreen === "boolean"
	);
}
