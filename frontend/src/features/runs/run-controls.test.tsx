import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	Run,
	RunMethod,
	RunStatus,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkMethodsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getCancelRunMockHandler,
	getGetRunMockHandler,
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { handoverRefusal } from "@/features/drafts/draft-lock";
import { DRAFT_STORE, draftAccess, draftKey } from "@/features/drafts/store";
import { isActivityRead } from "@/test/activity";
import { storeInIndexedDb } from "@/test/indexed-db";
import { takeOverElsewhere } from "@/test/other-tabs";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { capabilities, server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import {
	anotherTab,
	holdElsewhere,
	holdLockRequests,
	withoutWebLocks,
} from "@/test/web-locks";

const onMac = vi.hoisted(() => ({ value: true }));

vi.mock("@/features/drafts/constants", () => ({
	get ON_MAC() {
		return onMac.value;
	},
}));

const NETWORK = "/projects/gb/networks/zonal";
const LOCK = "conductor.draft/gb/zonal";
const NOW = new Date("2026-11-11T12:00:00Z");

let runs: Run[];
let currentVersion: number;
let runReads: number;
let networkReads: number;
let cancelled: string[];

const METHODS = [
	{
		name: "optimize",
		label: "Optimise",
		preconditions: [],
		writes: "results",
		has_objective: true,
		options: [],
	},
	{
		name: "pf",
		label: "Power flow",
		preconditions: [],
		writes: "results",
		has_objective: false,
		options: [],
	},
] as RunMethod[];

function run(
	status: RunStatus,
	startedSecondsAgo = 0,
	extra: Partial<Run> = {},
): Run {
	return getGetRunResponseMock({
		id: "r1",
		status,
		method: "optimize",
		started_at: new Date(Date.now() - startedSecondsAgo * 1000).toISOString(),
		objective: null,
		failure_reason: null,
		output_version_id: null,
		warnings: [],
		...extra,
		network: { project: "gb", name: "zonal", version_id: "id5" },
	});
}

beforeEach(() => {
	overviewReads();
	vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
	runs = [];
	currentVersion = 5;
	runReads = 0;
	networkReads = 0;
	cancelled = [];
	onMac.value = true;
	server.use(
		getGetNetworkMockHandler(({ params }) => {
			networkReads += 1;
			return getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				framework: "PyPSA",
				version_id: `id${currentVersion}`,
			});
		}),
		getListFrameworkMethodsMockHandler({ items: METHODS }),
		getListNetworkMethodsMockHandler({
			version_id: "id5",
			items: METHODS.map(({ name }) => ({
				name,
				is_available: true,
				reason: null,
				detail: "",
			})),
		}),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: Number(String(params.versionId).slice(2)),
				title: "",
			}),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetCapabilitiesMockHandler(capabilities()),
		getListRunsMockHandler(({ request }) => {
			if (isActivityRead(request))
				return { items: [], total: 0, limit: 200, offset: 0 };
			runReads += 1;
			return { items: runs, total: runs.length, limit: 1, offset: 0 };
		}),
		getGetRunMockHandler(({ params }) => {
			const found = runs.find((each) => each.id === params.id);
			if (found === undefined) throw new Error(`No run ${params.id}`);
			return found;
		}),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

