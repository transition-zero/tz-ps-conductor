import {
	getGetRunQueryKey,
	getListRunsQueryKey,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { expect, test } from "vitest";
import { run } from "#/test/fixtures";
import { act, renderWithRouter } from "#/test/render";
import { startUserpilot } from "#/test/usage-events";

const LIMIT_ONE = { project: "Iberia 2035", network: "iberia-base", limit: 1 };

test("a run seen to end by two screens sends run_ended once", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects",
	});
	const running = run("r-1", { status: "running" });
	const failed = run("r-1", {
		status: "failed",
		failure_reason: "infeasible",
	});
	const listing = (item: typeof running) => ({
		items: [item],
		total: 1,
		limit: 1,
		offset: 0,
	});
	act(() => {
		queryClient.setQueryData(getGetRunQueryKey("r-1"), running);
		queryClient.setQueryData(getListRunsQueryKey(LIMIT_ONE), listing(running));
	});

	// Act
	act(() => {
		queryClient.setQueryData(getListRunsQueryKey(LIMIT_ONE), listing(failed));
		queryClient.setQueryData(getGetRunQueryKey("r-1"), failed);
	});

	// Assert
	expect(track.mock.calls.filter(([event]) => event === "run_ended")).toEqual([
		["run_ended", { outcome: "infeasible", reason: "infeasible" }],
	]);
});

test("a run first seen finished sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects",
	});

	// Act
	act(() => {
		queryClient.setQueryData(
			getGetRunQueryKey("r-2"),
			run("r-2", { status: "succeeded" }),
		);
	});

	// Assert
	expect(track).not.toHaveBeenCalledWith("run_ended", expect.anything());
});

test("a status change in a query that is not a run's sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects",
	});
	act(() => {
		queryClient.setQueryData(["/imports/i-1"], {
			id: "i-1",
			status: "running",
		});
	});

	// Act
	act(() => {
		queryClient.setQueryData(["/imports/i-1"], { id: "i-1", status: "failed" });
	});

	// Assert
	expect(track).not.toHaveBeenCalledWith("run_ended", expect.anything());
});
