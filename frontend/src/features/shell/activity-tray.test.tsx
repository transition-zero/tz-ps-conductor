import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getGetImportResponseMock } from "@tz-ps-conductor/sdk/generated/imports/imports.msw";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetRunResponseMock,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { useImportTray } from "@/features/networks/use-import-tray";
import { useDismissedRuns } from "@/features/runs/use-dismissed-runs";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { capabilities, server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const minutesAgo = (minutes: number) =>
	new Date(Date.now() - minutes * 60_000).toISOString();

function aRun(overrides: Partial<Run> = {}): Run {
	return getGetRunResponseMock({
		id: "run-1",
		status: "running",
		submitted_at: minutesAgo(5),
		started_at: minutesAgo(4),
		finished_at: null,
		failure_reason: null,
		error: null,
		network: { project: "North Sea", name: "base-2030", version_id: "v1" },
		is_network_absent: false,
		warnings: [],
		...overrides,
	});
}

const page = (...items: Run[]) => ({
	items,
	total: items.length,
	limit: 200,
	offset: 0,
});

afterEach(() => {
	vi.useRealTimers();
});

async function showTray(...runs: Run[]) {
	server.use(
		getListRunsMockHandler(page(...runs)),
		// View lands on the network's Solve tab, which these tests do not draw.
		http.get("*/projects/:project/networks/:name", () =>
			HttpResponse.json(null, { status: 404 }),
		),
	);
	return renderWithRouter({ initialLocation: "/" });
}

async function openTray(name: RegExp | string) {
	await userEvent.click(await screen.findByRole("button", { name }));
	return within(await screen.findByRole("dialog", { name: "Activity" }));
}

test("with nothing to list, the button is plain and the popover says nothing is running", async () => {
	// Arrange
	await showTray();

	// Act
	const tray = await openTray("Activity");

	// Assert
	expect(screen.getByRole("button", { name: "Activity" })).toHaveTextContent(
		"",
	);
	expect(tray.getByText("Nothing running")).toBeVisible();
	expect(
		tray.getByText(
			"Imports, exports and solves show here while they run, whichever network you are in.",
		),
	).toBeVisible();
	expect(tray.queryByRole("button", { name: "Clear finished" })).toBeNull();
});

test("the pill counts the solves and imports in flight together, queued included", async () => {
	// Arrange
	useImportTray
		.getState()
		.track(getGetImportResponseMock({ status: "running", problems: [] }));
	server.use(http.get("*/imports/:id", () => new Promise(() => {})));

	// Act
	await showTray(
		aRun({ id: "run-1" }),
		aRun({ id: "run-2", status: "queued", started_at: null }),
		aRun({ id: "run-3", status: "succeeded", finished_at: minutesAgo(1) }),
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Activity: 3 running" }),
	).toHaveTextContent("3");
	expect(screen.queryByTestId("activity-failed-dot")).toBeNull();
});

test("above 99 in flight the pill reads 99+", async () => {
	// Arrange & Act
	await showTray(
		...Array.from({ length: 100 }, (_, at) => aRun({ id: `run-${at}` })),
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Activity: 100 running" }),
	).toHaveTextContent("99+");
});

test("a failure with nothing in flight shows in the button's name, with no count", async () => {
	// Arrange & Act
	await showTray(
		aRun({
			status: "failed",
			failure_reason: "infeasible",
			finished_at: minutesAgo(6),
		}),
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Activity: 1 failed" }),
	).toHaveTextContent("");
	expect(screen.getByTestId("activity-failed-dot")).toBeInTheDocument();
});

test("a running solve shows its status and project, and View goes to its run and closes the popover", async () => {
	// Arrange
	const { router } = await showTray(aRun());
	const tray = await openTray("Activity: 1 running");

	// Assert
	expect(tray.getByText("· 1 running")).toBeVisible();
	expect(tray.getByText("Solving base-2030")).toBeVisible();
	expect(tray.getByText(/^Running · 4m \d+s · in North Sea$/)).toBeVisible();
	expect(tray.queryByRole("button", { name: "Dismiss" })).toBeNull();
	expect(tray.queryByRole("button", { name: "Cancel" })).toBeNull();
	const view = tray.getByRole("link", { name: "View" });
	expect(view).toHaveAttribute(
		"href",
		"/projects/North%20Sea/networks/base-2030/solve?run=run-1",
	);

	// Act
	await userEvent.click(view);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Activity" })).toBeNull(),
	);
	expect(router.history.location.href).toBe(
		"/projects/North%20Sea/networks/base-2030/solve?run=run-1",
	);
	expect(useDismissedRuns.getState().ids).toEqual([]);
});