test("a run started 121 s ago shows Running · 2m 1s and Cancel solve, and no Solve", async () => {
	// Arrange
	runs = [run("running", 121)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("link", { name: "Running · 2m 1s" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "Cancel solve" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Solve" })).toBeNull();
});

test("a running run's elapsed time ticks each second", async () => {
	// Arrange
	runs = [run("running", 42)];
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("link", { name: "Running · 42s" });

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(1000));

	// Assert
	expect(screen.getByRole("link", { name: "Running · 43s" })).toBeVisible();
});

test("a run running for over an hour shows hours and minutes", async () => {
	// Arrange
	runs = [run("running", 3900)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("link", { name: "Running · 1h 5m" }),
	).toBeVisible();
});

test("a run that goes queued, running, succeeded is read three times, then refreshes the network", async () => {
	// Arrange
	runs = [run("queued")];
	await renderWithRouter({ initialLocation: NETWORK });
	expect(await screen.findByRole("link", { name: "Queued" })).toHaveAttribute(
		"href",
		`${NETWORK}/solve`,
	);
	expect(screen.getByRole("button", { name: "Cancel solve" })).toBeVisible();
	runs = [run("running", 5)];
	await act(async () => vi.advanceTimersByTimeAsync(5000));
	await screen.findByRole("link", { name: /^Running · / });
	const before = networkReads;

	// Act
	runs = [run("succeeded")];
	currentVersion = 6;
	await act(async () => vi.advanceTimersByTimeAsync(5000));

	// Assert
	expect(
		await screen.findByRole("button", { name: "Succeeded" }),
	).toBeVisible();
	expect(await screen.findByText("V6")).toBeVisible();
	expect(networkReads).toBeGreaterThan(before);
	expect(screen.getByRole("button", { name: "Solve" })).toBeVisible();
	await act(async () => vi.advanceTimersByTimeAsync(15000));
	expect(runReads).toBe(3);
});

test("a run replaced by another in flight between two polls refreshes the network", async () => {
	// Arrange
	runs = [run("running", 5)];
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("link", { name: /^Running · / });
	const before = networkReads;

	// Act
	runs = [{ ...run("queued"), id: "r2" }];
	currentVersion = 6;
	await act(async () => vi.advanceTimersByTimeAsync(5000));

	// Assert
	expect(await screen.findByText("V6")).toBeVisible();
	expect(networkReads).toBeGreaterThan(before);
});

test("a poll answered 4xx keeps the run shown and stops polling", async () => {
	// Arrange
	runs = [run("running", 5)];
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("link", { name: /^Running · / });
	server.use(
		http.get("*/runs", ({ request }) => {
			if (!isActivityRead(request)) runReads += 1;
			return HttpResponse.json(
				{ title: "Not Found", status: 404, detail: "Gone." },
				{ status: 404 },
			);
		}),
	);
	const before = runReads;

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5000));
	await act(async () => vi.advanceTimersByTimeAsync(20000));

	// Assert
	expect(runReads).toBe(before + 1);
	expect(screen.getByRole("link", { name: /^Running · / })).toBeVisible();
});

test.each([
	["failed", "Failed"],
	["cancelled", "Cancelled"],
] as const)("a %s run shows %s beside Solve", async (status, words) => {
	// Arrange
	runs = [run(status)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await screen.findByRole("button", { name: words })).toBeVisible();
	expect(screen.getByRole("button", { name: "Solve" })).toBeVisible();
});

test("a network with no run shows Solve and a pill that reads Not run", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await screen.findByRole("button", { name: "Solve" })).toBeVisible();
	expect(await screen.findByRole("link", { name: "Not run" })).toHaveAttribute(
		"href",
		`${NETWORK}/solve`,
	);
});

test("a reader's Solve is disabled, beside Take over", async () => {
	// Arrange
	holdElsewhere(LOCK);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await screen.findByText("Editing in another tab");
	expect(screen.getByRole("button", { name: "Take over" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Solve" })).toBeDisabled();
});

test("while the lock has not answered, Solve is disabled and the network menu offers no rename or delete", async () => {
	// Arrange
	const release = holdLockRequests();
	onTestFinished(release);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await screen.findByRole("button", { name: "Solve" })).toBeDisabled();
	await userEvent.click(screen.getByRole("button", { name: "Network menu" }));
	expect(
		await screen.findByRole("menuitem", { name: "Make a copy…" }),
	).toBeVisible();
	expect(screen.queryByRole("menuitem", { name: "Rename…" })).toBeNull();
	expect(screen.queryByRole("menuitem", { name: "Delete…" })).toBeNull();
});

test("a reader's Cancel solve is disabled", async () => {
	// Arrange
	runs = [run("running", 121)];
	holdElsewhere(LOCK);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await screen.findByText("Editing in another tab");
	expect(
		await screen.findByRole("button", { name: "Cancel solve" }),
	).toBeDisabled();
});

test("an earlier version shows no pill and no Solve, and keeps the ⋯ menu", async () => {
	// Arrange
	runs = [run("succeeded")];

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Restore this version…" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "Network menu" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Succeeded" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Solve" })).toBeNull();
});

async function openCancel() {
	runs = [run("running", 121)];
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel solve" }),
	);
	return within(await screen.findByRole("dialog", { name: "Cancel solve" }));
}

test("Cancel solve asks first, naming the network, its version and the run's state, with Keep solving focused", async () => {
	// Act
	const dialog = await openCancel();

	// Assert
	expect(await dialog.findByText("zonal")).toHaveTextContent("zonal · v5");
	expect(dialog.getByText("Running")).toHaveTextContent("Running · 2m 1s");
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Keep solving" })).toHaveFocus(),
	);
});

