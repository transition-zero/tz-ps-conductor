import {
	isCancelledError,
	QueryClient,
	QueryObserver,
} from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import { expect, test } from "vitest";
import { waitFor } from "@/test/render";
import {
	createQueryClient,
	invalidatePath,
	queryAgainIfCancelled,
	removeListItems,
	resetPath,
	updateListItems,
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

test("an update reaches every cached page of its list, an infinite read's pages included", () => {
	// Arrange
	const queryClient = new QueryClient();
	const page = (names: string[]) => ({
		items: names.map((name) => ({ name })),
	});
	queryClient.setQueryData(["/networks", { limit: 6 }], page(["a", "b"]));
	queryClient.setQueryData(["/networks", { sort: "name" }], page(["b", "a"]));
	queryClient.setQueryData(["/networks", { limit: 6 }, "pages"], {
		pages: [page(["a"])],
		pageParams: [0],
	});
	queryClient.setQueryData(["/networks/a"], { name: "a" });

	// Act
	updateListItems<{ name: string }>(queryClient, "/networks", (item) =>
		item.name === "a" ? { name: "a2" } : item,
	);

	// Assert
	expect(queryClient.getQueryData(["/networks", { limit: 6 }])).toEqual(
		page(["a2", "b"]),
	);
	expect(queryClient.getQueryData(["/networks", { sort: "name" }])).toEqual(
		page(["b", "a2"]),
	);
	expect(
		queryClient.getQueryData(["/networks", { limit: 6 }, "pages"]),
	).toEqual({ pages: [page(["a2"])], pageParams: [0] });
	expect(queryClient.getQueryData(["/networks/a"])).toEqual({ name: "a" });
});

test("a reset reads again a mounted read that never goes stale", async () => {
	// Arrange
	const queryClient = createQueryClient();
	let served = "deleted network's";
	const observer = new QueryObserver(queryClient, {
		queryKey: ["/projects/gb/networks/x/values:query", "1"],
		queryFn: async () => served,
		staleTime: "static",
	});
	const unsubscribe = observer.subscribe(() => {});
	await waitFor(() =>
		expect(observer.getCurrentResult().data).toBe("deleted network's"),
	);
	served = "new network's";

	// Act
	await resetPath(queryClient, "/projects/gb/networks/x");

	// Assert
	expect(observer.getCurrentResult().data).toBe("new network's");
	unsubscribe();
});

test("a read a reset cancels is asked again, and answers", async () => {
	// Arrange
	const queryClient = createQueryClient();
	let served = "deleted network's";
	let asked = 0;
	const read = queryAgainIfCancelled(queryClient, {
		queryKey: ["/projects/gb/networks/x"],
		queryFn: () => {
			asked += 1;
			return new Promise((resolve) => setTimeout(() => resolve(served), 1));
		},
		staleTime: "static",
	});

	// Act
	await resetPath(queryClient, "/projects/gb/networks/x");
	served = "new network's";

	// Assert
	expect(await read).toBe("new network's");
	expect(asked).toBe(2);
});

test("a read cancelled twice gives up, and the error reaches the caller", async () => {
	// Arrange
	const queryClient = createQueryClient();
	let asked = 0;
	let announce: () => void = () => {};
	const nextAttempt = () =>
		new Promise<void>((resolve) => {
			announce = resolve;
		});
	const firstAttempt = nextAttempt();
	const read = queryAgainIfCancelled(queryClient, {
		queryKey: ["/projects/gb/networks/x"],
		queryFn: () => {
			asked += 1;
			announce();
			return new Promise((resolve) => setTimeout(() => resolve("read"), 20));
		},
		staleTime: "static",
	});
	await firstAttempt;
	const secondAttempt = nextAttempt();

	// Act
	await resetPath(queryClient, "/projects/gb/networks/x");
	await secondAttempt;
	await resetPath(queryClient, "/projects/gb/networks/x");

	// Assert
	await expect(read).rejects.toSatisfy(isCancelledError);
	expect(asked).toBe(2);
});

test("a read that fails for another reason is not asked again", async () => {
	// Arrange
	const queryClient = createQueryClient();
	let asked = 0;
	const read = queryAgainIfCancelled(queryClient, {
		queryKey: ["/projects/gb/networks/x"],
		queryFn: () => {
			asked += 1;
			return Promise.reject(new ApiError(500, null));
		},
		retry: false,
	});

	// Assert
	await expect(read).rejects.toBeInstanceOf(ApiError);
	expect(asked).toBe(1);
});
