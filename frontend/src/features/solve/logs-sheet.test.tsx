import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { Run, RunMethod } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkMethodsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunLogMockHandler,
	getGetRunMockHandler,
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { beforeEach, expect, test } from "vitest";
import { useLogsSheetHeight } from "@/features/solve/use-logs-sheet-height";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";
const STARTED = "2026-11-25T10:00:00Z";

const OPTIMISE = {
	name: "optimize",
	label: "Optimise",
	description: "Optimise the network.",
	preconditions: [],
	writes: "results",
	has_objective: true,
	options: [],
} as RunMethod;

let runs: Run[];

function run(status: Run["status"], extra: Partial<Run> = {}): Run {
	return getGetRunResponseMock({
		id: "r1",
		status,
		method: "optimize",
		solve_params: {},
		started_at: STARTED,
		objective: null,
		failure_reason: null,
		output_version_id: null,
		warnings: [],
		...extra,
		network: { project: "gb", name: "zonal", version_id: "id5" },
	});
}

beforeEach(() => {
	runs = [run("succeeded")];
	server.use(
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "PyPSA",
				version_id: "id6",
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: Number(String(params.versionId).slice(2)),
			}),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetCapabilitiesMockHandler(),
		getListFrameworkMethodsMockHandler({ items: [OPTIMISE] }),
		getListNetworkMethodsMockHandler({
			version_id: "id6",
			items: [
				{ name: "optimize", is_available: true, reason: null, detail: "" },
			],
		}),
		getListRunsMockHandler(() => ({
			items: runs,
			total: runs.length,
			limit: 10,
			offset: 0,
		})),
		getGetRunMockHandler(
			({ params }) =>
				runs.find((each) => each.id === params.id) ?? run("succeeded"),
		),
		getGetRunLogMockHandler(({ params }) => ({
			lines: [
				{
					seq: 1,
					at: STARTED,
					source: "solver",
					text: `Running HiGHS for ${String(params.id)}`,
				},
			],
			next_after: 1,
			complete: true,
			attempt: { job_id: "j1", attempt: 1, restart: 0 },
		})),
	);
});

const pill = (name: string | RegExp = "Succeeded") =>
	screen.findByRole("button", { name });

test("the last-run pill opens the latest run's log as a sheet over the tab, and closes it again", async () => {
	// Arrange
	runs = [run("succeeded", { id: "r2" }), run("failed", { id: "r1" })];
	await renderWithRouter({ initialLocation: NETWORK });
	const button = await pill();
	expect(button).toHaveAttribute("aria-pressed", "false");

	// Act
	await userEvent.click(button);

	// Assert
	const sheet = await screen.findByRole("region", { name: "Solver logs" });
	expect(await within(sheet).findByText("Running HiGHS for r2")).toBeVisible();
	expect(button).toHaveAttribute("aria-pressed", "true");
	await userEvent.click(button);
	expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull();
	expect(button).toHaveAttribute("aria-pressed", "false");
});

test("the sheet names the network, the version the run solved and the run's status", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(await pill());

	// Assert
	const sheet = await screen.findByRole("region", { name: "Solver logs" });
	expect(
		within(sheet).getByRole("heading", { name: "Solver logs" }),
	).toBeVisible();
	expect(within(sheet).getByText("zonal")).toBeVisible();
	expect(await within(sheet).findByText("v5")).toBeVisible();
	expect(within(sheet).getByText("Succeeded")).toBeVisible();
	expect(within(sheet).getByPlaceholderText("Search logs")).toBeVisible();
});

test("Wrap lines is on at first and turns off, keeping its name while it is pressed or not", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const sheet = await screen.findByRole("region", { name: "Solver logs" });
	const wrap = within(sheet).getByRole("button", { name: "Wrap lines" });
	expect(wrap).toHaveAttribute("aria-pressed", "true");

	// Act
	await userEvent.click(wrap);

	// Assert
	expect(
		within(sheet).getByRole("button", { name: "Wrap lines" }),
	).toHaveAttribute("aria-pressed", "false");
});

