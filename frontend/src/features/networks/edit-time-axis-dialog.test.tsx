import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsQueryKey } from "@tz-ps-conductor/sdk/generated/components/components";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	Network,
	NetworkSeriesIndexSeries,
	NetworkTimesteps,
	NetworkVersion,
	TimestepsSlice,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkSeriesIndexQueryKey,
	getGetNetworkSeriesItemQueryKey,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
	getSliceNetworkTimestepsMockHandler,
	getWriteNetworkTimestepsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { handoverRefusal } from "@/features/drafts/draft-lock";
import { heardElsewhere, takeOverElsewhere } from "@/test/other-tabs";
import { overviewReads } from "@/test/overview-reads";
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
import { startUserpilot } from "@/test/usage-events";
import { anotherTab, holdElsewhere } from "@/test/web-locks";

const NETWORK = "/projects/gb/networks/zonal";

const TYPES: [string, string][] = [
	["buses", "Bus"],
	["generators", "Generator"],
	["loads", "Load"],
];

let current: Network;
let series: NetworkSeriesIndexSeries;
let networkReads: number;
let weightingsReads: number;
let indexReads: number;
let written: { body: NetworkTimesteps; ifMatch: string | null }[];
let sliced: { body: TimestepsSlice; ifMatch: string | null }[];

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

function version(id: string, number: number): NetworkVersion {
	return {
		version_id: id,
		version_number: number,
		title: `Edit ${number}`,
		created_at: "2026-11-01T00:00:00Z",
		copied_from: null,
	};
}

function problem(
	status: number,
	type: string,
	detail: string,
	errors?: { location: string; message: string }[],
) {
	return HttpResponse.json(
		{ type, title: "Refused", status, detail, ...(errors && { errors }) },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

function hourly(count: number) {
	return Array.from({ length: count }, (_, hour) => {
		const day = String(1 + Math.floor(hour / 24)).padStart(2, "0");
		return `2019-01-${day}T${String(hour % 24).padStart(2, "0")}:00:00`;
	});
}

function held(count: number): NetworkSeriesIndexSeries {
	return {
		generators: {
			p_max_pu: Object.fromEntries(
				Array.from({ length: count }, (_, i) => [`Wind ${i + 1}`, 24]),
			),
		},
	};
}

beforeEach(() => {
	overviewReads();
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v2",
		status: "not_run",
		description: "",
		updated_at: new Date().toISOString(),
		timesteps: hourly(24),
		component_counts: { buses: 1 },
	});
	series = {};
	networkReads = 0;
	weightingsReads = 0;
	indexReads = 0;
	written = [];
	sliced = [];
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			networkReads += 1;
			return new URL(request.url).searchParams.get("version") === "v1"
				? { ...current, version_id: "v1" }
				: current;
		}),
		getGetNetworkVersionMockHandler(({ params }) =>
			version(String(params.versionId), params.versionId === "v1" ? 1 : 2),
		),
		getListNetworkVersionsMockHandler(() => ({
			items: [version("v1", 1), version("v2", 2)],
		})),
		getListFrameworkComponentTypesMockHandler(() => ({
			items: TYPES.map(([token, type]) => ({
				url_token: token,
				component_type: type,
				field_count: 1,
				display: {
					glyph: "generic",
					rank: 0,
					visibility: "always",
					section: { slug: "other", rank: 0 },
					parent: null,
				},
			})),
		})),
		getGetNetworkSnapshotWeightingsMockHandler(() => {
			weightingsReads += 1;
			return {
				version_id: current.version_id ?? "v2",
				weightings: { objective: (current.timesteps ?? []).map(() => 1) },
			};
		}),
		getGetNetworkSeriesIndexMockHandler(() => {
			indexReads += 1;
			return { version_id: current.version_id ?? "v2", series };
		}),
		getWriteNetworkTimestepsMockHandler(async ({ request }) => {
			const body = (await request.json()) as NetworkTimesteps;
			written.push({ body, ifMatch: request.headers.get("If-Match") });
			current = { ...current, version_id: "v3", timesteps: body.timesteps };
			return version("v3", 3);
		}),
		getSliceNetworkTimestepsMockHandler(async ({ request }) => {
			const body = (await request.json()) as TimestepsSlice;
			sliced.push({ body, ifMatch: request.headers.get("If-Match") });
			current = { ...current, version_id: "v3", timesteps: body.keep };
			return { ...version("v3", 3), warnings: [] };
		}),
		getListRunsMockHandler(() => page([])),
		getListComponentsMockHandler({
			version_id: "v2",
			items: [],
			total: 0,
			limit: null,
			offset: 0,
		}),
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: String(params.type),
			url_token: String(params.type),
			fields: [],
			display: {
				glyph: "generic",
				rank: 0,
				visibility: "always",
				section: { slug: "other", rank: 0 },
				parent: null,
			},
			port_families: [],
			referenced_by: [],
		})),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: {
				is_available: false,
				reason: "configured",
				detail: "",
				allows_deletes: false,
			},
		}),
	);
});

async function facts() {
	const panel = await screen.findByRole("complementary", {
		name: "Network at a glance",
	});
	return within(await within(panel).findByRole("list", { name: "Facts" }));
}

async function typeLabel(
	user: ReturnType<typeof userEvent.setup>,
	input: HTMLElement,
	text: string,
) {
	await user.clear(input);
	await user.type(input, text);
	await user.keyboard("{Escape}");
}

// The title draws before the series read lands; Cancel only once a form is drawn.
async function openDialog(
	name: RegExp = /^Snapshots 24 snapshots/,
	{ ready = true }: { ready?: boolean } = {},
) {
	const user = userEvent.setup();
	const { queryClient, router } = await renderWithRouter({
		initialLocation: NETWORK,
	});
	await user.click(await (await facts()).findByRole("button", { name }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Edit time axis" }),
	);
	if (ready) await dialog.findByRole("button", { name: "Cancel" });
	return { user, dialog, queryClient, router };
}

test("a reader's Snapshots row opens no editor", async () => {
	// Arrange
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Editing in another tab");

	// Assert
	const listed = await facts();
	expect(await listed.findByText("24 snapshots")).toBeVisible();
	expect(listed.queryByRole("button", { name: /^Snapshots/ })).toBeNull();
});

test("Edit time axis closes when another tab takes the network over", async () => {
	// Arrange
	const { dialog } = await openDialog();
	expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();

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
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Edit time axis" })).toBeNull(),
	);
	expect(await screen.findByText("Editing in another tab")).toBeVisible();
});

