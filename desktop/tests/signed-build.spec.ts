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

test("a package.json stamped signed: true reads as signed", () => {
	// Arrange
	write({ name: "tz-ps-composer-desktop", signed: true });

	// Act
	const signed = isSignedBuild(scratch);

	// Assert
	expect(signed).toBe(true);
});

test("a package.json with no stamp, or any stamp but the boolean true, reads as unsigned", () => {
	// Arrange, Act
	write({ name: "tz-ps-composer-desktop" });
	const absent = isSignedBuild(scratch);
	write({ signed: "true" });
	const text = isSignedBuild(scratch);
	write({ signed: false });
	const stampedFalse = isSignedBuild(scratch);

	// Assert
	expect([absent, text, stampedFalse]).toEqual([false, false, false]);
});

test("a missing or malformed package.json reads as unsigned", () => {
	// Arrange, Act
	const missing = isSignedBuild(scratch);
	writeFileSync(path.join(scratch, "package.json"), "{");
	const broken = isSignedBuild(scratch);

	// Assert
	expect([missing, broken]).toEqual([false, false]);
});
