import { afterEach, expect, test, vi } from "vitest";
import { apiUrl, customFetch } from "./client";

afterEach(() => {
	vi.restoreAllMocks();
});

test("a request goes under /api by default", async () => {
	// Arrange
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockResolvedValue(new Response(null, { status: 204 }));

	// Act
	await customFetch("/projects");

	// Assert
	expect(fetchSpy).toHaveBeenCalledOnce();
	expect(String(fetchSpy.mock.calls[0]?.[0])).toMatch(/^\/api\//);
});

test("a link to the API goes under /api by default", () => {
	// Act
	const url = apiUrl("/exports/e-1/file");

	// Assert
	expect(url).toBe("/api/exports/e-1/file");
});