test("Keep solving closes the dialog and cancels nothing", async () => {
	// Arrange
	server.use(
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return run("cancelled");
		}),
	);
	const dialog = await openCancel();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Keep solving" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(cancelled).toEqual([]);
});

test("Cancel solve confirmed while another tab takes the network over cancels nothing, and its dialog closes once it has", async () => {
	// Arrange
	server.use(
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return run("cancelled");
		}),
	);
	const dialog = await openCancel();
	const finish = takeOverElsewhere("gb", "zonal");
	await waitFor(() =>
		expect(handoverRefusal("gb", "zonal")).toBe(
			"Another tab is taking over editing.",
		),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	expect(
		await screen.findByText("Another tab is taking over editing."),
	).toBeVisible();
	finish();
	await screen.findByText("Editing in another tab");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	expect(cancelled).toEqual([]);
});

test("a Cancel solve dialog closes when another tab takes the network over", async () => {
	// Arrange
	await openCancel();

	// Act
	await act(async () => {
		void anotherTab()
			.locks.request(
				"conductor.draft/gb/zonal",
				{ steal: true },
				() => new Promise<void>(() => {}),
			)
			.catch(() => undefined);
	});

	// Assert
	await screen.findByText("Editing in another tab");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
});

test("the Solve dialog closes when another tab takes the network over", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await screen.findByRole("button", { name: "Solve" }));
	await screen.findByRole("dialog", { name: "Solve zonal?" });

	// Act
	await act(async () => {
		void anotherTab()
			.locks.request(
				"conductor.draft/gb/zonal",
				{ steal: true },
				() => new Promise<void>(() => {}),
			)
			.catch(() => undefined);
	});

	// Assert
	await screen.findByText("Editing in another tab");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
});

test("a Cancel solve dialog left open when the tab leaves the network closes, and cancels nothing", async () => {
	// Arrange
	server.use(
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return run("cancelled");
		}),
	);
	runs = [run("running", 121)];
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel solve" }),
	);
	await screen.findByRole("dialog", { name: "Cancel solve" });

	// Act
	await act(async () => router.navigate({ to: "/" }));
	await waitFor(() => expect(draftAccess("gb", "zonal")).toBeUndefined());

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	expect(cancelled).toEqual([]);
});

test("without Web Locks, a Cancel solve dialog left open when the tab goes back to the project closes, and cancels nothing", async () => {
	// Arrange
	onTestFinished(withoutWebLocks());
	server.use(
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return run("cancelled");
		}),
	);
	runs = [run("running", 121)];
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel solve" }),
	);
	await screen.findByRole("dialog", { name: "Cancel solve" });

	// Act
	await act(async () => router.navigate({ href: "/projects/gb" }));
	const open = screen.queryByRole("dialog", { name: "Cancel solve" });
	if (open !== null)
		await userEvent.click(
			within(open).getByRole("button", { name: "Cancel solve" }),
		);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	expect(cancelled).toEqual([]);
});

test("a cancel answered after the tab moved to another network leaves that network's Cancel solve dialog open", async () => {
	// Arrange
	let answer: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		http.post("*/runs/:id/cancel", async ({ params }) => {
			cancelled.push(String(params.id));
			await held;
			return HttpResponse.json(run("cancelled"), { status: 202 });
		}),
	);
	runs = [run("running", 121)];
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel solve" }),
	);
	const first = within(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	);
	await userEvent.click(first.getByRole("button", { name: "Cancel solve" }));
	await waitFor(() => expect(cancelled).toEqual(["r1"]));
	await act(async () =>
		router.navigate({ href: "/projects/gb/networks/other" }),
	);
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel solve" }),
	);
	await screen.findByRole("dialog", { name: "Cancel solve" });

	// Act
	await act(async () => answer());
	await act(async () => vi.advanceTimersByTimeAsync(1000));

	// Assert
	expect(screen.getByRole("dialog", { name: "Cancel solve" })).toBeVisible();
});

function refuse(type: string, status: number, detail?: string) {
	return http.post("*/runs/:id/cancel", ({ params }) => {
		cancelled.push(String(params.id));
		return HttpResponse.json(
			{ type, title: "Refused", status, detail },
			{ status },
		);
	});
}

