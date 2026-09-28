import { afterEach, expect, test, vi } from "vitest";
import { customFetch } from "./client";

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