test("Snapshots opens Edit time axis on the current axis, with Save off until it changes", async () => {
	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(dialog.getByRole("button", { name: "Define" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(dialog.getByLabelText("Starts")).toHaveValue("2019-01-01T00:00");
	expect(
		await dialog.findByText(/2019-01-01 00:00 to 2019-01-01 23:00/),
	).toBeInTheDocument();
	expect(dialog.queryByText(/^Saves a new version/)).toBeNull();
	expect(
		await dialog.findByRole("button", { name: "Save time axis" }),
	).toBeDisabled();
});

test("Save writes the new axis with If-Match for the version the dialog opened at, and the side panel reads it", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	await waitFor(() => expect(weightingsReads).toBe(1));
	const length = dialog.getByRole("textbox", { name: "Length" });

	// Act
	await user.clear(length);
	await user.type(length, "2");
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit time axis" }),
		).not.toBeInTheDocument(),
	);
	expect(written).toHaveLength(1);
	expect(written[0]?.ifMatch).toBe('"v2"');
	expect(written[0]?.body.timesteps).toHaveLength(48);
	expect(written[0]?.body.timesteps[47]).toBe("2019-01-02 23:00");
	expect(
		await (await facts()).findByRole("button", {
			name: /^Snapshots 48 snapshots/,
		}),
	).toBeInTheDocument();
	await waitFor(() => expect(weightingsReads).toBe(2));
});

test("Not set opens the dialog on a defined axis, and None is not a change", async () => {
	// Arrange
	current = { ...current, timesteps: [] };
	const { user, dialog } = await openDialog(/^Snapshots Not set/);

	// Act
	await user.click(dialog.getByRole("button", { name: "None" }));

	// Assert
	expect(dialog.getByRole("button", { name: "Save time axis" })).toBeDisabled();
	await user.click(dialog.getByRole("button", { name: "Define" }));
	expect(dialog.getByRole("button", { name: "Save time axis" })).toBeEnabled();
});

test("None saves an empty axis", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	const heard = heardElsewhere();

	// Act
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	await waitFor(() => expect(written).toHaveLength(1));
	expect(written[0]?.body.timesteps).toEqual([]);
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "saved", key: "gb/zonal" }),
	);
});

test("Save confirmed while another tab takes the network over is not sent, and says why", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));
	takeOverElsewhere("gb", "zonal");
	await waitFor(() =>
		expect(handoverRefusal("gb", "zonal")).toBe(
			"Another tab is taking over editing.",
		),
	);

	// Act
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	expect(
		await dialog.findByText("Another tab is taking over editing."),
	).toBeVisible();
	expect(written).toEqual([]);
});

test("an axis no step generates opens on Upload CSV", async () => {
	// Arrange
	current = {
		...current,
		timesteps: ["2019-01-01 00:00", "2019-01-01 01:00", "2019-01-01 05:00"],
	};

	// Act
	const { dialog } = await openDialog(/^Snapshots 3 snapshots/);

	// Assert
	expect(dialog.getByRole("button", { name: "Upload CSV" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(dialog.getByRole("button", { name: "Save time axis" })).toBeDisabled();
});

test("an earlier version's Snapshots row opens nothing", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	// Assert
	const list = await facts();
	expect(await list.findByText("24 snapshots")).toBeInTheDocument();
	expect(list.queryByRole("button", { name: /^Snapshots/ })).toBeNull();
});

test("with series held, the dialog says why it cannot replace, lists the series in the way and slices to a range", async () => {
	// Arrange
	series = held(5);
	const { user, dialog } = await openDialog();
	const heard = heardElsewhere();

	// Assert
	expect(
		await dialog.findByText(
			"Input series are present, so time axis can only be sliced.",
		),
	).toBeInTheDocument();
	const listed = dialog.getByRole("list", { name: "Series in the way" });
	expect(
		within(listed)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual([
		"Generator Wind 1 · p_max_pu",
		"Generator Wind 2 · p_max_pu",
		"Generator Wind 3 · p_max_pu",
	]);
	expect(within(listed).queryByText("+2 more")).toBeNull();
	expect(dialog.getByText("+2 more")).toBeVisible();
	expect(dialog.queryByText(/^Each series holds one value/)).toBeNull();
	expect(dialog.queryByRole("button", { name: "Save time axis" })).toBeNull();
	expect(dialog.getByLabelText("From")).toHaveValue("2019-01-01 00:00");
	expect(dialog.getByLabelText("Until")).toHaveValue("2019-01-01 23:00");
	expect(dialog.getByText("24 of 24 snapshots")).toBeInTheDocument();
	expect(dialog.queryByText(/^Ends /)).toBeNull();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();

	// Act
	const to = dialog.getByLabelText("Until");
	await typeLabel(user, to, "2019-01-01 11:00");

	// Assert
	expect(dialog.getByText("12 of 24 snapshots")).toBeInTheDocument();

	// Act
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit time axis" }),
		).not.toBeInTheDocument(),
	);
	expect(sliced).toHaveLength(1);
	expect(sliced[0]?.ifMatch).toBe('"v2"');
	expect(sliced[0]?.body.keep).toEqual(hourly(12));
	expect(heard).toContainEqual({ kind: "saved", key: "gb/zonal" });
	expect(
		await (await facts()).findByRole("button", {
			name: /^Snapshots 12 snapshots/,
		}),
	).toBeInTheDocument();
});

test.each([
	["Save", false],
	["Slice", true],
])(
	"%s closes the dialog without waiting for the reads it refreshes",
	async (_, slicing) => {
		// Arrange
		if (slicing) series = held(1);
		let saved = false;
		server.use(
			getListNetworkVersionsMockHandler(async () => {
				if (saved) await delay("infinite");
				return { items: [version("v1", 1), version("v2", 2)] };
			}),
			getWriteNetworkTimestepsMockHandler(() => {
				saved = true;
				return version("v3", 3);
			}),
			getSliceNetworkTimestepsMockHandler(() => {
				saved = true;
				return { ...version("v3", 3), warnings: [] };
			}),
		);
		const { user, dialog } = await openDialog();

		// Act
		if (slicing) {
			const to = await dialog.findByLabelText("Until");
			await typeLabel(user, to, "2019-01-01 11:00");
			await user.click(dialog.getByRole("button", { name: "Slice to range" }));
		} else {
			await user.click(dialog.getByRole("button", { name: "None" }));
			await user.click(dialog.getByRole("button", { name: "Save time axis" }));
		}

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Edit time axis" }),
			).not.toBeInTheDocument(),
		);
	},
);

test("a range that ends before it starts, or names a label off the axis, is refused before it is sent", async () => {
	// Arrange
	series = held(1);
	const { user, dialog } = await openDialog();
	const from = dialog.getByLabelText("From");
	const to = dialog.getByLabelText("Until");

	// Act
	await typeLabel(user, to, "2019-01-01 03:00");
	await typeLabel(user, from, "2019-01-01 05:00");

	// Assert
	expect(dialog.getByText("The end is before the start.")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();

	// Act
	await typeLabel(user, from, "2020-01-01 00:00");

	// Assert
	expect(dialog.getByText("Not a snapshot on this axis.")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();
	expect(sliced).toEqual([]);
});

test("a write refused for series held turns the dialog to the series in the way", async () => {
	// Arrange
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(409, "/problems/timesteps-have-series", "2 input series.", [
				{ location: "Load.Capital.p_set", message: "held" },
				{ location: "Generator.North.wind.p_max_pu", message: "held" },
			]);
		}),
	);
	const { user, dialog } = await openDialog();
	await waitFor(() => expect(indexReads).toBe(1));

	// Act
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	expect(
		await dialog.findByText(
			"Input series are present, so time axis can only be sliced.",
		),
	).toBeInTheDocument();
	expect(
		within(dialog.getByRole("list", { name: "Series in the way" }))
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual(["Load Capital · p_set", "Generator North.wind · p_max_pu"]);
	await waitFor(() => expect(indexReads).toBe(2));
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();
});