test("Escape closes the sheet, and so does its close button", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	await screen.findByRole("region", { name: "Solver logs" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull();
	await userEvent.click(await pill());
	await userEvent.click(
		await screen.findByRole("button", { name: "Close the solver logs" }),
	);
	expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull();
});

test("Escape with focus on the page behind closes the sheet", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	await screen.findByRole("region", { name: "Solver logs" });
	act(() => (document.activeElement as HTMLElement).blur());

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull();
});

test("Escape another handler on the page has handled leaves the sheet open", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const sheet = await screen.findByRole("region", { name: "Solver logs" });
	act(() => (document.activeElement as HTMLElement).blur());
	const handled = (event: KeyboardEvent) => event.preventDefault();
	document.body.addEventListener("keydown", handled);

	// Act
	try {
		await userEvent.keyboard("{Escape}");
	} finally {
		document.body.removeEventListener("keydown", handled);
	}

	// Assert
	expect(sheet).toBeInTheDocument();
});

test("Escape in a dialog opened over the sheet closes the dialog, not the sheet", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const sheet = await screen.findByRole("region", { name: "Solver logs" });
	runs = [run("running", { id: "r2" }), run("succeeded")];
	await act(() => queryClient.invalidateQueries());
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel solve" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Cancel solve" });
	await waitFor(() =>
		expect(dialog.contains(document.activeElement)).toBe(true),
	);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	expect(sheet).toBeInTheDocument();
});