test("a queued solve counts its wait from when it was submitted", async () => {
	// Arrange
	await showTray(aRun({ status: "queued", started_at: null }));

	// Act
	const tray = await openTray("Activity: 1 running");

	// Assert
	expect(tray.getByText(/^Queued · 5m \d+s · in North Sea$/)).toBeVisible();
});

test("a solved run shows how long it took, and View keeps it listed", async () => {
	// Arrange
	await showTray(
		aRun({
			status: "succeeded",
			started_at: minutesAgo(15),
			finished_at: minutesAgo(12),
		}),
	);
	const tray = await openTray("Activity");

	// Assert
	expect(tray.getByText("Solved base-2030")).toBeVisible();
	expect(tray.getByText("Took 3m 0s · 12m ago")).toBeVisible();
	expect(tray.queryByText("partly converged")).toBeNull();
	expect(tray.getByRole("button", { name: "Dismiss" })).toBeVisible();

	// Act
	await userEvent.click(tray.getByRole("link", { name: "View" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Activity" })).toBeNull(),
	);
	expect(useDismissedRuns.getState().ids).toEqual([]);
	const again = await openTray("Activity");
	expect(again.getByText("Solved base-2030")).toBeVisible();
});

test("the footer holds Clear finished, and its note sits behind an info button", async () => {
	// Arrange
	await showTray(aRun({ status: "succeeded", finished_at: minutesAgo(1) }));

	// Act
	const tray = await openTray("Activity");

	// Assert
	expect(tray.getByRole("button", { name: "Clear finished" })).toBeVisible();
	expect(
		tray.getByRole("button", {
			name: "Imports and solves carry on if you close this window. Finished ones clear after 24 hours.",
		}),
	).toBeVisible();
});

test("a modified click on View opens the run elsewhere and leaves it listed", async () => {
	// Arrange
	await showTray(aRun({ status: "succeeded", finished_at: minutesAgo(1) }));
	const tray = await openTray("Activity");

	// Act
	fireEvent.click(tray.getByRole("link", { name: "View" }), { ctrlKey: true });

	// Assert
	expect(useDismissedRuns.getState().ids).toEqual([]);
	expect(screen.getByRole("dialog", { name: "Activity" })).toBeVisible();
});

test("a dismissal is kept while a page from before it shows the run in flight", async () => {
	// Arrange
	useDismissedRuns.getState().dismiss(["run-1"]);

	// Act
	await showTray(aRun());
	await screen.findByRole("button", { name: "Activity: 1 running" });

	// Assert
	expect(useDismissedRuns.getState().ids).toEqual(["run-1"]);
});

test("a power flow that only partly converged says so", async () => {
	// Arrange
	await showTray(
		aRun({
			status: "succeeded",
			finished_at: minutesAgo(1),
			warnings: [{ type: "pf-not-converged", detail: "Not everywhere." }],
		}),
	);

	// Act
	const tray = await openTray("Activity");

	// Assert
	expect(tray.getByText("partly converged")).toBeVisible();
});

test("a failed solve says why, where and when, and can be viewed or dismissed", async () => {
	// Arrange
	await showTray(
		aRun({
			status: "failed",
			failure_reason: "infeasible",
			finished_at: minutesAgo(6),
		}),
	);

	// Act
	const tray = await openTray("Activity: 1 failed");

	// Assert
	expect(tray.getByText("· 1 failed")).toBeVisible();
	expect(tray.getByText("Couldn't solve base-2030")).toBeVisible();
	expect(
		tray.getByText(
			"Infeasible. The solver found no dispatch that meets every constraint.",
		),
	).toBeVisible();
	expect(tray.getByText("in North Sea · 6m ago")).toBeVisible();
	expect(tray.getByRole("link", { name: "View" })).toBeVisible();
	expect(tray.getByRole("button", { name: "Dismiss" })).toBeVisible();
});

test("a cancelled solve can only be dismissed", async () => {
	// Arrange
	await showTray(aRun({ status: "cancelled", finished_at: minutesAgo(2) }));
	const tray = await openTray("Activity");

	// Assert
	expect(tray.getByText("base-2030")).toBeVisible();
	expect(tray.getByText("Cancelled")).toBeVisible();
	expect(tray.queryByRole("link", { name: "View" })).toBeNull();

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Dismiss" }));

	// Assert
	expect(await tray.findByText("Nothing running")).toBeVisible();
	expect(localStorage.getItem("conductor.dismissed-runs")).toBe('["run-1"]');
});

test("a run with no network reads as a workflow run and has no View", async () => {
	// Arrange
	await showTray(aRun({ network: null }));

	// Act
	const tray = await openTray("Activity: 1 running");

	// Assert
	expect(tray.getByText("Workflow run")).toBeVisible();
	expect(tray.queryByRole("link", { name: "View" })).toBeNull();
});

test("a run that finished over 24 hours ago, or was dismissed, is left out", async () => {
	// Arrange
	useDismissedRuns.getState().dismiss(["dismissed"]);
	await showTray(
		aRun({
			id: "old",
			status: "succeeded",
			finished_at: minutesAgo(25 * 60),
			network: { project: "North Sea", name: "old-one", version_id: "v1" },
		}),
		aRun({
			id: "dismissed",
			status: "succeeded",
			finished_at: minutesAgo(5),
			network: { project: "North Sea", name: "seen-one", version_id: "v1" },
		}),
		aRun({ id: "recent", status: "succeeded", finished_at: minutesAgo(5) }),
	);

	// Act
	const tray = await openTray("Activity");

	// Assert
	expect(tray.getByText("Solved base-2030")).toBeVisible();
	expect(tray.queryByText("Solved old-one")).toBeNull();
	expect(tray.queryByText("Solved seen-one")).toBeNull();
	expect(useDismissedRuns.getState().ids).toEqual(["dismissed"]);
});

test("a solve of a deleted network is left out once it ends", async () => {
	// Arrange
	await showTray(
		aRun({
			id: "gone",
			status: "succeeded",
			finished_at: minutesAgo(5),
			is_network_absent: true,
			network: { project: "North Sea", name: "deleted-one", version_id: "v1" },
		}),
		aRun({ id: "kept", status: "succeeded", finished_at: minutesAgo(5) }),
	);

	// Act
	const tray = await openTray("Activity");

	// Assert
	expect(tray.getByText("Solved base-2030")).toBeVisible();
	expect(tray.queryByText("Solved deleted-one")).toBeNull();
});

test("a solve of a deleted network stays listed while it still runs", async () => {
	// Arrange
	await showTray(
		aRun({
			id: "running",
			status: "running",
			is_network_absent: true,
			network: { project: "North Sea", name: "deleted-one", version_id: "v1" },
		}),
	);

	// Act
	const tray = await openTray("Activity: 1 running");

	// Assert
	expect(tray.getByText("Solving deleted-one")).toBeVisible();
	expect(tray.getByText(/^Running · .* · in North Sea$/)).toBeVisible();
	// The network is gone, so its solve page would answer not found.
	expect(tray.queryByRole("link", { name: "View" })).toBeNull();
});

test("a finished run leaves when its 24 hours run out, with nothing else happening", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setTimeout", "clearTimeout", "Date"],
	});
	await showTray(
		aRun({
			status: "failed",
			failure_reason: "infeasible",
			finished_at: minutesAgo(24 * 60 - 1),
		}),
	);
	await screen.findByRole("button", { name: "Activity: 1 failed" });

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(2 * 60_000));

	// Assert
	expect(screen.getByRole("button", { name: "Activity" })).toBeVisible();
});