test.each([
	["a 412", 412, "/problems/precondition-failed"],
	["a version conflict", 409, "/problems/version-conflict"],
])(
	"%s shows Reload, which reads the network again and sends its version next",
	async (_, status, type) => {
		// Arrange
		let refused = false;
		server.use(
			getWriteNetworkTimestepsMockHandler(async ({ request }) => {
				if (!refused) {
					refused = true;
					current = { ...current, version_id: "v9" };
					throw problem(status, type, "Changed.");
				}
				const body = (await request.json()) as NetworkTimesteps;
				written.push({ body, ifMatch: request.headers.get("If-Match") });
				return version("v10", 10);
			}),
		);
		const { user, dialog } = await openDialog();
		await user.click(dialog.getByRole("button", { name: "None" }));
		await user.click(dialog.getByRole("button", { name: "Save time axis" }));
		const alert = await dialog.findByRole("alert");
		expect(alert).toHaveTextContent("zonal changed since you opened it.");
		const reads = networkReads;

		// Act
		await user.click(within(alert).getByRole("button", { name: "Reload" }));

		// Assert
		await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
		expect(networkReads).toBeGreaterThan(reads);
		await user.click(dialog.getByRole("button", { name: "None" }));
		await user.click(dialog.getByRole("button", { name: "Save time axis" }));
		await waitFor(() => expect(written).toHaveLength(1));
		expect(written[0]?.ifMatch).toBe('"v9"');
	},
);

test("a retry that fails after a 412 keeps the stale notice and Reload beside its detail", async () => {
	// Arrange
	let tries = 0;
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			tries += 1;
			throw tries === 1
				? problem(412, "/problems/precondition-failed", "Changed.")
				: problem(503, "/problems/storage-unavailable", "Storage is down.");
		}),
	);
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));
	await dialog.findByRole("button", { name: "Reload" });

	// Act
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	const alert = await dialog.findByRole("alert");
	await waitFor(() => expect(alert).toHaveTextContent("Storage is down."));
	expect(alert).toHaveTextContent("zonal changed since you opened it.");
	expect(
		within(alert).getByRole("button", { name: "Reload" }),
	).toBeInTheDocument();
});

test("Reload is off while a retried Save runs, and Save is off while Reload runs", async () => {
	// Arrange
	let tries = 0;
	let release = () => {};
	const writing = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getWriteNetworkTimestepsMockHandler(async () => {
			tries += 1;
			if (tries > 1) await writing;
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));
	const reload = await dialog.findByRole("button", { name: "Reload" });

	// Act
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	await waitFor(() => expect(reload).toBeDisabled());

	// Act
	release();
	await waitFor(() => expect(reload).toBeEnabled());
	server.use(
		getGetNetworkMockHandler(async () => {
			await delay("infinite");
			return current;
		}),
	);
	await user.click(reload);

	// Assert
	await waitFor(() => expect(reload).toBeDisabled());
	expect(dialog.getByRole("button", { name: "Save time axis" })).toBeDisabled();
});

test("Slice is off while Reload runs", async () => {
	// Arrange
	series = held(1);
	server.use(
		getSliceNetworkTimestepsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();
	await typeLabel(user, dialog.getByLabelText("From"), "2019-01-01 12:00");
	const slice = dialog.getByRole("button", { name: "Slice to range" });
	await user.click(slice);
	const reload = await dialog.findByRole("button", { name: "Reload" });
	server.use(
		getGetNetworkMockHandler(async () => {
			await delay("infinite");
			return current;
		}),
	);

	// Act
	await user.click(reload);

	// Assert
	await waitFor(() => expect(reload).toBeDisabled());
	expect(slice).toBeDisabled();
});

test("a project gone when the series are read draws Not found", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler(() => {
			throw problem(404, "/problems/project-not-found", "No such project.");
		}),
	);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await user.click(
		await (await facts()).findByRole("button", { name: /^Snapshots/ }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("a failed Reload shows the problem and keeps Reload", async () => {
	// Arrange
	series = held(2);
	server.use(
		getSliceNetworkTimestepsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();
	const to = await dialog.findByLabelText("Until");
	await typeLabel(user, to, "2019-01-01 01:00");
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));
	const alert = await dialog.findByRole("alert");
	server.use(
		getGetNetworkMockHandler(() => {
			throw problem(503, "/problems/storage-unavailable", "Storage is down.");
		}),
	);

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("alert")).toHaveTextContent("Storage is down."),
	);
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"zonal changed since you opened it.",
	);
	expect(
		within(dialog.getByRole("alert")).getByRole("button", { name: "Reload" }),
	).toBeInTheDocument();
});

test("any other refusal shows the problem's detail and keeps the dialog open", async () => {
	// Arrange
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(503, "/problems/storage-unavailable", "Storage is down.");
		}),
	);
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Storage is down.",
	);
	expect(
		within(dialog.getByRole("alert")).queryByRole("button", { name: "Reload" }),
	).toBeNull();
});

test("a failed read of the series shows its detail and Try again", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler(() => {
			throw problem(503, "/problems/storage-unavailable", "Storage is down.");
		}),
	);

	// Act
	const { dialog } = await openDialog(undefined, { ready: false });

	// Assert
	expect(await dialog.findByText("Storage is down.")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Try again" })).toBeInTheDocument();
	expect(dialog.queryByRole("button", { name: "Save time axis" })).toBeNull();
});

