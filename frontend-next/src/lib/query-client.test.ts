import { ApiError } from "@tz-ps-conductor/sdk/client";
import { expect, test } from "vitest";
import { createQueryClient, invalidatePath } from "./query-client";

const retry = createQueryClient().getDefaultOptions().queries?.retry as (
	failureCount: number,
	error: unknown,
) => boolean;

test("a 4xx is not retried", () => {
	expect(retry(0, new ApiError(404, null))).toBe(false);
});

test("any other error is retried three times", () => {
	expect([0, 1, 2, 3].map((n) => retry(n, new ApiError(500, null)))).toEqual([
		true,
		true,
		true,
		false,
	]);
});

test("a path invalidates itself and what is under it, not a sibling that shares its start", async () => {
	// Arrange
	const queryClient = createQueryClient();
	for (const key of [
		"/projects/gb",
		"/projects/gb/networks/x",
		"/projects/gb2",
	])
		queryClient.setQueryData([key], 1);

	// Act
	await invalidatePath(queryClient, "/projects/gb");

	// Assert
	expect(
		queryClient
			.getQueryCache()
			.getAll()
			.filter((query) => query.state.isInvalidated)
			.map((query) => query.queryKey[0]),
	).toEqual(["/projects/gb", "/projects/gb/networks/x"]);
});
