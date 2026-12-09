import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { QueryClient } from "@tanstack/react-query";
import { getGetCapabilitiesSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
	vi.restoreAllMocks();
});

test("the SDK resolves the app's own @tanstack/react-query", () => {
	// Arrange
	const fromApp = createRequire(import.meta.url);
	const fromSdk = createRequire(fromApp.resolve("@tz-ps-conductor/sdk/client"));

	// Act
	const sdkCopy = realpathSync(fromSdk.resolve("@tanstack/react-query"));

	// Assert
	expect(sdkCopy).toBe(realpathSync(fromApp.resolve("@tanstack/react-query")));
});

test("a generated query fetches its path under /api", async () => {
	// Arrange
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockResolvedValue(Response.json({}, { status: 200 }));
	const queryClient = new QueryClient();

	// Act
	await queryClient.fetchQuery(getGetCapabilitiesSuspenseQueryOptions());

	// Assert
	expect(String(fetchSpy.mock.calls[0]?.[0])).toBe("/api/capabilities");
});