test("labels that read as the same time are told apart, and Slice keeps each exactly", async () => {
	// Arrange
	const axis = [
		"2019-01-01T00:00:00",
		"2019-01-01 00:00",
		"2019-01-01 01:00",
		"2019-01-01 02:00",
	];
	current = { ...current, timesteps: axis };
	series = held(1);
	const { user, dialog } = await openDialog(/^Snapshots 4 snapshots/);

	// Assert
	expect(await dialog.findByText("4 of 4 snapshots")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();

	// Act
	const from = dialog.getByLabelText("From");
	await typeLabel(user, from, "2019-01-01 00:00:00");

	// Assert
	expect(dialog.getByText("Not a snapshot on this axis.")).toBeInTheDocument();

	// Act
	await typeLabel(user, from, "2019-01-01T00:00:00");
	const to = dialog.getByLabelText("Until");
	await typeLabel(user, to, "2019-01-01 01:00");
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	await waitFor(() => expect(sliced).toHaveLength(1));
	expect(sliced[0]?.body.keep).toEqual(axis.slice(0, 3));
});

test("Slice keeps from the axis it opened on when the network is read again", async () => {
	// Arrange
	series = held(1);
	const { user, dialog, queryClient } = await openDialog();
	await dialog.findByLabelText("Until");
	current = {
		...current,
		timesteps: hourly(24).map((label) => label.replace("2019", "2020")),
	};
	await act(async () => queryClient.refetchQueries());

	// Act
	const to = dialog.getByLabelText("Until");
	await typeLabel(user, to, "2019-01-01 11:00");
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	await waitFor(() => expect(sliced).toHaveLength(1));
	expect(sliced[0]?.body.keep).toEqual(hourly(12));
});

test("a network gone when its series are read draws Not found", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler(() => {
			throw problem(404, "/problems/network-not-found", "No such network.");
		}),
	);

	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await user.click(
		await (await facts()).findByRole("button", { name: /^Snapshots/ }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("one snapshot with series held cannot be sliced, and says only what it keeps", async () => {
	// Arrange
	current = { ...current, timesteps: ["2019-01-01 00:00"] };
	series = held(1);

	// Act
	const { dialog } = await openDialog(/^Snapshots 1 snapshot/);

	// Assert
	expect(await dialog.findByText("1 of 1 snapshot")).toBeInTheDocument();
	expect(dialog.queryByText(/Choose a shorter range/)).toBeNull();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();
});

test("a range being typed stays when the series are read again and none are held", async () => {
	// Arrange
	series = held(1);
	const { user, dialog, queryClient } = await openDialog();
	const to = await dialog.findByLabelText("Until");
	await typeLabel(user, to, "2019-01-01 05:00");

	// Act
	series = {};
	await act(async () => queryClient.refetchQueries());
	await waitFor(() => expect(indexReads).toBe(2));

	// Assert
	expect(dialog.getByLabelText("Until")).toHaveValue("2019-01-01 05:00");
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeEnabled();
	expect(dialog.queryByRole("button", { name: "Save time axis" })).toBeNull();
});

test("Save compares with the axis the dialog opened on when the network is read again", async () => {
	// Arrange
	const { user, dialog, queryClient } = await openDialog();
	const length = dialog.getByRole("textbox", { name: "Length" });
	await user.clear(length);
	await user.type(length, "2");

	// Act
	current = { ...current, timesteps: hourly(48) };
	await act(async () => queryClient.refetchQueries());
	await waitFor(() => expect(weightingsReads).toBe(2));

	// Assert
	expect(dialog.getByRole("button", { name: "Save time axis" })).toBeEnabled();
});

test("a CSV that spells the held axis another way leaves Save off", async () => {
	// Arrange
	current = {
		...current,
		timesteps: [
			"2019-01-01T00:00:00+00:00",
			"2019-01-01T01:00:00+00:00",
			"2019-01-01T05:00:00+00:00",
		],
	};
	const { user, dialog } = await openDialog(/^Snapshots 3 snapshots/);

	// Act
	await user.upload(
		dialog.getByLabelText("Timestep labels file", { selector: "input" }),
		new File(
			["2019-01-01 00:00Z\n2019-01-01 01:00Z\n2019-01-01 05:00+0000\n"],
			"axis.csv",
			{ type: "text/csv" },
		),
	);

	// Assert
	expect(await dialog.findByText("3 steps")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Save time axis" })).toBeDisabled();
});

test("Reload reads the series again with the axis, so a series removed elsewhere lets the axis be replaced", async () => {
	// Arrange
	series = held(1);
	server.use(
		getSliceNetworkTimestepsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();
	const to = await dialog.findByLabelText("Until");
	await typeLabel(user, to, "2019-01-01 01:00");
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));
	const alert = await dialog.findByRole("alert");
	series = {};

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await dialog.findByRole("button", { name: "Save time axis" }),
	).toBeInTheDocument();
	expect(dialog.queryByLabelText("Until")).toBeNull();
});

test("a stored label with spaces at either end keeps its own place in the range", async () => {
	// Arrange
	current = { ...current, timesteps: [" peak", "peak", "off-peak"] };
	series = held(1);

	// Act
	const { dialog } = await openDialog(/^Snapshots 3 snapshots/);

	// Assert
	expect(dialog.getByLabelText("From")).toHaveValue(" peak");
	expect(await dialog.findByText("3 of 3 snapshots")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();
});

test("a range holding a label the slice cannot keep says so before it is sent", async () => {
	// Arrange
	current = { ...current, timesteps: [" peak", "peak", "off-peak"] };
	series = held(1);
	const { user, dialog } = await openDialog(/^Snapshots 3 snapshots/);
	const to = dialog.getByLabelText("Until");

	// Act
	await typeLabel(user, to, "peak");

	// Assert
	expect(
		dialog.getByText(
			"“ peak” has spaces at either end, so a slice cannot keep it. Choose a range without it.",
		),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();

	// Act
	const from = dialog.getByLabelText("From");
	await typeLabel(user, from, "peak");
	await typeLabel(user, to, "off-peak");
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	await waitFor(() => expect(sliced).toHaveLength(1));
	expect(sliced[0]?.body.keep).toEqual(["peak", "off-peak"]);
});

test("a version retired before its series are read shows Reload, which reads the network again", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			indexReads += 1;
			if (new URL(request.url).searchParams.get("version") === "v2")
				throw problem(404, "/problems/version-not-found", "No such version.");
			return { version_id: "v9", series: {} };
		}),
	);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: NETWORK });
	await user.click(
		await (await facts()).findByRole("button", { name: /^Snapshots/ }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Edit time axis" }),
	);

	// Assert
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent("zonal changed since you opened it.");
	expect(dialog.queryByRole("button", { name: "Try again" })).toBeNull();

	// Act
	current = { ...current, version_id: "v9" };
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await dialog.findByRole("button", { name: "Save time axis" }),
	).toBeInTheDocument();
	expect(dialog.queryByRole("alert")).toBeNull();
});

test("a version retired while Reload reads its series keeps the stale notice and Reload, and a later Reload installs the newer version", async () => {
	// Arrange
	let retiredReads = 0;
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			const at = new URL(request.url).searchParams.get("version");
			if (at === "v9") {
				retiredReads += 1;
				throw problem(404, "/problems/version-not-found", "No such version.");
			}
			return { version_id: at ?? "v2", series: {} };
		}),
	);
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));
	const alert = await dialog.findByRole("alert");
	current = { ...current, version_id: "v9" };

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	await waitFor(() => expect(retiredReads).toBe(1));
	await waitFor(() =>
		expect(
			within(dialog.getByRole("alert")).getByRole("button", {
				name: "Reload",
			}),
		).toBeEnabled(),
	);
	expect(dialog.getByRole("alert")).toHaveTextContent(
		/^zonal changed since you opened it\.Reload$/,
	);

	// Act
	current = { ...current, version_id: "v10", timesteps: hourly(48) };
	await user.click(
		within(dialog.getByRole("alert")).getByRole("button", { name: "Reload" }),
	);

	// Assert
	await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
	expect(dialog.getByRole("textbox", { name: "Length" })).toHaveValue("2");
	expect(dialog.getByRole("button", { name: "Save time axis" })).toBeDisabled();
});

test("Reload is off while it reads, so a second click cannot start another", async () => {
	// Arrange
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));
	const reload = within(await dialog.findByRole("alert")).getByRole("button", {
		name: "Reload",
	});
	let release = () => {};
	const reading = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async () => {
			await reading;
			return current;
		}),
	);

	// Act
	await user.click(reload);

	// Assert
	expect(reload).toBeDisabled();

	// Act
	release();

	// Assert
	await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
});

