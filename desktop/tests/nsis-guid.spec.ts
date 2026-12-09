import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, test } from "@playwright/test";

const OLD_APP_ID = "org.transitionzero.composer";

// The packages electron-builder itself loads, so an upgrade that changes how it derives
// the GUID fails here.
const electronBuilder = createRequire(
	createRequire(import.meta.url).resolve("electron-builder"),
);
const builder = createRequire(electronBuilder.resolve("app-builder-lib"));

test("the Windows installer keeps the GUID electron-builder derived from the old appId, so it replaces the old app", () => {
	// Arrange
	const { UUID } = builder("builder-util-runtime");
	const nsisTarget = readFileSync(
		builder.resolve("app-builder-lib/out/targets/nsis/NsisTarget.js"),
		"utf8",
	);
	const namespace =
		/ELECTRON_BUILDER_NS_UUID = .*UUID\.parse\("([^"]+)"\)/.exec(
			nsisTarget,
		)?.[1];
	const config = readFileSync(
		path.join(import.meta.dirname, "..", "electron-builder.yml"),
		"utf8",
	);

	// Act
	const guid = /^nsis:\n(?:[ #].*\n)*? {2}guid: (\S+)$/m.exec(config)?.[1];

	// Assert
	expect(namespace).toBeDefined();
	expect(guid).toBe(UUID.v5(OLD_APP_ID, UUID.parse(namespace ?? "")));
});