test.each([
	[
		"accepted",
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			runs = [run("cancelled")];
			return runs[0] as Run;
		}),
		"Solve cancelled.",
	],
	[
		"refused as finished",
		refuse("/problems/run-finished", 409),
		"The solve had finished, so it was not cancelled.",
	],
	[
		"refused while writing results",
		refuse("/problems/run-writing-results", 409),
		"The solve is writing its results, so it was not cancelled.",
	],
	[
		"that never reached the server",
		http.post("*/runs/:id/cancel", ({ params }) => {
			cancelled.push(String(params.id));
			return HttpResponse.error();
		}),
		"Could not cancel the solve. Try again.",
	],
	[
		"refused otherwise",
		refuse("/problems/unavailable", 503, "The executor is offline."),
		"The executor is offline.",
	],
])(
	"a cancel %s toasts its outcome and reads the run again",
	async (_, handler, words) => {
		// Arrange
		server.use(handler);
		const dialog = await openCancel();
		const before = runReads;

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

		// Assert
		expect(await screen.findByText(words)).toBeVisible();
		await waitFor(() => expect(runReads).toBeGreaterThan(before));
		expect(cancelled).toEqual(["r1"]);
	},
);

test("Cancel solve closes, cancelling nothing, when another run replaces the one it named", async () => {
	// Arrange
	server.use(
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return run("cancelled");
		}),
		// Read by its id once the recent runs no longer list it.
		getGetRunMockHandler(run("succeeded")),
	);
	await openCancel();

	// Act
	runs = [{ ...run("queued"), id: "r2" }];
	await act(async () => vi.advanceTimersByTimeAsync(5000));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(cancelled).toEqual([]);
});

test("an accepted cancel moves focus to Solve, which replaces Cancel solve", async () => {
	// Arrange
	server.use(
		getCancelRunMockHandler(() => {
			runs = [run("cancelled")];
			return runs[0] as Run;
		}),
	);
	const dialog = await openCancel();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Solve" })).toHaveFocus(),
	);
});

test("an in-flight run read on load does not take focus", async () => {
	// Arrange
	runs = [run("running", 5)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Cancel solve" }),
	).not.toHaveFocus();
});

test("a cancel being sent cannot be confirmed again, and its dialog stays open until it is answered", async () => {
	// Arrange
	server.use(
		http.post("*/runs/:id/cancel", async ({ params }) => {
			cancelled.push(String(params.id));
			await delay(100);
			runs = [run("cancelled")];
			return HttpResponse.json(runs[0], { status: 202 });
		}),
	);
	const dialog = await openCancel();
	const confirm = dialog.getByRole("button", { name: "Cancel solve" });

	// Act
	await userEvent.click(confirm);

	// Assert
	expect(confirm).toBeDisabled();
	expect(screen.getByRole("dialog", { name: "Cancel solve" })).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	expect(cancelled).toEqual(["r1"]);
});

test("the ⋯ menu lists the network's actions, with Move to project… disabled", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler({
			...capabilities(),
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [
					{
						format: "pypsa-netcdf",
						framework: "PyPSA",
						title: "PyPSA NetCDF",
						file_extension: ".nc",
						can_import: true,
						can_export: true,
					},
				],
			},
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	const menu = within(await screen.findByRole("menu"));
	await menu.findByRole("menuitem", { name: /^Export as/ });
	const items = menu.getAllByRole("menuitem");

	// Assert
	expect(items.map((item) => item.textContent)).toEqual([
		"Rename…",
		"Make a copy…",
		"Move to project…Coming soon",
		"Export as PyPSA NetCDF.nc",
		"Delete…",
	]);
	expect(items.map((item) => item.getAttribute("aria-disabled"))).toEqual([
		null,
		null,
		"true",
		null,
		null,
	]);
});

test("with a draft, Save and solve keeps the slot while a run is in flight, and Cancel solve moves to the ⋯ menu", async () => {
	// Arrange
	runs = [run("running", 121)];
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "id5",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
	await renderWithRouter({ initialLocation: NETWORK });
	expect(
		await screen.findByRole("button", { name: "Save and solve" }),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Cancel solve" })).toBeNull();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Network menu" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Cancel solve" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	).toBeVisible();
});

test("a stale draft keeps Cancel solve in the ⋯ menu while a run is in flight", async () => {
	// Arrange
	runs = [run("running", 121)];
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "id4",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("region", { name: "Draft behind" });
	expect(screen.queryByRole("button", { name: "Cancel solve" })).toBeNull();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Network menu" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Cancel solve" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	).toBeVisible();
});