test("a series read begun by a refused Save that lands after Reload installed a newer version is ignored", async () => {
	// Arrange
	let landLate: (() => void) | undefined;
	let v2Reads = 0;
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(409, "/problems/timesteps-have-series", "Held.", [
				{ location: "Generator.Wind 1.p_max_pu", message: "Held." },
			]);
		}),
		getSliceNetworkTimestepsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
		getGetNetworkSeriesIndexMockHandler(async ({ request }) => {
			const at = new URL(request.url).searchParams.get("version") ?? "v2";
			if (at === "v2" && ++v2Reads > 1) {
				await new Promise<void>((resolve) => {
					landLate = resolve;
				});
				return { version_id: "v2", series: held(3) };
			}
			return { version_id: at, series: {} };
		}),
	);
	const { user, dialog, queryClient } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));
	await typeLabel(
		user,
		await dialog.findByRole("combobox", { name: "From" }),
		"2019-01-01 05:00",
	);
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));
	const alert = await dialog.findByRole("alert");
	current = { ...current, version_id: "v9" };
	await user.click(within(alert).getByRole("button", { name: "Reload" }));
	await dialog.findByRole("button", { name: "Save time axis" });

	// Act
	await waitFor(() => expect(landLate).toBeDefined());
	landLate?.();
	await waitFor(() =>
		expect(
			queryClient.getQueryState(
				getGetNetworkSeriesIndexQueryKey("gb", "zonal", { version: "v2" }),
			)?.fetchStatus,
		).toBe("idle"),
	);
	await act(async () => {});

	// Assert
	expect(dialog.queryByRole("list", { name: "Series in the way" })).toBeNull();
	expect(
		dialog.getByRole("button", { name: "Save time axis" }),
	).toBeInTheDocument();
});

test("Reload after the network is deleted draws Not found", async () => {
	// Arrange
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));
	const alert = await dialog.findByRole("alert");
	server.use(
		getGetNetworkMockHandler(() => {
			throw problem(404, "/problems/network-not-found", "No such network.");
		}),
	);

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("Reload that finds the network gone when it reads the series draws Not found", async () => {
	// Arrange
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v9")
				throw problem(404, "/problems/network-not-found", "No such network.");
			return { version_id: "v2", series: {} };
		}),
	);
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));
	const alert = await dialog.findByRole("alert");
	current = { ...current, version_id: "v9" };

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("a daily axis at 09:00 keeps its time of day when only the start date changes", async () => {
	// Arrange
	current = {
		...current,
		timesteps: Array.from(
			{ length: 31 },
			(_, day) => `2019-01-${String(day + 1).padStart(2, "0")}T09:00:00`,
		),
	};
	const { user, dialog } = await openDialog(/^Snapshots 31 snapshots/);
	const starts = dialog.getByLabelText("Starts");
	expect(starts).toHaveValue("2019-01-01T09:00");

	// Act
	fireEvent.change(starts, { target: { value: "2019-02-01T09:00" } });
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	await waitFor(() => expect(written).toHaveLength(1));
	const labels = written[0]?.body.timesteps ?? [];
	expect(labels[0]).toBe("2019-02-01 09:00");
	expect(labels.every((label) => label.endsWith(" 09:00"))).toBe(true);
});

test("Cancel then Snapshots opens the dialog fresh on the stored axis", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	const length = dialog.getByRole("textbox", { name: "Length" });
	await user.clear(length);
	await user.type(length, "2");
	await user.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit time axis" }),
		).not.toBeInTheDocument(),
	);

	// Act
	await user.click(
		await (await facts()).findByRole("button", {
			name: /^Snapshots 24 snapshots/,
		}),
	);

	// Assert
	const reopened = within(
		await screen.findByRole("dialog", { name: "Edit time axis" }),
	);
	expect(reopened.getByRole("textbox", { name: "Length" })).toHaveValue("1");
	expect(
		await reopened.findByRole("button", { name: "Save time axis" }),
	).toBeDisabled();
});

test("Save refreshes the network, its versions, weightings and series, and the network lists, and no other list", async () => {
	// Arrange
	const { user, dialog, queryClient } = await openDialog();
	await waitFor(() => expect(weightingsReads).toBe(1));
	const seeded = [
		getListAllNetworksQueryKey(),
		getListNetworksQueryKey("gb"),
		getListProjectsQueryKey(),
		getListRunsQueryKey(),
		getListComponentsQueryKey("gb", "zonal", "generators"),
		getGetNetworkSeriesItemQueryKey(
			"gb",
			"zonal",
			"generators",
			"p_max_pu",
			"Wind",
		),
		getListNetworkVersionsQueryKey("gb", "zonal", { solved: true }),
	];
	for (const key of seeded) queryClient.setQueryData(key, page([]));
	const updates = seeded.map(
		(key) => queryClient.getQueryState(key)?.dataUpdateCount ?? 0,
	);
	const reads = networkReads;
	const length = dialog.getByRole("textbox", { name: "Length" });

	// Act
	await user.clear(length);
	await user.type(length, "2");
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	await waitFor(() => expect(weightingsReads).toBe(2));
	expect(networkReads).toBeGreaterThan(reads);
	const refreshed = (key: readonly unknown[], at: number) => {
		const state = queryClient.getQueryState(key);
		return (
			state?.isInvalidated === true ||
			(state?.dataUpdateCount ?? 0) > (updates[at] ?? 0)
		);
	};
	expect(seeded.map(refreshed)).toEqual([
		true,
		true,
		false,
		false,
		true,
		true,
		true,
	]);
});

test("Slice's From and To are pickers that filter the axis as typed and set the range from the label chosen", async () => {
	// Arrange
	series = held(5);
	const { user, dialog } = await openDialog();
	const from = dialog.getByRole("combobox", { name: "From" });
	const to = dialog.getByRole("combobox", { name: "Until" });

	// Act
	await user.clear(from);
	await user.type(from, "05:00");

	// Assert
	const shown = await screen.findAllByRole("option");
	expect(shown.map((option) => option.textContent)).toEqual([
		"2019-01-01 05:00",
	]);

	// Act
	await user.click(shown[0] as HTMLElement);
	await user.clear(to);
	await user.type(to, "10:");
	await user.click(
		await screen.findByRole("option", { name: "2019-01-01 10:00" }),
	);

	// Assert
	expect(from).toHaveValue("2019-01-01 05:00");
	expect(to).toHaveValue("2019-01-01 10:00");
	expect(dialog.getByText("6 of 24 snapshots")).toBeInTheDocument();

	// Act
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	await waitFor(() => expect(sliced).toHaveLength(1));
	expect(sliced[0]?.body.keep).toEqual(hourly(24).slice(5, 11));
});

test("a year of hourly snapshots lists only the first matches as typed", async () => {
	// Arrange
	series = held(1);
	current = {
		...current,
		timesteps: Array.from({ length: 8760 }, (_, hour) =>
			new Date(Date.UTC(2019, 0, 1, hour)).toISOString().slice(0, 19),
		),
	};
	const { user, dialog } = await openDialog(/^Snapshots 8,760 snapshots/);
	const to = dialog.getByRole("combobox", { name: "Until" });

	// Act
	await user.clear(to);
	await user.type(to, "2019-0");

	// Assert
	expect(await screen.findAllByRole("option")).toHaveLength(50);

	// Act
	await user.type(to, "6-30 2");

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((option) => option.textContent),
	).toEqual([
		"2019-06-30 20:00",
		"2019-06-30 21:00",
		"2019-06-30 22:00",
		"2019-06-30 23:00",
	]);
});