test("entries are ordered running, queued, failed, then finished", async () => {
	// Arrange
	const named = (name: string) => ({
		project: "North Sea",
		name,
		version_id: "v1",
	});
	await showTray(
		aRun({
			id: "a",
			status: "succeeded",
			finished_at: minutesAgo(1),
			network: named("done"),
		}),
		aRun({
			id: "b",
			status: "failed",
			finished_at: minutesAgo(1),
			network: named("broke"),
		}),
		aRun({
			id: "c",
			status: "queued",
			started_at: null,
			network: named("waits"),
		}),
		aRun({ id: "d", network: named("runs") }),
	);

	// Act
	const tray = await openTray("Activity: 2 running, 1 failed");

	// Assert
	expect(tray.getAllByRole("listitem").map((item) => item.textContent)).toEqual(
		[
			expect.stringContaining("Solving runs"),
			expect.stringContaining("Solving waits"),
			expect.stringContaining("Couldn't solve broke"),
			expect.stringContaining("Solved done"),
		],
	);
});

test("Clear finished removes solved and cancelled runs and keeps a failure", async () => {
	// Arrange
	await showTray(
		aRun({ id: "ok", status: "succeeded", finished_at: minutesAgo(1) }),
		aRun({ id: "stopped", status: "cancelled", finished_at: minutesAgo(1) }),
		aRun({
			id: "bad",
			status: "failed",
			failure_reason: "timed_out",
			finished_at: minutesAgo(1),
		}),
	);
	const tray = await openTray("Activity: 1 failed");

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Clear finished" }));

	// Assert
	expect(tray.getByText("Couldn't solve base-2030")).toBeVisible();
	expect(tray.queryByText("Solved base-2030")).toBeNull();
	expect(tray.queryByText("Cancelled")).toBeNull();
});