test("Solve settings closes the sheet and opens the Solve page on the run it showed", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const sheet = await screen.findByRole("region", { name: "Solver logs" });

	// Act
	await userEvent.click(
		within(sheet).getByRole("link", { name: "Solve settings" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/solve`),
	);
	expect(router.state.location.search).toEqual({ run: "r1" });
	expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull();
});

test("a live run's pill still opens the Solve page", async () => {
	// Arrange
	runs = [run("running")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await screen.findByRole("link", { name: /^Running/ })).toHaveAttribute(
		"href",
		`${NETWORK}/solve`,
	);
});

test("the resize edge steps 24 px with the arrow keys, keeps the height when reopened, and resets on double-click", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const half = Math.round(window.innerHeight / 2);
	const edge = await screen.findByRole("separator", {
		name: "Resize the solver log",
	});
	expect(edge).toHaveAttribute("aria-valuenow", String(half));

	// Act
	edge.focus();
	await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowDown}");

	// Assert
	expect(edge).toHaveAttribute("aria-valuenow", String(half + 24));
	await userEvent.keyboard("{Escape}");
	await userEvent.click(await pill());
	const reopened = await screen.findByRole("region", { name: "Solver logs" });
	expect(reopened).toHaveStyle({ height: `${half + 24}px` });
	const again = screen.getByRole("separator", {
		name: "Resize the solver log",
	});
	fireEvent.doubleClick(again);
	expect(again).toHaveAttribute("aria-valuenow", String(half));
});

test("the sheet is never taller than the window less 80 px, nor shorter than 200 px", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const edge = await screen.findByRole("separator", {
		name: "Resize the solver log",
	});
	edge.focus();

	// Act
	for (let step = 0; step < 40; step += 1)
		await userEvent.keyboard("{ArrowDown}");

	// Assert
	expect(edge).toHaveAttribute("aria-valuenow", "200");
	for (let step = 0; step < 40; step += 1)
		await userEvent.keyboard("{ArrowUp}");
	expect(edge).toHaveAttribute(
		"aria-valuenow",
		String(window.innerHeight - 80),
	);
});

test("a height chosen in an earlier visit opens at that height", async () => {
	// Arrange
	localStorage.setItem(
		"conductor:logs-sheet-height",
		JSON.stringify({ state: { height: 320 }, version: 0 }),
	);
	await act(() => useLogsSheetHeight.persist.rehydrate());
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(await pill());

	// Assert
	expect(
		await screen.findByRole("region", { name: "Solver logs" }),
	).toHaveStyle({ height: "320px" });
});

test("Escape that cancels a rename elsewhere leaves the sheet open, and Escape inside the sheet closes it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const sheet = await screen.findByRole("region", { name: "Solver logs" });
	await userEvent.click(await screen.findByRole("button", { name: "zonal" }));

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "Network name" }),
		"{Escape}",
	);

	// Assert
	expect(sheet).toBeInTheDocument();
	await userEvent.click(within(sheet).getByPlaceholderText("Search logs"));
	await userEvent.keyboard("{Escape}");
	expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull();
});

test("Escape a control inside the sheet handled leaves it open, and Escape that closes it is marked handled", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const sheet = await screen.findByRole("region", { name: "Solver logs" });
	const search = within(sheet).getByPlaceholderText("Search logs");
	const handled = (event: KeyboardEvent) => event.preventDefault();
	search.addEventListener("keydown", handled);
	await userEvent.click(search);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(sheet).toBeInTheDocument();
	search.removeEventListener("keydown", handled);
	let reachedWindowHandled: boolean | undefined;
	const watch = (event: KeyboardEvent) => {
		reachedWindowHandled = event.defaultPrevented;
	};
	window.addEventListener("keydown", watch);
	await userEvent.keyboard("{Escape}");
	window.removeEventListener("keydown", watch);
	expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull();
	expect(reachedWindowHandled).toBe(true);
});

test("closing the sheet after a solve started returns focus to the pill", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const sheet = await screen.findByRole("region", { name: "Solver logs" });
	runs = [run("running", { id: "r2" }), run("succeeded")];
	await act(() => queryClient.invalidateQueries());
	const live = await screen.findByRole("link", { name: /^Running/ });

	// Act
	await userEvent.click(
		within(sheet).getByRole("button", { name: "Close the solver logs" }),
	);

	// Assert
	expect(live).toHaveFocus();
});

test("the sheet keeps its run while ten newer runs push it off the recent list, until it is closed", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await pill());
	const sheet = await screen.findByRole("region", { name: "Solver logs" });
	await within(sheet).findByText("Running HiGHS for r1");
	runs = Array.from({ length: 10 }, (_, i) =>
		run("succeeded", { id: `n${i}` }),
	);

	// Act
	await act(() => queryClient.invalidateQueries());

	// Assert
	const newest = await pill();
	await waitFor(() => expect(newest).toHaveAttribute("aria-pressed", "false"));
	expect(within(sheet).getByText("Running HiGHS for r1")).toBeVisible();
	await userEvent.click(
		within(sheet).getByRole("button", { name: "Close the solver logs" }),
	);
	expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull();
	expect(newest).toHaveFocus();
});

test.each([
	["a finished run's pill", run("succeeded", { id: "r2" }), "button"],
	["a live run's link", run("running", { id: "r2" }), "link"],
] as const)(
	"Escape on %s closes a sheet opened on an earlier run",
	async (_, newer, role) => {
		// Arrange
		const { queryClient } = await renderWithRouter({
			initialLocation: NETWORK,
		});
		await userEvent.click(await pill());
		await screen.findByRole("region", { name: "Solver logs" });
		runs = [newer, run("succeeded")];
		await act(() => queryClient.invalidateQueries());
		const moved = await screen.findByRole(role, {
			name: newer.status === "running" ? /^Running/ : "Succeeded",
		});
		moved.focus();

		// Act
		await userEvent.keyboard("{Escape}");

		// Assert
		expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull();
	},
);

test("on a window too short for 200 px, the resize edge's minimum is no more than its value", async () => {
	// Arrange
	const tall = window.innerHeight;
	Object.defineProperty(window, "innerHeight", {
		value: 250,
		configurable: true,
	});
	try {
		await renderWithRouter({ initialLocation: NETWORK });

		// Act
		await userEvent.click(await pill());

		// Assert
		const edge = await screen.findByRole("separator", {
			name: "Resize the solver log",
		});
		expect(edge).toHaveAttribute("aria-valuenow", "170");
		expect(edge).toHaveAttribute("aria-valuemin", "170");
		expect(edge).toHaveAttribute("aria-valuemax", "170");
	} finally {
		Object.defineProperty(window, "innerHeight", {
			value: tall,
			configurable: true,
		});
	}
});
