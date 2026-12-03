import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { isSignedBuild } from "../src/signed-build.ts";

let scratch: string;

test.beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-signed-build-"));
});

test.afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function write(body: object) {
	writeFileSync(path.join(scratch, "package.json"), JSON.stringify(body));
}

test("a build the release workflows stamped as signed reads as signed", () => {
	// Arrange
	write({ name: "tz-ps-composer-desktop", signed: true });

	// Act
	const signed = isSignedBuild(scratch);

	// Assert
	expect(signed).toBe(true);
});

test("an unstamped build, as a push or pull request builds, reads as unsigned", () => {
	// Act
	write({ name: "tz-ps-composer-desktop" });
	const absent = isSignedBuild(scratch);
	write({ signed: "true" });
	const text = isSignedBuild(scratch);
	write({ signed: false });
	const stampedFalse = isSignedBuild(scratch);

	// Assert
	expect([absent, text, stampedFalse]).toEqual([false, false, false]);
});

test("a build with no readable package.json reads as unsigned", () => {
	// Act
	const missing = isSignedBuild(scratch);
	writeFileSync(path.join(scratch, "package.json"), "{");
	const broken = isSignedBuild(scratch);

	// Assert
	expect([missing, broken]).toEqual([false, false]);
});
