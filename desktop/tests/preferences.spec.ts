import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { Preferences } from "../src/preferences.ts";

let scratch: string;
let file: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-preferences-"));
	file = path.join(scratch, "user-data", "preferences.json");
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

/** Each install its own `userData`. */
function fileFor(name: string): string {
	return path.join(scratch, name, "preferences.json");
}

test("takes the update channel from the version until one is chosen", () => {
	// Arrange
	const versions = [
		"1.2.0",
		"1.2.1-nightly.20261019",
		"1.3.0-rc.2",
		"1.3.0-beta.1",
	];

	// Act
	const channels = versions.map(
		(version) => new Preferences(fileFor(version), version).updateChannel,
	);

	// Assert
	expect(channels).toEqual(["stable", "nightly", "rc", "beta"]);
});

test("keeps a nightly install on Nightly once it updates to a stable release", () => {
	// Arrange
	new Preferences(file, "1.2.4-nightly.20261118");

	// Act
	const updated = new Preferences(file, "1.3.0");

	// Assert
	expect(updated.updateChannel).toBe("nightly");
});

test("keeps a nightly install on Nightly when its preferences file cannot be written", () => {
	// Arrange
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify({ productTips: false }));
	chmodSync(file, 0o444);

	// Act
	const preferences = new Preferences(file, "1.2.4-nightly.20261118");
	chmodSync(file, 0o644);

	// Assert
	expect({
		channel: preferences.updateChannel,
		productTips: preferences.productTips,
		stored: JSON.parse(readFileSync(file, "utf8")),
	}).toEqual({
		channel: "nightly",
		productTips: false,
		stored: { productTips: false },
	});
});

test("moves a release candidate or beta install to Stable once it updates to the stable release", () => {
	// Arrange
	for (const version of ["1.3.0-rc.2", "1.3.0-beta.1"]) {
		new Preferences(fileFor(version), version);
	}

	// Act
	const channels = ["1.3.0-rc.2", "1.3.0-beta.1"].map(
		(version) => new Preferences(fileFor(version), "1.3.0").updateChannel,
	);

	// Assert
	expect(channels).toEqual(["stable", "stable"]);
});

test("keeps the update channel chosen across launches", () => {
	// Arrange
	new Preferences(file, "1.2.0").updateChannel = "rc";

	// Act
	const reopened = new Preferences(file, "1.2.0");

	// Assert
	expect(reopened.updateChannel).toBe("rc");
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
		updateChannel: "rc",
	});
});

test("falls back to the version's channel when the file cannot be read", () => {
	// Arrange
	new Preferences(file, "1.2.0").updateChannel = "nightly";
	writeFileSync(file, "{ not json");

	// Act
	const reopened = new Preferences(file, "1.2.0");

	// Assert
	expect(reopened.updateChannel).toBe("stable");
});

test("turns product tips on, with the notice not yet shown, until chosen", () => {
	// Arrange
	const preferences = new Preferences(file, "1.2.0");

	// Act
	const choices = [preferences.productTips, preferences.productTipsNoticeShown];

	// Assert
	expect(choices).toEqual([true, false]);
});

test("keeps every choice when one changes", () => {
	// Arrange
	const first = new Preferences(file, "1.2.0");
	first.updateChannel = "nightly";
	first.productTipsNoticeShown = true;

	// Act
	new Preferences(file, "1.2.0").productTips = false;

	// Assert
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
		updateChannel: "nightly",
		productTips: false,
		productTipsNoticeShown: true,
	});
});

test("has not shown the welcome until it is marked shown, and remembers it", () => {
	// Arrange
	const first = new Preferences(file, "1.2.0");
	const before = first.welcomeShown;

	// Act
	first.welcomeShown = true;

	// Assert
	expect([before, new Preferences(file, "1.2.0").welcomeShown]).toEqual([
		false,
		true,
	]);
});

test("keeps every update macOS refused across launches, a second refusal keeping the first", () => {
	// Arrange
	const first = new Preferences(file, "1.2.0");
	first.refuseUpdate("1.3.0");
	first.refuseUpdate("1.4.0-nightly.20261201");

	// Act
	const reopened = new Preferences(file, "1.2.0");

	// Assert
	expect(reopened.refusedUpdates).toEqual(["1.3.0", "1.4.0-nightly.20261201"]);
});

test("keeps only the latest ten refused updates", () => {
	// Arrange
	const preferences = new Preferences(file, "1.2.0");

	// Act
	for (let patch = 0; patch < 12; patch += 1) {
		preferences.refuseUpdate(`1.3.${patch}`);
	}

	// Assert
	expect(new Preferences(file, "1.2.0").refusedUpdates).toEqual(
		Array.from({ length: 10 }, (_, index) => `1.3.${index + 2}`),
	);
});

test("keeps the main window's bounds across launches", () => {
	// Arrange
	const first = new Preferences(file, "1.2.0");
	const before = first.mainWindow;

	// Act
	first.mainWindow = {
		x: 10,
		y: 40,
		width: 1200,
		height: 800,
		fullScreen: true,
	};

	// Assert
	expect([before, new Preferences(file, "1.2.0").mainWindow]).toEqual([
		undefined,
		{ x: 10, y: 40, width: 1200, height: 800, fullScreen: true },
	]);
});

test("ignores saved window bounds that are not numbers", () => {
	// Arrange
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(
		file,
		JSON.stringify({
			mainWindow: {
				x: "10",
				y: 40,
				width: 1200,
				height: 800,
				fullScreen: false,
			},
		}),
	);

	// Act
	const preferences = new Preferences(file, "1.2.0");

	// Assert
	expect(preferences.mainWindow).toBeUndefined();
});