test("a slice the server warns about lists each warning in the toast", async () => {
	// Arrange
	series = held(1);
	server.use(
		getSliceNetworkTimestepsMockHandler(async ({ request }) => {
			const body = (await request.json()) as TimestepsSlice;
			sliced.push({ body, ifMatch: request.headers.get("If-Match") });
			current = { ...current, version_id: "v3", timesteps: body.keep };
			return {
				...version("v3", 3),
				warnings: [
					{
						type: "part-year-investment",
						location: "timesteps",
						message: "The kept range is part of a year.",
					},
					{
						type: "other-warning",
						location: "timesteps",
						message: "Another thing to know.",
					},
				],
			};
		}),
	);
	const { user, dialog } = await openDialog();
	const to = dialog.getByLabelText("Until");
	await typeLabel(user, to, "2019-01-01 11:00");

	// Act
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	const toast = (await screen.findByText("Time axis sliced")).closest(
		"[data-slot=toast-content]",
	) as HTMLElement;
	expect(
		within(toast).getByText("The kept range is part of a year."),
	).toBeVisible();
	expect(within(toast).getByText("Another thing to know.")).toBeVisible();
});

test("a Save refused for constraints it cannot name lists what each error says after the server's summary", async () => {
	// Arrange
	current = { ...current, constraints: [] };
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(
				422,
				"/problems/invalid-constraints",
				"1 constraint problem, in 'daily'",
				[
					{
						location: "body.constraints.0.expression",
						message: "The labels are not dates.",
					},
				],
			);
		}),
	);
	const { user, dialog } = await openDialog();
	await waitFor(() => expect(indexReads).toBe(1));

	// Act
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"1 constraint problem, in 'daily': The labels are not dates.",
	);
});

test("a slice refused for constraints names each constraint beside what its error says", async () => {
	// Arrange
	series = held(1);
	current = {
		...current,
		constraints: [
			{ name: "daily", expression: "sum(Generator.p, over=day) <= 1" },
			{ name: "monthly", expression: "sum(Generator.p, over=month) <= 1" },
		],
	};
	server.use(
		getSliceNetworkTimestepsMockHandler(() => {
			throw problem(
				422,
				"/problems/invalid-constraints",
				"2 constraint problems, in 'daily', 'monthly'",
				[
					{
						location: "body.constraints.0.expression",
						message: "The first thing is wrong.",
					},
					{
						location: "body.constraints.1.expression",
						message: "The second thing is wrong.",
					},
				],
			);
		}),
	);
	const { user, dialog } = await openDialog();
	const to = dialog.getByLabelText("Until");
	await typeLabel(user, to, "2019-01-01 11:00");

	// Act
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"daily: The first thing is wrong. monthly: The second thing is wrong.",
	);
});

test("a slice that a constraint warns about names the constraint beside each warning in the toast", async () => {
	// Arrange
	series = held(1);
	server.use(
		getSliceNetworkTimestepsMockHandler(async ({ request }) => {
			const body = (await request.json()) as TimestepsSlice;
			current = { ...current, version_id: "v3", timesteps: body.keep };
			return {
				...version("v3", 3),
				warnings: ["daily", "peak"].map((location) => ({
					type: "constraint-warning",
					location,
					message: "The first day starts part-way through.",
				})),
			};
		}),
	);
	const { user, dialog } = await openDialog();
	const to = dialog.getByLabelText("Until");
	await typeLabel(user, to, "2019-01-01 11:00");

	// Act
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	const toast = (await screen.findByText("Time axis sliced")).closest(
		"[data-slot=toast-content]",
	) as HTMLElement;
	expect(
		within(toast).getByText("daily: The first day starts part-way through."),
	).toBeVisible();
	expect(
		within(toast).getByText("peak: The first day starts part-way through."),
	).toBeVisible();
});

test("a label typed off the axis stays in its picker after the picker closes", async () => {
	// Arrange
	series = held(1);
	const { user, dialog } = await openDialog();
	const from = dialog.getByRole("combobox", { name: "From" });

	// Act
	await typeLabel(user, from, "2020-01-01 00:00");
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

	// Assert
	expect(from).toHaveValue("2020-01-01 00:00");
	expect(dialog.getByText("Not a snapshot on this axis.")).toBeInTheDocument();
});

test("the picker's options scroll in a scroll area", async () => {
	// Arrange
	series = held(1);
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Until" }));

	// Assert
	expect(
		(await screen.findByRole("listbox")).closest("[data-slot=scroll-area]"),
	).not.toBeNull();
});

test("moving to another network closes the editor", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(({ params }) => ({
			...current,
			name: String(params.name),
		})),
	);
	const { router } = await openDialog();

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "gb", name: "nodal" },
		}),
	);

	// Assert
	await screen.findByRole("heading", { name: "nodal" });
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit time axis" }),
		).not.toBeInTheDocument(),
	);
});

test("a daily axis at 09:00 keeps a date and time Starts when the field is cleared", async () => {
	// Arrange
	current = {
		...current,
		timesteps: Array.from(
			{ length: 31 },
			(_, day) => `2019-01-${String(day + 1).padStart(2, "0")}T09:00:00`,
		),
	};
	const { dialog } = await openDialog(/^Snapshots 31 snapshots/);

	// Act
	fireEvent.change(dialog.getByLabelText("Starts"), {
		target: { value: "" },
	});

	// Assert
	expect(dialog.getByLabelText("Starts")).toHaveAttribute(
		"type",
		"datetime-local",
	);
});

test("a project gone when the series are first read draws Not found", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler(() => {
			throw problem(404, "/problems/project-not-found", "No such project.");
		}),
	);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await user.click(
		await (await facts()).findByRole("button", { name: /^Snapshots/ }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("Reload that finds the project gone draws Not found", async () => {
	// Arrange
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v9")
				throw problem(404, "/problems/project-not-found", "No such project.");
			return { version_id: "v2", series: {} };
		}),
	);
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));
	const alert = await dialog.findByRole("alert");
	current = { ...current, version_id: "v9" };

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("reopening at once after a save opens on the saved axis and its version", async () => {
	// Arrange
	let release: () => void = () => undefined;
	const landed = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async () => {
			networkReads += 1;
			if (written.length > 0) await landed;
			return current;
		}),
	);
	const { user, dialog } = await openDialog();
	const length = dialog.getByRole("textbox", { name: "Length" });
	await user.clear(length);
	await user.type(length, "2");

	// Act
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));
	await waitFor(() => expect(written).toHaveLength(1));
	setTimeout(release, 100);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit time axis" }),
		).not.toBeInTheDocument(),
	);
	await user.click(
		await (await facts()).findByRole("button", { name: /^Snapshots/ }),
	);
	const reopened = within(
		await screen.findByRole("dialog", { name: "Edit time axis" }),
	);
	await reopened.findByRole("button", { name: "Cancel" });

	// Assert
	expect(
		await reopened.findByText(/2019-01-01 00:00 to 2019-01-02 23:00/),
	).toBeInTheDocument();

	// Act
	await user.click(reopened.getByRole("button", { name: "None" }));
	await user.click(reopened.getByRole("button", { name: "Save time axis" }));

	// Assert
	await waitFor(() => expect(written).toHaveLength(2));
	expect(written[1]?.ifMatch).toBe('"v3"');
});