test("after three failed reads the tray says it cannot check on solves, and keeps the last rows", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	await showTray(aRun());
	await screen.findByRole("button", { name: "Activity: 1 running" });
	server.use(
		http.get("*/runs", () => HttpResponse.json(null, { status: 503 })),
	);

	// Act
	for (let read = 0; read < 2; read++)
		await act(async () => vi.advanceTimersByTimeAsync(5_000));
	const tray = await openTray("Activity: 1 running");

	// Assert
	expect(
		await tray.findByText("Can't check on solves. Trying again."),
	).toBeVisible();
	expect(tray.getByText("Solving base-2030")).toBeVisible();
});

async function showIdleTray({ mcp }: { mcp: boolean }) {
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	server.use(getGetCapabilitiesMockHandler(capabilities({ mcp })));
	await showTray();
	await screen.findByRole("button", { name: "Activity" });
	// The poll starts once the capabilities are read.
	await act(async () => vi.advanceTimersByTimeAsync(0));
	server.use(getListRunsMockHandler(page(aRun({ status: "queued" }))));
}

test("while the MCP server is served, a solve started elsewhere shows with no run in flight before it", async () => {
	// Arrange
	await showIdleTray({ mcp: true });

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(
		await screen.findByRole("button", { name: "Activity: 1 running" }),
	).toBeVisible();
});

test("a solve the MCP server's client started shows each status it moves to", async () => {
	// Arrange
	await showIdleTray({ mcp: true });
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	const tray = await openTray("Activity: 1 running");
	expect(await tray.findByText(/^Queued · /)).toBeVisible();

	// Act
	server.use(getListRunsMockHandler(page(aRun())));
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(await tray.findByText("Solving base-2030")).toBeVisible();

	// Act
	server.use(
		getListRunsMockHandler(
			page(aRun({ status: "failed", finished_at: minutesAgo(0) })),
		),
	);
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(
		await screen.findByRole("button", { name: "Activity: 1 failed" }),
	).toBeVisible();
});

test("without the MCP server, the tray reads no runs while none is in flight", async () => {
	// Arrange
	await showIdleTray({ mcp: false });

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(screen.getByRole("button", { name: "Activity" })).toBeVisible();
});

const northSea = { project: "North Sea", name: "base-2030", id: "run-1" };

function notifications() {
	const show = vi.fn(async () => {});
	const opened: { open?: (run: typeof northSea) => void } = {};
	window.desktop = {
		notifications: {
			show,
			onOpen: (listener) => {
				opened.open = listener;
				return () => {
					opened.open = undefined;
				};
			},
		},
	};
	const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
	onTestFinished(() => {
		delete window.desktop;
		hasFocus.mockRestore();
	});
	return { show, hasFocus, opened };
}

async function settle(...runs: Run[]) {
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	const view = await showTray(aRun());
	await screen.findByRole("button", { name: "Activity: 1 running" });
	server.use(getListRunsMockHandler(page(...runs)));
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	return view;
}

test("a solve that fails while the window is unfocused is notified with the tray's words", async () => {
	// Arrange
	const { show } = notifications();

	// Act
	await settle(
		aRun({
			status: "failed",
			failure_reason: "infeasible",
			finished_at: minutesAgo(0),
		}),
	);

	// Assert
	await waitFor(() =>
		expect(show).toHaveBeenCalledWith({
			title: "Couldn't solve base-2030",
			body: "Infeasible. The solver found no dispatch that meets every constraint.",
			run: northSea,
		}),
	);
	expect(show).toHaveBeenCalledOnce();
});

