import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("takes the update channel from the version until one is chosen", () => {
	// Arrange
	const release = new Preferences(file, "1.2.0");
	const nightly = new Preferences(file, "1.2.1-nightly.20261019");
	const candidate = new Preferences(file, "1.3.0-rc.2");
	const beta = new Preferences(file, "1.3.0-beta.1");

	// Act
	const channels = [release, nightly, candidate, beta].map(
		(preferences) => preferences.updateChannel,
	);

	// Assert
	expect(channels).toEqual(["stable", "nightly", "rc", "beta"]);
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
