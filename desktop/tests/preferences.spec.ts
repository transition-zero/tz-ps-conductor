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

	// Act
	const channels = [release.updateChannel, nightly.updateChannel];

	// Assert
	expect(channels).toEqual(["stable", "nightly"]);
});

test("keeps the update channel chosen across launches", () => {
	// Arrange
	new Preferences(file, "1.2.0").updateChannel = "nightly";

	// Act
	const reopened = new Preferences(file, "1.2.0");

	// Assert
	expect(reopened.updateChannel).toBe("nightly");
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
		updateChannel: "nightly",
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