test("the ⋯ menu's Cancel solve closes, never naming another network, when the route moves to another", async () => {
	// Arrange
	runs = [run("running", 121)];
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "id5",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Cancel solve" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	);

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "gb", name: "other" },
		}),
	);

	// Assert
	expect(dialog.queryByText(/other/)).toBeNull();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	expect(cancelled).toEqual([]);
});

test("the ⋯ menu's Cancel solve closes, cancelling nothing, when another run takes the slot", async () => {
	// Arrange
	server.use(
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return run("cancelled");
		}),
	);
	runs = [run("running", 121)];
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "id5",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save and solve" });
	await userEvent.click(screen.getByRole("button", { name: "Network menu" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Cancel solve" }),
	);
	await screen.findByRole("dialog", { name: "Cancel solve" });

	// Act
	runs = [{ ...run("queued"), id: "r2" }];
	await act(async () => vi.advanceTimersByTimeAsync(5000));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	expect(cancelled).toEqual([]);
});

test("a draft of series alone takes the slot from Cancel solve, which moves to the ⋯ menu", async () => {
	// Arrange
	runs = [run("running", 121)];
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "id5",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
	});
	await renderWithRouter({ initialLocation: NETWORK });
	expect(
		await screen.findByRole("button", { name: "Save and solve" }),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Cancel solve" })).toBeNull();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Network menu" }));

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Cancel solve" }),
	).toBeVisible();
});

function storeEdit() {
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "id5",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
}

