import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import { expect, test } from "vitest";
import {
	createQueryClient,
	invalidatePath,
	removeListItems,
} from "./query-client";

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

test("an item leaves every cached page of its list, and only those pages lose one from their total", () => {
	// Arrange
	const queryClient = new QueryClient();
	const page = (names: string[], total: number) => ({
		items: names.map((name) => ({ name })),
		total,
	});
	queryClient.setQueryData(
		["/projects", { search: "p" }],
		page(["p1", "p2"], 9),
	);
	queryClient.setQueryData(["/projects", { search: "x" }], page(["x1"], 1));
	queryClient.setQueryData(["/projects", "all"], { items: [{ name: "p1" }] });
	queryClient.setQueryData(["/projects/p1"], { name: "p1" });

	// Act
	removeListItems<{ name: string }>(
		queryClient,
		"/projects",
		(item) => item.name === "p1",
	);

	// Assert
	expect(queryClient.getQueryData(["/projects", { search: "p" }])).toEqual(
		page(["p2"], 8),
	);
	expect(queryClient.getQueryData(["/projects", { search: "x" }])).toEqual(
		page(["x1"], 1),
	);
	expect(queryClient.getQueryData(["/projects", "all"])).toEqual({ items: [] });
	expect(queryClient.getQueryData(["/projects/p1"])).toEqual({ name: "p1" });
});