test("a range holding an empty label says so before it is sent", async () => {
	// Arrange
	current = { ...current, timesteps: ["start", "", "end"] };
	series = held(1);
	const { user, dialog } = await openDialog(/^Snapshots 3 snapshots/);
	const to = dialog.getByLabelText("Until");

	// Act
	await user.clear(to);
	await user.keyboard("{Escape}");

	// Assert
	expect(
		dialog.getByText(
			"An empty label sits in this range, so a slice cannot keep it. Choose a range without it.",
		),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();
});

test("reopening at once after a slice opens on the sliced axis and its version", async () => {
	// Arrange
	let release: () => void = () => undefined;
	const landed = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async () => {
			networkReads += 1;
			if (sliced.length > 0) await landed;
			return current;
		}),
	);
	series = held(1);
	const { user, dialog } = await openDialog();
	await typeLabel(user, dialog.getByLabelText("Until"), "2019-01-01 11:00");

	// Act
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));
	await waitFor(() => expect(sliced).toHaveLength(1));
	setTimeout(release, 100);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit time axis" }),
		).not.toBeInTheDocument(),
	);
	await user.click(
		await (await facts()).findByRole("button", { name: /^Snapshots/ }),
	);
	const reopened = within(
		await screen.findByRole("dialog", { name: "Edit time axis" }),
	);
	const to = await reopened.findByLabelText("Until");

	// Assert
	expect(to).toHaveValue("2019-01-01 11:00");

	// Act
	await typeLabel(user, to, "2019-01-01 05:00");
	await user.click(reopened.getByRole("button", { name: "Slice to range" }));

	// Assert
	await waitFor(() => expect(sliced).toHaveLength(2));
	expect(sliced[1]?.ifMatch).toBe('"v3"');
});

test("saving a time axis sends network_edited with the new snapshot count", async () => {
	// Arrange
	const track = startUserpilot();
	const { user, dialog } = await openDialog();
	const length = dialog.getByRole("textbox", { name: "Length" });
	await user.clear(length);
	await user.type(length, "2");

	// Act
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	expect(track).toHaveBeenCalledWith("network_edited", {
		what: "time_axis",
		timesteps: 48,
	});
});

test("a refused time axis sends no network_edited", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			throw problem(503, "/problems/storage-unavailable", "Storage is down.");
		}),
	);
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "None" }));

	// Act
	await user.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	await dialog.findByRole("alert");
	expect(track).not.toHaveBeenCalled();
});

test("slicing a time axis sends network_edited with the snapshots kept", async () => {
	// Arrange
	const track = startUserpilot();
	series = held(5);
	const { user, dialog } = await openDialog();
	await typeLabel(
		user,
		await dialog.findByLabelText("Until"),
		"2019-01-01 11:00",
	);

	// Act
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	expect(track).toHaveBeenCalledWith("network_edited", {
		what: "time_axis_slice",
		timesteps: 12,
	});
});

async function choose(
	user: ReturnType<typeof userEvent.setup>,
	dialog: ReturnType<typeof within>,
	name: string,
	option: RegExp | string,
) {
	await user.click(dialog.getByRole("combobox", { name }));
	await user.click(await screen.findByRole("option", { name: option }));
}

async function sliceFor(
	user: ReturnType<typeof userEvent.setup>,
	dialog: ReturnType<typeof within>,
	length: string,
	unit: RegExp,
) {
	await choose(user, dialog, "End", "for");
	const field = dialog.getByRole("textbox", { name: "Length" });
	await user.clear(field);
	await user.type(field, length);
	await choose(user, dialog, "Length unit", unit);
}

function daily(count: number) {
	return Array.from({ length: count }, (_, day) =>
		new Date(Date.UTC(2019, 0, 1 + day)).toISOString().slice(0, 19),
	);
}

test("Slice's end is until a snapshot or for a length from From, and the line says where it ends", async () => {
	// Arrange
	series = held(5);
	const { user, dialog } = await openDialog();

	// Act
	await sliceFor(user, dialog, "6", /^hours?$/);

	// Assert
	expect(dialog.getByText("Ends 2019-01-01 05:00")).toBeInTheDocument();
	expect(dialog.getByText("6 of 24 snapshots")).toBeInTheDocument();

	// Act
	await user.click(dialog.getByRole("button", { name: "Slice to range" }));

	// Assert
	await waitFor(() => expect(sliced).toHaveLength(1));
	expect(sliced[0]?.body.keep).toEqual(hourly(24).slice(0, 6));
});

test("switching to for keeps the range, in the largest whole unit", async () => {
	// Arrange
	series = held(5);
	const { user, dialog } = await openDialog();
	await typeLabel(user, dialog.getByLabelText("Until"), "2019-01-01 11:00");

	// Act
	await choose(user, dialog, "End", "for");

	// Assert
	expect(dialog.getByRole("textbox", { name: "Length" })).toHaveValue("12");
	expect(
		dialog.getByRole("combobox", { name: "Length unit" }),
	).toHaveTextContent(/^hours/);

	// Act
	await choose(user, dialog, "End", "until");
	await typeLabel(user, dialog.getByLabelText("Until"), "2019-01-01 23:00");
	await choose(user, dialog, "End", "for");

	// Assert
	expect(dialog.getByRole("textbox", { name: "Length" })).toHaveValue("1");
	expect(
		dialog.getByRole("combobox", { name: "Length unit" }),
	).toHaveTextContent(/^day(?!s)/);
});