test("with a draft, Save version shows and then Save and solve, with no menu of ways to save", async () => {
	// Arrange
	storeEdit();

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const save = await screen.findByRole("button", { name: "Save version" });
	const saveAndSolve = screen.getByRole("button", { name: "Save and solve" });
	expect(
		save.compareDocumentPosition(saveAndSolve) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(save).not.toHaveAttribute("aria-haspopup");
	expect(saveAndSolve).not.toHaveAttribute("aria-haspopup");
	expect(screen.getAllByRole("button", { name: /^Save/ })).toEqual([
		save,
		saveAndSolve,
	]);
});

test.each([
	["⌘S on a Mac", true, "⌘S"],
	["Ctrl+S elsewhere", false, "Ctrl+S"],
])("hovering Save version shows its shortcut, %s", async (_, mac, keys) => {
	// Arrange
	vi.useRealTimers();
	onMac.value = mac;
	storeEdit();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.hover(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	expect((await screen.findByText(keys)).parentElement).toHaveTextContent(
		`Save version${keys}`,
	);
});

test("focusing Save version shows its shortcut", async () => {
	// Arrange
	vi.useRealTimers();
	storeEdit();
	await renderWithRouter({ initialLocation: NETWORK });
	const save = await screen.findByRole("button", { name: "Save version" });

	// Act
	act(() => save.focus());

	// Assert
	expect((await screen.findByText("⌘S")).parentElement).toHaveTextContent(
		"Save version⌘S",
	);
});

test.each([
	["Save version", "Save a new version"],
	["Save and solve", "Save and solve"],
])("%s opens the %s dialog", async (button, dialog) => {
	// Arrange
	server.use(
		getListFrameworkMethodsMockHandler({ items: [] }),
		getListNetworkMethodsMockHandler({ version_id: "id5", items: [] }),
	);
	storeEdit();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(await screen.findByRole("button", { name: button }));

	// Assert
	expect(await screen.findByRole("dialog", { name: dialog })).toBeVisible();
});

test("Cancel solve opens on the header's last answer while the solve's status cannot be read again", async () => {
	// Arrange
	runs = [run("running", 121)];
	let failing = false;
	server.use(
		http.get("*/runs", ({ request }) => {
			const limit = new URL(request.url).searchParams.get("limit");
			if (failing)
				return HttpResponse.json(
					{ type: "/problems/unavailable", title: "Down", status: 503 },
					{ status: 503 },
				);
			return HttpResponse.json({
				items: runs,
				total: runs.length,
				limit: Number(limit),
				offset: 0,
			});
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	const cancel = await screen.findByRole("button", { name: "Cancel solve" });
	failing = true;

	// Act
	await userEvent.click(cancel);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	);
	expect(dialog.getByText(/^Running/)).toHaveTextContent("Running · 2m 1s");
	expect(
		screen.queryByText(
			"Could not read the solve's status, so nothing was cancelled. Try again.",
		),
	).toBeNull();
});

test.each([
	[
		"a succeeded run with an objective",
		run("succeeded", 0, { objective: 3_930_000 }),
		"Succeeded · 3.93 × 10⁶",
	],
	[
		"a power flow that partly converged",
		run("succeeded", 0, {
			method: "pf",
			warnings: [{ type: "pf-not-converged", detail: "Not everywhere." }],
		}),
		"Succeeded · partly converged",
	],
	[
		"an infeasible run",
		run("failed", 0, { failure_reason: "infeasible" }),
		"Failed · infeasible",
	],
	[
		"a run that ran out of memory",
		run("failed", 0, { failure_reason: "out_of_memory" }),
		"Failed · out of memory",
	],
])("the pill names the outcome of %s", async (_, landed, words) => {
	// Arrange
	runs = [landed];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await screen.findByRole("button", { name: words })).toHaveAttribute(
		"aria-pressed",
		"false",
	);
});

test("the header shows a live run under a newer one that has finished, with Cancel solve in the slot", async () => {
	// Arrange
	runs = [
		{ ...run("failed", 0, { failure_reason: "infeasible" }), id: "newer" },
		run("running", 42),
	];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("link", { name: "Running · 42s" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "Cancel solve" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Solve" })).toBeNull();
});

async function land(location: string, landed: Run) {
	runs = [run("running", 5)];
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("link", { name: /^Running · / });
	runs = [landed];
	currentVersion = 6;
	await act(async () => vi.advanceTimersByTimeAsync(5000));
	return rendered;
}

test.each([
	[
		"Solve finished · objective 3.93 × 10⁶",
		run("succeeded", 0, { objective: 3_930_000 }),
	],
	["Solve finished", run("succeeded", 0, { method: "pf" })],
	[
		"Solve finished · partly converged",
		run("succeeded", 0, {
			method: "pf",
			warnings: [{ type: "pf-not-converged", detail: "Not everywhere." }],
		}),
	],
	[
		"Solve failed · infeasible",
		run("failed", 0, { failure_reason: "infeasible" }),
	],
	["Solve failed", run("failed", 0)],
	["Solve cancelled.", run("cancelled", 0)],
])(
	"a run that lands on another tab toasts %s, with Open to that run on the Solve page",
	async (words, landed) => {
		// Act
		const { router } = await land(NETWORK, landed);

		// Assert
		expect(await screen.findByText(words)).toBeVisible();
		await userEvent.click(screen.getByRole("button", { name: "Open" }));
		await waitFor(() =>
			expect(
				screen.getByRole("heading", { name: "Solve", level: 1 }),
			).toBeVisible(),
		);
		expect(router.state.location.href).toBe(`${NETWORK}/solve?run=r1`);
		await waitFor(() => expect(screen.queryByText(words)).toBeNull());
	},
);

test("a run that lands while the Solve page is open does not toast", async () => {
	// Act
	await land(
		`${NETWORK}/solve`,
		run("failed", 0, { failure_reason: "infeasible" }),
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Failed · infeasible" }),
	).toBeVisible();
	await act(async () => vi.advanceTimersByTimeAsync(1000));
	expect(screen.queryByText("Solve failed · infeasible")).toBeNull();
});

test("a run that had finished when the page opened does not toast", async () => {
	// Arrange
	runs = [run("failed", 0, { failure_reason: "infeasible" })];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Failed · infeasible" }),
	).toBeVisible();
	await act(async () => vi.advanceTimersByTimeAsync(1000));
	expect(screen.queryByText("Solve failed · infeasible")).toBeNull();
});

test("a solve cancelled from the header says so once", async () => {
	// Arrange
	server.use(
		getCancelRunMockHandler(() => {
			const cancelledRun = run("cancelled");
			runs = [cancelledRun];
			return cancelledRun;
		}),
	);
	const dialog = await openCancel();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));
	await screen.findByRole("button", { name: "Cancelled" });
	await act(async () => vi.advanceTimersByTimeAsync(1000));

	// Assert
	expect(screen.getAllByText("Solve cancelled.")).toHaveLength(1);
});

test("a solve cancelled from the header, its toast gone before the runs read it ended, is not announced again", async () => {
	// Arrange
	server.use(getCancelRunMockHandler(() => run("cancelled")));
	const dialog = await openCancel();
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));
	await screen.findByText("Solve cancelled.");
	await act(async () => vi.advanceTimersByTimeAsync(10_000));
	await waitFor(() =>
		expect(screen.queryByText("Solve cancelled.")).toBeNull(),
	);

	// Act
	runs = [run("cancelled")];
	await act(async () => vi.advanceTimersByTimeAsync(5000));

	// Assert
	expect(
		await screen.findByRole("button", { name: "Cancelled" }),
	).toBeVisible();
	await act(async () => vi.advanceTimersByTimeAsync(1000));
	expect(screen.queryByText("Solve cancelled.")).toBeNull();
});