test("a solve that succeeds is notified with how long it took and the run to open", async () => {
	// Arrange
	const { show } = notifications();

	// Act
	await settle(
		aRun({
			status: "succeeded",
			started_at: minutesAgo(4),
			finished_at: minutesAgo(0),
			objective: null,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(show).toHaveBeenCalledWith({
			title: "Solved base-2030",
			body: "Took 4m 0s",
			run: northSea,
		}),
	);
});

test("a solve that succeeds with an objective is notified with it", async () => {
	// Arrange
	const { show } = notifications();

	// Act
	await settle(
		aRun({
			status: "succeeded",
			started_at: minutesAgo(4),
			finished_at: minutesAgo(0),
			objective: 1.24e9,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(show).toHaveBeenCalledWith({
			title: "Solved base-2030",
			body: "Took 4m 0s · objective 1.24 × 10⁹",
			run: northSea,
		}),
	);
});

test("a solve that partly converges is notified as such", async () => {
	// Arrange
	const { show } = notifications();

	// Act
	await settle(
		aRun({
			status: "succeeded",
			finished_at: minutesAgo(0),
			warnings: [{ type: "pf-not-converged", detail: "Not everywhere." }],
		}),
	);

	// Assert
	await waitFor(() =>
		expect(show).toHaveBeenCalledWith({
			title: "Solved base-2030, partly converged",
			body: "Power flow did not converge everywhere. Check the warnings before you use the results.",
			run: northSea,
		}),
	);
});

test("a solve that starts and fails between two reads is notified", async () => {
	// Arrange
	const { show } = notifications();

	// Act
	await settle(
		aRun({
			id: "run-2",
			status: "failed",
			failure_reason: "infeasible",
			submitted_at: minutesAgo(0),
			finished_at: minutesAgo(0),
		}),
		aRun(),
	);

	// Assert
	await waitFor(() =>
		expect(show).toHaveBeenCalledWith({
			title: "Couldn't solve base-2030",
			body: "Infeasible. The solver found no dispatch that meets every constraint.",
			run: { ...northSea, id: "run-2" },
		}),
	);
	expect(show).toHaveBeenCalledOnce();
});

test("an older run that a delete brings into the list is not notified", async () => {
	// Arrange
	const { show } = notifications();
	const failed = { status: "failed", failure_reason: "infeasible" } as const;

	// Act
	await settle(
		aRun({
			...failed,
			id: "run-2",
			submitted_at: minutesAgo(0),
			finished_at: minutesAgo(0),
		}),
		aRun(),
		aRun({
			...failed,
			id: "run-0",
			submitted_at: minutesAgo(60),
			finished_at: minutesAgo(59),
		}),
	);

	// Assert
	await waitFor(() =>
		expect(show).toHaveBeenCalledWith(
			expect.objectContaining({ run: { ...northSea, id: "run-2" } }),
		),
	);
	expect(show).toHaveBeenCalledOnce();
});

test("the desktop app opening a run's notice opens its Solve page", async () => {
	// Arrange
	const { opened } = notifications();
	const { router } = await showTray(aRun());
	await screen.findByRole("button", { name: "Activity: 1 running" });

	// Act
	act(() => opened.open?.(northSea));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/North Sea/networks/base-2030/solve",
		),
	);
	expect(router.state.location.search).toEqual({ run: "run-1" });
});

test("nothing is notified while the window is focused", async () => {
	// Arrange
	const { show, hasFocus } = notifications();
	hasFocus.mockReturnValue(true);

	// Act
	await settle(aRun({ status: "succeeded", finished_at: minutesAgo(0) }));

	// Assert
	expect(await screen.findByRole("button", { name: "Activity" })).toBeVisible();
	expect(show).not.toHaveBeenCalled();
});

test("nothing is notified for a cancelled solve", async () => {
	// Arrange
	const { show } = notifications();

	// Act
	await settle(aRun({ status: "cancelled", finished_at: minutesAgo(0) }));

	// Assert
	expect(await screen.findByRole("button", { name: "Activity" })).toBeVisible();
	expect(show).not.toHaveBeenCalled();
});

test("opening the tray sends activity_tray_opened with how many are in progress", async () => {
	// Arrange
	const track = startUserpilot();
	await showTray(
		aRun({ id: "run-1" }),
		aRun({ id: "run-2", status: "queued", started_at: null }),
		aRun({ id: "run-3", status: "failed", finished_at: minutesAgo(1) }),
	);

	// Act
	await openTray("Activity: 2 running, 1 failed");

	// Assert
	expect(track.mock.calls).toEqual([["activity_tray_opened", { running: 2 }]]);
});