test("a for length past the last snapshot stops at it", async () => {
	// Arrange
	series = held(5);
	const { user, dialog } = await openDialog();

	// Act
	await sliceFor(user, dialog, "2", /^days?$/);

	// Assert
	expect(dialog.getByText("Ends 2019-01-01 23:00")).toBeInTheDocument();
	expect(dialog.getByText("24 of 24 snapshots")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();
});

test("a length that is not a whole number of at least 1 is refused", async () => {
	// Arrange
	series = held(5);
	const { user, dialog } = await openDialog();

	// Act
	await sliceFor(user, dialog, "0", /^hours?$/);

	// Assert
	expect(
		dialog.getByText("Enter a whole number of at least 1."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();
});

test("labels that are not dates slice until a snapshot only", async () => {
	// Arrange
	series = held(5);
	current = { ...current, timesteps: ["a", "b", "c", "d"] };
	const { user, dialog } = await openDialog(/^Snapshots 4 snapshots/);

	// Act
	await user.click(dialog.getByRole("combobox", { name: "End" }));

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((option) => option.textContent),
	).toEqual(["until"]);
	expect(
		dialog.getByRole("slider", { name: "End of the time window" }),
	).toBeInTheDocument();
});

test("for a month follows the calendar", async () => {
	// Arrange
	series = held(5);
	current = { ...current, timesteps: daily(90) };
	const { user, dialog } = await openDialog(/^Snapshots 90 snapshots/);

	// Act
	await sliceFor(user, dialog, "1", /^months?$/);

	// Assert
	expect(dialog.getByText("Ends 2019-01-31 00:00")).toBeInTheDocument();
});

test("the strip moves with the fields, and moving its handle picks an until end", async () => {
	// Arrange
	series = held(5);
	current = { ...current, timesteps: hourly(72) };
	const { user, dialog } = await openDialog(/^Snapshots 72 snapshots/);
	await sliceFor(user, dialog, "1", /^days?$/);
	const end = dialog.getByRole("slider", { name: "End of the time window" });

	// Assert
	expect(end).toHaveAttribute("aria-valuenow", "23");

	// Act
	end.focus();
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(dialog.getByRole("combobox", { name: "End" })).toHaveTextContent(
		/^until/,
	);
	expect(dialog.getByLabelText("Until")).toHaveValue("2019-01-02 23:00");
});

test("the strip names the months the axis runs through", async () => {
	// Arrange
	series = held(5);
	current = { ...current, timesteps: daily(90) };

	// Act
	const { dialog } = await openDialog(/^Snapshots 90 snapshots/);

	// Assert
	const months = dialog.getByRole("list", { name: "Months" });
	expect(
		within(months)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual(["Jan", "Feb", "Mar"]);
});

function monthly(count: number) {
	return Array.from({ length: count }, (_, month) =>
		new Date(Date.UTC(2019, month, 1)).toISOString().slice(0, 19),
	);
}

test("a length past the dates a clock can hold stops at the last snapshot", async () => {
	// Arrange
	series = held(5);
	const { user, dialog } = await openDialog();

	// Act
	await sliceFor(user, dialog, "4000000", /^months?$/);

	// Assert
	expect(dialog.getByText("Ends 2019-01-01 23:00")).toBeInTheDocument();
	expect(dialog.getByText("24 of 24 snapshots")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Slice to range" })).toBeDisabled();
});

test("switching a monthly axis to for reads in months", async () => {
	// Arrange
	series = held(5);
	current = { ...current, timesteps: monthly(12) };
	const { user, dialog } = await openDialog(/^Snapshots 12 snapshots/);

	// Act
	await choose(user, dialog, "End", "for");

	// Assert
	expect(dialog.getByRole("textbox", { name: "Length" })).toHaveValue("12");
	expect(
		dialog.getByRole("combobox", { name: "Length unit" }),
	).toHaveTextContent(/^months/);
});

test("a month the axis barely touches gives way to the next month's label", async () => {
	// Arrange
	series = held(5);
	current = {
		...current,
		timesteps: Array.from({ length: 48 }, (_, hour) =>
			new Date(Date.UTC(2019, 0, 31, 23 + hour)).toISOString().slice(0, 19),
		),
	};

	// Act
	const { dialog } = await openDialog(/^Snapshots 48 snapshots/);

	// Assert
	const months = dialog.getByRole("list", { name: "Months" });
	expect(
		within(months)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual(["Feb"]);
});

test("a yearly axis names the month of each year", async () => {
	// Arrange
	series = held(5);
	current = {
		...current,
		timesteps: [
			"2019-10-01T00:00:00",
			"2020-10-01T00:00:00",
			"2021-10-01T00:00:00",
		],
	};

	// Act
	const { dialog } = await openDialog(/^Snapshots 3 snapshots/);

	// Assert
	const months = dialog.getByRole("list", { name: "Months" });
	expect(within(months).getAllByRole("listitem")).toHaveLength(3);
});

test("switching a quarterly axis to for reads in months", async () => {
	// Arrange
	series = held(5);
	current = {
		...current,
		timesteps: [
			"2018-03-01T00:00:00",
			"2018-06-01T00:00:00",
			"2018-09-01T00:00:00",
			"2018-12-01T00:00:00",
		],
	};
	const { user, dialog } = await openDialog(/^Snapshots 4 snapshots/);

	// Act
	await choose(user, dialog, "End", "for");

	// Assert
	expect(dialog.getByRole("textbox", { name: "Length" })).toHaveValue("12");
	expect(
		dialog.getByRole("combobox", { name: "Length unit" }),
	).toHaveTextContent(/^months/);
});

test("a monthly axis from the 30th steps by months past a short February", async () => {
	// Arrange
	series = held(5);
	current = {
		...current,
		timesteps: ["2024-01-30T00:00:00", "2024-02-29T00:00:00"],
	};
	const { user, dialog } = await openDialog(/^Snapshots 2 snapshots/);

	// Act
	await choose(user, dialog, "End", "for");

	// Assert
	expect(dialog.getByRole("textbox", { name: "Length" })).toHaveValue("2");
	expect(
		dialog.getByRole("combobox", { name: "Length unit" }),
	).toHaveTextContent(/^months/);
});

test("an irregular axis whose ends fall whole months apart is not read as monthly", async () => {
	// Arrange
	series = held(5);
	current = {
		...current,
		timesteps: [
			"2024-04-01T00:00:00",
			"2024-05-01T00:00:00",
			"2024-06-30T00:00:00",
			"2024-07-01T00:00:00",
		],
	};
	const { user, dialog } = await openDialog(/^Snapshots 4 snapshots/);
	await typeLabel(user, dialog.getByLabelText("From"), "2024-05-01 00:00");

	// Act
	await choose(user, dialog, "End", "for");

	// Assert
	expect(dialog.getByRole("textbox", { name: "Length" })).toHaveValue("62");
	expect(
		dialog.getByRole("combobox", { name: "Length unit" }),
	).toHaveTextContent(/^days/);
});

test("an hour length counts real hours across a clock change", async () => {
	// Arrange
	series = held(5);
	current = {
		...current,
		timesteps: [
			"2026-10-25T01:00:00+01:00",
			"2026-10-25T01:00:00+00:00",
			"2026-10-25T02:00:00+00:00",
			"2026-10-25T03:00:00+00:00",
		],
	};
	const { user, dialog } = await openDialog(/^Snapshots 4 snapshots/);

	// Act
	await sliceFor(user, dialog, "1", /^hours?$/);

	// Assert
	expect(dialog.getByText("1 of 4 snapshots")).toBeInTheDocument();
});

test("an axis with any step under a day offers hours, so for keeps the range", async () => {
	// Arrange
	series = held(5);
	current = {
		...current,
		timesteps: [
			"2019-01-01T00:00:00",
			"2019-01-02T00:00:00",
			"2019-01-02T12:00:00",
			"2019-01-03T00:00:00",
		],
	};
	const { user, dialog } = await openDialog(/^Snapshots 4 snapshots/);
	await typeLabel(user, dialog.getByLabelText("From"), "2019-01-02 00:00");
	await typeLabel(user, dialog.getByLabelText("Until"), "2019-01-02 00:00");

	// Act
	await choose(user, dialog, "End", "for");

	// Assert
	expect(dialog.getByRole("textbox", { name: "Length" })).toHaveValue("12");
	expect(
		dialog.getByRole("combobox", { name: "Length unit" }),
	).toHaveTextContent(/^hours/);
	expect(dialog.getByText("1 of 4 snapshots")).toBeInTheDocument();
});