test("a run that lands while an earlier version is open toasts, with Open to that run on the Solve page", async () => {
	// Arrange
	runs = [run("running", 5)];
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/id4`,
	});
	await screen.findByRole("button", { name: "Restore this version…" });
	await waitFor(() => expect(runReads).toBeGreaterThan(0));

	// Act
	runs = [run("failed", 0, { failure_reason: "infeasible" })];
	await act(async () => vi.advanceTimersByTimeAsync(5000));

	// Assert
	expect(await screen.findByText("Solve failed · infeasible")).toBeVisible();
	await userEvent.click(screen.getByRole("button", { name: "Open" }));
	await waitFor(() =>
		expect(
			screen.getByRole("heading", { name: "Solve", level: 1 }),
		).toBeVisible(),
	);
	expect(router.state.location.href).toBe(`${NETWORK}/solve?run=r1`);
});

test("a solve cancelled from another tab says so with Open to that run on the Solve page", async () => {
	// Arrange
	server.use(getCancelRunMockHandler(() => run("cancelled")));
	runs = [run("running", 121)];
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel solve" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	expect(await screen.findByText("Solve cancelled.")).toBeVisible();
	await userEvent.click(screen.getByRole("button", { name: "Open" }));
	await waitFor(() =>
		expect(
			screen.getByRole("heading", { name: "Solve", level: 1 }),
		).toBeVisible(),
	);
	expect(router.state.location.href).toBe(`${NETWORK}/solve?run=r1`);
});

test("Cancel solve follows the run read by its id once the recent runs can no longer be read", async () => {
	// Arrange
	let down = false;
	let answerById = () => {};
	const byIdAnswered = new Promise<void>((resolve) => {
		answerById = resolve;
	});
	onTestFinished(() => answerById());
	server.use(
		http.get("*/runs", () =>
			down
				? HttpResponse.json(
						{ type: "/problems/unavailable", title: "Down", status: 503 },
						{ status: 503 },
					)
				: HttpResponse.json({
						items: runs,
						total: runs.length,
						limit: 1,
						offset: 0,
					}),
		),
		getGetRunMockHandler(async () => {
			await byIdAnswered;
			return run("succeeded");
		}),
	);
	runs = [run("running", 121)];
	await renderWithRouter({ initialLocation: NETWORK });
	const open = await screen.findByRole("button", { name: "Cancel solve" });
	down = true;
	await userEvent.click(open);
	await screen.findByRole("dialog", { name: "Cancel solve" });

	// Act
	answerById();

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	expect(
		screen.queryByText(
			"Could not read the solve's status, so nothing was cancelled. Try again.",
		),
	).toBeNull();
	expect(cancelled).toEqual([]);
});

test("an accepted cancel sends run_cancelled once", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getCancelRunMockHandler(() => {
			const cancelledRun = run("cancelled");
			runs = [cancelledRun];
			return cancelledRun;
		}),
	);
	const dialog = await openCancel();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	await screen.findByRole("button", { name: "Cancelled" });
	await act(async () => vi.advanceTimersByTimeAsync(1000));
	expect(
		track.mock.calls.filter(([event]) => event === "run_cancelled"),
	).toEqual([["run_cancelled"]]);
});

test("a cancel the server refuses sends no run_cancelled", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(refuse("/problems/run-finished", 409));
	const dialog = await openCancel();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	await screen.findByText("The solve had finished, so it was not cancelled.");
	await act(async () => vi.advanceTimersByTimeAsync(1000));
	expect(track).not.toHaveBeenCalled();
});
