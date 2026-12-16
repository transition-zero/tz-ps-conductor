import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import {
	getGetRunQueryOptions,
	getListRunsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	getGetRunMockHandler,
	getGetRunResponseMock,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { expect, test } from "vitest";
import { networkRunsQueryOptions } from "@/features/runs/utils";
import { act, renderWithQuery, renderWithRouter } from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { RunEndTracking } from "./run-end-tracking";

const LIMIT_ONE = { project: "gb", network: "zonal", limit: 1 };

function run(status: Run["status"], extra: Partial<Run> = {}): Run {
	return getGetRunResponseMock({
		id: "r-1",
		status,
		failure_reason: null,
		started_at: null,
		finished_at: null,
		...extra,
	}) as Run;
}

const page = (item: Run) => ({ items: [item], total: 1, limit: 1, offset: 0 });

function answerRunsWith(current: { run: Run }) {
	server.use(
		getGetRunMockHandler(() => current.run),
		getListRunsMockHandler(() => page(current.run)),
	);
}

const runEnds = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "run_ended");

test.each([
	["succeeded", "succeeded", {}, { outcome: "succeeded" }],
	["cancelled", "cancelled", {}, { outcome: "cancelled" }],
	[
		"failed",
		"failed",
		{ failure_reason: "out_of_memory" },
		{ outcome: "failed", reason: "out_of_memory" },
	],
	[
		"failed, with a reason the API does not list",
		"failed",
		{ failure_reason: "iberia" as Run["failure_reason"] },
		{ outcome: "failed" },
	],
	[
		"infeasible",
		"failed",
		{ failure_reason: "infeasible" },
		{ outcome: "infeasible", reason: "infeasible" },
	],
] as const)(
	"a run seen to go from running to %s sends run_ended once",
	async (_, status, extra, properties) => {
		// Arrange
		const track = startUserpilot();
		const { queryClient } = await renderWithRouter({ initialLocation: "/" });
		const current = { run: run("running") };
		answerRunsWith(current);
		await act(async () => queryClient.fetchQuery(getGetRunQueryOptions("r-1")));

		// Act
		current.run = run(status, extra);
		await act(async () =>
			queryClient.refetchQueries(getGetRunQueryOptions("r-1")),
		);
		await act(async () =>
			queryClient.refetchQueries(getGetRunQueryOptions("r-1")),
		);

		// Assert
		expect(runEnds(track)).toEqual([["run_ended", properties]]);
	},
);

test.each([
	["59.9", "under_1m"],
	["60", "1m_10m"],
	["599", "1m_10m"],
	["600", "10m_1h"],
	["3600", "over_1h"],
] as const)(
	"a run that solved for %s seconds sends run_ended with a duration of %s",
	async (seconds, duration) => {
		// Arrange
		const track = startUserpilot();
		const { queryClient } = await renderWithRouter({ initialLocation: "/" });
		const current = { run: run("running") };
		answerRunsWith(current);
		await act(async () => queryClient.fetchQuery(getGetRunQueryOptions("r-1")));
		const started = Date.parse("2026-12-15T09:00:00Z");

		// Act
		current.run = run("succeeded", {
			started_at: new Date(started).toISOString(),
			finished_at: new Date(started + Number(seconds) * 1000).toISOString(),
		});
		await act(async () =>
			queryClient.refetchQueries(getGetRunQueryOptions("r-1")),
		);

		// Assert
		expect(runEnds(track)).toEqual([
			["run_ended", { outcome: "succeeded", duration }],
		]);
	},
);

test("a run that never started sends run_ended with no duration", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	const current = { run: run("queued") };
	answerRunsWith(current);
	await act(async () => queryClient.fetchQuery(getGetRunQueryOptions("r-1")));

	// Act
	current.run = run("failed", {
		failure_reason: "out_of_memory",
		finished_at: "2026-12-15T09:00:00Z",
	});
	await act(async () =>
		queryClient.refetchQueries(getGetRunQueryOptions("r-1")),
	);

	// Assert
	expect(runEnds(track)).toEqual([
		["run_ended", { outcome: "failed", reason: "out_of_memory" }],
	]);
});

test("a run seen to end in a listing sends run_ended", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	const current = { run: run("running") };
	answerRunsWith(current);
	await act(async () =>
		queryClient.fetchQuery(getListRunsQueryOptions(LIMIT_ONE)),
	);

	// Act
	current.run = run("succeeded");
	await act(async () =>
		queryClient.refetchQueries(getListRunsQueryOptions(LIMIT_ONE)),
	);

	// Assert
	expect(runEnds(track)).toEqual([["run_ended", { outcome: "succeeded" }]]);
});

