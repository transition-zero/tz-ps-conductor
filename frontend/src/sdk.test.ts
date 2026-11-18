import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "vitest";

test("the SDK resolves the app's own @tanstack/react-query", () => {
	// Arrange
	const fromApp = createRequire(import.meta.url);
	const fromSdk = createRequire(fromApp.resolve("@tz-ps-conductor/sdk/client"));

	// Act
	const sdkCopy = realpathSync(fromSdk.resolve("@tanstack/react-query"));

	// Assert
	expect(sdkCopy).toBe(realpathSync(fromApp.resolve("@tanstack/react-query")));
});