test("a run seen to end by a listing and by its own query sends run_ended once", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	const current = { run: run("queued") };
	answerRunsWith(current);
	await act(async () =>
		Promise.all([
			queryClient.fetchQuery(getGetRunQueryOptions("r-1")),
			queryClient.fetchQuery(getListRunsQueryOptions(LIMIT_ONE)),
		]),
	);

	// Act
	current.run = run("succeeded");
	await act(async () =>
		queryClient.refetchQueries(getListRunsQueryOptions(LIMIT_ONE)),
	);
	await act(async () =>
		queryClient.refetchQueries(getGetRunQueryOptions("r-1")),
	);

	// Assert
	expect(runEnds(track)).toEqual([["run_ended", { outcome: "succeeded" }]]);
});

test("a run seen running in a network's runs and finished in its own query sends run_ended", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	const current = { run: run("running") };
	answerRunsWith(current);
	await act(async () =>
		queryClient.fetchQuery(networkRunsQueryOptions("gb", "zonal")),
	);

	// Act
	current.run = run("succeeded");
	await act(async () => queryClient.fetchQuery(getGetRunQueryOptions("r-1")));

	// Assert
	expect(runEnds(track)).toEqual([["run_ended", { outcome: "succeeded" }]]);
});

test("a stale listing that shows an ended run running again does not send run_ended twice", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	const single = { run: run("running") };
	const listed = { run: run("running") };
	server.use(
		getGetRunMockHandler(() => single.run),
		getListRunsMockHandler(() => page(listed.run)),
	);
	await act(async () => queryClient.fetchQuery(getGetRunQueryOptions("r-1")));
	single.run = run("succeeded");
	await act(async () =>
		queryClient.refetchQueries(getGetRunQueryOptions("r-1")),
	);

	// Act
	await act(async () =>
		queryClient.fetchQuery(getListRunsQueryOptions(LIMIT_ONE)),
	);
	listed.run = run("succeeded");
	await act(async () =>
		queryClient.refetchQueries(getListRunsQueryOptions(LIMIT_ONE)),
	);

	// Assert
	expect(runEnds(track)).toEqual([["run_ended", { outcome: "succeeded" }]]);
});

test("a run first seen finished sends nothing, even after a stale listing shows it running", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	const listed = { run: run("running") };
	server.use(
		getGetRunMockHandler(() => run("succeeded")),
		getListRunsMockHandler(() => page(listed.run)),
	);

	// Act
	await act(async () => queryClient.fetchQuery(getGetRunQueryOptions("r-1")));
	await act(async () =>
		queryClient.fetchQuery(getListRunsQueryOptions(LIMIT_ONE)),
	);
	listed.run = run("succeeded");
	await act(async () =>
		queryClient.refetchQueries(getListRunsQueryOptions(LIMIT_ONE)),
	);

	// Assert
	expect(runEnds(track)).toEqual([]);
});

test("a run cached running before the subscriber mounts sends run_ended when it ends", async () => {
	// Arrange
	const track = startUserpilot();
	const current = { run: run("running") };
	answerRunsWith(current);
	const { queryClient, rerender } = renderWithQuery(<div />);
	await act(async () => queryClient.fetchQuery(getGetRunQueryOptions("r-1")));
	rerender(<RunEndTracking />);

	// Act
	current.run = run("succeeded");
	await act(async () =>
		queryClient.refetchQueries(getGetRunQueryOptions("r-1")),
	);

	// Assert
	expect(runEnds(track)).toEqual([["run_ended", { outcome: "succeeded" }]]);
});

test.each(["the listing", "the run's own query"])(
	"runs cached before the subscriber mounts send nothing when a listing and a run's own query disagree, with %s cached first",
	async (first) => {
		// Arrange
		const track = startUserpilot();
		const listed = { run: run("running") };
		server.use(
			getGetRunMockHandler(() => run("succeeded")),
			getListRunsMockHandler(() => page(listed.run)),
		);
		const { queryClient, rerender } = renderWithQuery(<div />);
		const readListing = () =>
			queryClient.fetchQuery(getListRunsQueryOptions(LIMIT_ONE));
		const readRun = () => queryClient.fetchQuery(getGetRunQueryOptions("r-1"));
		const reads: (() => Promise<unknown>)[] =
			first === "the listing" ? [readListing, readRun] : [readRun, readListing];
		for (const read of reads) {
			await act(read);
		}

		// Act
		rerender(<RunEndTracking />);
		listed.run = run("succeeded");
		await act(async () =>
			queryClient.refetchQueries(getListRunsQueryOptions(LIMIT_ONE)),
		);

		// Assert
		expect(runEnds(track)).toEqual([]);
	},
);

test("a status change in a query that is not a run's sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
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
	expect(runEnds(track)).toEqual([]);
});
