import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	Network,
	NetworkSnapshotWeightingsWeightings,
	NetworkVersion,
	SnapshotWeightings,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
	getWriteNetworkSnapshotWeightingsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { handoverRefusal } from "@/features/drafts/draft-lock";
import { draftAccess } from "@/features/drafts/store";
import {
	askToTakeOver,
	heardElsewhere,
	takeOverElsewhere,
} from "@/test/other-tabs";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { holdElsewhere } from "@/test/web-locks";

const NETWORK = "/projects/gb/networks/zonal";

let current: Network;
let held: NetworkSnapshotWeightingsWeightings;
let versions: NetworkVersion[];
let weightingsReads: { version: string | null }[];
let networkReads: number;
let written: { body: SnapshotWeightings; ifMatch: string | null }[];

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

function everyHours(count: number, step: number) {
	return Array.from({ length: count }, (_, at) => {
		const hour = at * step;
		const day = String(1 + Math.floor(hour / 24)).padStart(2, "0");
		return `2019-01-${day}T${String(hour % 24).padStart(2, "0")}:00:00`;
	});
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
		timesteps: everyHours(4, 3),
		component_counts: { buses: 1 },
	});
	held = {
		objective: [3, 3, 3, 3],
		stores: [3, 3, 3, 3],
		generators: [1, 3, 3, 1],
	};
	versions = [version("v1", 1), version("v2", 2)];
	weightingsReads = [];
	networkReads = 0;
	written = [];
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			networkReads += 1;
			return new URL(request.url).searchParams.get("version") === "v1"
				? { ...current, version_id: "v1" }
				: current;
		}),
		getGetNetworkVersionMockHandler(({ params }) =>
			version(String(params.versionId), 1),
		),
		getListNetworkVersionsMockHandler(() => ({
			items: [...versions].reverse(),
		})),
		getListFrameworkComponentTypesMockHandler(() => ({
			items: [
				{
					url_token: "buses",
					component_type: "Bus",
					field_count: 1,
					display: {
						glyph: "generic",
						rank: 0,
						visibility: "always",
						section: { slug: "other", rank: 0 },
						parent: null,
					},
				},
			],
		})),
		getGetNetworkSnapshotWeightingsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			weightingsReads.push({ version });
			return {
				version_id: version ?? current.version_id ?? "v2",
				weightings: held,
			};
		}),
		getGetNetworkSeriesIndexMockHandler(() => ({
			version_id: current.version_id ?? "v2",
			series: {},
		})),
		getWriteNetworkSnapshotWeightingsMockHandler(async ({ request }) => {
			const body = (await request.json()) as SnapshotWeightings;
			written.push({ body, ifMatch: request.headers.get("If-Match") });
			held = body.weightings as NetworkSnapshotWeightingsWeightings;
			current = { ...current, version_id: "v3" };
			versions = [...versions, version("v3", 3)];
			return version("v3", 3);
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
			run_history: { is_available: true, reason: "configured", detail: "" },
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		}),
	);
});

async function facts() {
	const panel = await screen.findByRole("complementary", {
		name: "Network at a glance",
	});
	return within(await within(panel).findByRole("list", { name: "Facts" }));
}

async function openDialog() {
	const user = userEvent.setup();
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await user.click(
		await (await facts()).findByRole("button", { name: /^Weightings/ }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Edit snapshot weightings" }),
	);
	await dialog.findByLabelText("Objective");
	return { user, dialog, queryClient };
}

test("a reader's Weightings row opens no editor", async () => {
	// Arrange
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Editing in another tab");

	// Assert
	const listed = await facts();
	await waitFor(() =>
		expect(
			listed
				.getAllByRole("listitem")
				.some((item) => item.textContent?.startsWith("Weightings")),
		).toBe(true),
	);
	expect(listed.queryByRole("button", { name: /^Weightings/ })).toBeNull();
});

test("Weightings opens Edit snapshot weightings with a uniform weighting filled and a varying one kept as is", async () => {
	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(dialog.getByLabelText("Objective")).toHaveValue("3");
	expect(dialog.getByLabelText("Stores")).toHaveValue("3");
	const generators = dialog.getByLabelText("Generators");
	expect(generators).toHaveValue("");
	expect(generators).toHaveAttribute(
		"placeholder",
		"Kept as is · 1 to 3, 2 values",
	);
	expect(
		dialog.getByText(
			"The hours each snapshot stands for in a solve. A value here applies to every snapshot.",
		),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Set weightings" })).toBeDisabled();
	expect(weightingsReads.at(-1)?.version).toBe("v2");
});

test("Set weightings tells the network's other tabs a version was saved", async () => {
	// Arrange
	const heard = heardElsewhere();
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");

	// Act
	await user.clear(objective);
	await user.type(objective, "2.5");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "saved", key: "gb/zonal" }),
	);
});

test("a weightings save in flight holds back another tab's Take over until it lands", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let sent = 0;
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(async () => {
			sent += 1;
			await answered;
			current = { ...current, version_id: "v3" };
			versions = [...versions, version("v3", 3)];
			return version("v3", 3);
		}),
	);
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "2.5");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));
	await waitFor(() => expect(sent).toBe(1));

	// Act
	askToTakeOver("gb", "zonal");
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

	// Assert
	expect(draftAccess("gb", "zonal")).toBe("writer");
	await act(async () => answer());
	expect(await screen.findByText("Weightings saved")).toBeVisible();
	await screen.findByText("Editing in another tab");
});

test("Set weightings confirmed while another tab takes the network over is not sent, and says why", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "2.5");
	takeOverElsewhere("gb", "zonal");
	await waitFor(() =>
		expect(handoverRefusal("gb", "zonal")).toBe(
			"Another tab is taking over editing.",
		),
	);

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	expect(
		await dialog.findByText("Another tab is taking over editing."),
	).toBeVisible();
	expect(written).toEqual([]);
});

test("Set weightings sends each field, keeps one left blank, and refreshes the Weightings and Version rows", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");

	// Act
	await user.clear(objective);
	await user.type(objective, "2.5");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit snapshot weightings" }),
		).not.toBeInTheDocument(),
	);
	expect(written).toHaveLength(1);
	expect(written[0]?.ifMatch).toBe('"v2"');
	expect(written[0]?.body.weightings).toEqual({
		objective: [2.5, 2.5, 2.5, 2.5],
		stores: [3, 3, 3, 3],
		generators: [1, 3, 3, 1],
	});
	const list = await facts();
	await waitFor(() =>
		expect(list.getByRole("button", { name: /^Weightings/ })).toHaveTextContent(
			"Differ by kind",
		),
	);
	await waitFor(() =>
		expect(list.getByRole("link", { name: /^Version/ })).toHaveTextContent(
			"v3",
		),
	);
	expect(await list.findByText("2.5 at every snapshot")).toBeInTheDocument();
});

test("a varying weighting given a value is set at every snapshot", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.type(dialog.getByLabelText("Generators"), "4");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	await waitFor(() => expect(written).toHaveLength(1));
	expect(written[0]?.body.weightings.generators).toEqual([4, 4, 4, 4]);
	expect(written[0]?.body.weightings.objective).toEqual([3, 3, 3, 3]);
});

test("a value below 0 or not a number is refused before it is sent", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");

	// Act
	await user.clear(objective);
	await user.type(objective, "-1");

	// Assert
	expect(dialog.getByText("Enter a number of 0 or more.")).toBeInTheDocument();
	expect(objective).toHaveAttribute("aria-invalid", "true");
	expect(dialog.getByRole("button", { name: "Set weightings" })).toBeDisabled();

	// Act
	await user.clear(objective);
	await user.type(objective, "three");

	// Assert
	expect(dialog.getByText("Enter a number of 0 or more.")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Set weightings" })).toBeDisabled();
});

test("Weight by spacing sets the hours to the next snapshot, the last repeating the interval before it", async () => {
	// Arrange
	current = {
		...current,
		timesteps: [
			"2019-01-01T00:00:00",
			"2019-01-01T03:00:00",
			"2019-01-01T04:00:00",
			"2019-01-01T06:00:00",
		],
	};
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("button", { name: "Weight by spacing" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit snapshot weightings" }),
		).not.toBeInTheDocument(),
	);
	expect(written).toHaveLength(1);
	expect(written[0]?.ifMatch).toBe('"v2"');
	expect(written[0]?.body.weightings).toEqual({
		objective: [3, 1, 2, 2],
		stores: [3, 1, 2, 2],
		generators: [3, 1, 2, 2],
	});
});

test.each([
	[
		"labels that are not dates",
		["peak", "off-peak"],
		"The snapshots must be dates and times to set weightings from their spacing.",
	],
	[
		"a single snapshot",
		["2019-01-01T00:00:00"],
		"The axis needs at least 2 snapshots to set weightings from their spacing.",
	],
	[
		"snapshots out of time order",
		["2019-01-01T03:00:00", "2019-01-01T00:00:00"],
		"The snapshots must be in increasing time order to set weightings from their spacing.",
	],
])("Weight by spacing refuses %s", async (_, timesteps, message) => {
	// Arrange
	current = { ...current, timesteps };
	held = { objective: timesteps.map(() => 1) };
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("button", { name: "Weight by spacing" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(message);
	expect(written).toHaveLength(0);
});

test("weightings that differ from the spacing say so with the spacing's hours", async () => {
	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(
		dialog.getByText("Weightings differ from the spacing (3 hours)."),
	).toBeInTheDocument();
});

test("weightings that differ from an uneven spacing say so without hours", async () => {
	// Arrange
	current = {
		...current,
		timesteps: [
			"2019-01-01T00:00:00",
			"2019-01-01T01:00:00",
			"2019-01-01T03:00:00",
		],
	};
	held = { objective: [1, 1, 1] };

	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(
		dialog.getByText("Weightings differ from the spacing."),
	).toBeInTheDocument();
});

test("weightings that match the spacing say nothing of it", async () => {
	// Arrange
	held = { objective: [3, 3, 3, 3] };

	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(dialog.queryByText(/differ from the spacing/)).toBeNull();
});

test("Weight by spacing is off when the weightings already match the spacing", async () => {
	// Arrange
	held = { objective: [3, 3, 3, 3] };

	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(
		dialog.getByRole("button", { name: "Weight by spacing" }),
	).toBeDisabled();
});

test.each([
	[
		"dates alone",
		["2030-01-01", "2030-01-02", "2030-01-04"],
		[24, 48, 48],
		"Weightings differ from the spacing.",
	],
	[
		"zone offsets",
		["2030-03-31T00:00+00:00", "2030-03-31T03:00+02:00"],
		[1, 1],
		"Weightings differ from the spacing (1 hour).",
	],
	[
		"a Z suffix",
		["2030-01-01T00:00Z", "2030-01-01T02:00Z"],
		[2, 2],
		"Weightings differ from the spacing (2 hours).",
	],
])(
	"Weight by spacing reads labels with %s, and says when the weightings differ",
	async (_, timesteps, hours, differ) => {
		// Arrange
		current = { ...current, timesteps };
		held = { objective: timesteps.map(() => 5) };
		const { user, dialog } = await openDialog();
		expect(dialog.getByText(differ)).toBeInTheDocument();

		// Act
		await user.click(dialog.getByRole("button", { name: "Weight by spacing" }));

		// Assert
		await waitFor(() => expect(written).toHaveLength(1));
		expect(written[0]?.body.weightings).toEqual({ objective: hours });
	},
);

test("the weightings are listed Objective, Stores, Generators, then any other in the order read", async () => {
	// Arrange
	held = {
		extra_b: [1, 1, 1, 1],
		objective: [3, 3, 3, 3],
		generators: [3, 3, 3, 3],
		stores: [3, 3, 3, 3],
		extra_a: [1, 1, 1, 1],
	};

	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(
		dialog.getAllByRole("textbox").map((each) => each.getAttribute("id")),
	).toEqual([
		"weighting-objective",
		"weighting-stores",
		"weighting-generators",
		"weighting-extra_b",
		"weighting-extra_a",
	]);
});

test("a saved write closes the dialog without waiting for the reads it refreshes", async () => {
	// Arrange
	let saved = false;
	server.use(
		getListNetworkVersionsMockHandler(async () => {
			if (saved) await delay("infinite");
			return { items: [...versions].reverse() };
		}),
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			saved = true;
			return version("v3", 3);
		}),
	);
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "2");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit snapshot weightings" }),
		).not.toBeInTheDocument(),
	);
});

test("reopening at once after a save opens on the saved weightings and their version", async () => {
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
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "2");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));
	await waitFor(() => expect(written).toHaveLength(1));
	setTimeout(release, 100);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit snapshot weightings" }),
		).not.toBeInTheDocument(),
	);
	await user.click(
		await (await facts()).findByRole("button", { name: /^Weightings/ }),
	);
	const reopened = within(
		await screen.findByRole("dialog", { name: "Edit snapshot weightings" }),
	);

	// Assert
	expect(await reopened.findByLabelText("Objective")).toHaveValue("2");

	// Act
	const stores = reopened.getByLabelText("Stores");
	await user.clear(stores);
	await user.type(stores, "1");
	await user.click(reopened.getByRole("button", { name: "Set weightings" }));

	// Assert
	await waitFor(() => expect(written).toHaveLength(2));
	expect(written[1]?.ifMatch).toBe('"v3"');
});

test("a saved write reads the weightings and the network again, and not the runs or the projects", async () => {
	// Arrange
	let runsReads = 0;
	let projectsReads = 0;
	server.use(
		getListRunsMockHandler(() => {
			runsReads += 1;
			return page([]);
		}),
		getListProjectsMockHandler(() => {
			projectsReads += 1;
			return page([]);
		}),
	);
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "2");
	const runsBefore = runsReads;
	const projectsBefore = projectsReads;
	const weightingsBefore = weightingsReads.length;
	const networkBefore = networkReads;

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	await waitFor(() =>
		expect(weightingsReads.length).toBeGreaterThan(weightingsBefore),
	);
	await waitFor(() => expect(networkReads).toBeGreaterThan(networkBefore));
	expect(runsReads).toBe(runsBefore);
	expect(projectsReads).toBe(projectsBefore);
});

test("a spacing refusal clears once a field changes", async () => {
	// Arrange
	current = { ...current, timesteps: ["peak", "off-peak"] };
	held = { objective: [1, 1] };
	const { user, dialog } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "Weight by spacing" }));
	await dialog.findByRole("alert");

	// Act
	await user.clear(dialog.getByLabelText("Objective"));
	await user.type(dialog.getByLabelText("Objective"), "2");

	// Assert
	expect(dialog.queryByRole("alert")).toBeNull();
});

test.each([
	["a 412", 412, "/problems/precondition-failed"],
	["a version conflict", 409, "/problems/version-conflict"],
])(
	"%s shows Reload, which reads the network and its weightings again and sends their version next",
	async (_, status, type) => {
		// Arrange
		let refused = false;
		server.use(
			getWriteNetworkSnapshotWeightingsMockHandler(async ({ request }) => {
				if (!refused) {
					refused = true;
					current = { ...current, version_id: "v9" };
					held = { ...held, objective: [5, 5, 5, 5] };
					throw problem(status, type, "Changed.");
				}
				const body = (await request.json()) as SnapshotWeightings;
				written.push({ body, ifMatch: request.headers.get("If-Match") });
				return version("v10", 10);
			}),
		);
		const { user, dialog } = await openDialog();
		const objective = dialog.getByLabelText("Objective");
		await user.clear(objective);
		await user.type(objective, "2");
		await user.click(dialog.getByRole("button", { name: "Set weightings" }));
		const alert = await dialog.findByRole("alert");
		expect(alert).toHaveTextContent("zonal changed since you opened it.");
		const reads = networkReads;

		// Act
		await user.click(within(alert).getByRole("button", { name: "Reload" }));

		// Assert
		await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
		expect(networkReads).toBeGreaterThan(reads);
		expect(weightingsReads.at(-1)?.version).toBe("v9");
		expect(dialog.getByLabelText("Objective")).toHaveValue("5");
		await user.clear(dialog.getByLabelText("Objective"));
		await user.type(dialog.getByLabelText("Objective"), "2");
		await user.click(dialog.getByRole("button", { name: "Set weightings" }));
		await waitFor(() => expect(written).toHaveLength(1));
		expect(written[0]?.ifMatch).toBe('"v9"');
	},
);

test("Reload then Cancel leaves the side panel on the version Reload read", async () => {
	// Arrange
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			current = { ...current, version_id: "v9" };
			versions = [...versions, version("v9", 9)];
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "2");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));
	const alert = await dialog.findByRole("alert");

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));
	await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
	await user.click(dialog.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit snapshot weightings" }),
		).not.toBeInTheDocument(),
	);
	const list = await facts();
	await waitFor(() =>
		expect(list.getByRole("link", { name: /^Version/ })).toHaveTextContent(
			"v9",
		),
	);
});

test("Weight by spacing refused as stale shows Reload", async () => {
	// Arrange
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("button", { name: "Weight by spacing" }));

	// Assert
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent("zonal changed since you opened it.");
	expect(
		within(alert).getByRole("button", { name: "Reload" }),
	).toBeInTheDocument();
});

test("a spacing refusal after a 412 keeps the stale notice and Reload", async () => {
	// Arrange
	current = { ...current, timesteps: ["peak", "off-peak"] };
	held = { objective: [1, 1] };
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();
	await user.clear(dialog.getByLabelText("Objective"));
	await user.type(dialog.getByLabelText("Objective"), "2");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));
	await dialog.findByText("zonal changed since you opened it.");

	// Act
	await user.click(dialog.getByRole("button", { name: "Weight by spacing" }));

	// Assert
	expect(
		await dialog.findByText(
			"The snapshots must be dates and times to set weightings from their spacing.",
		),
	).toBeInTheDocument();
	expect(
		dialog.getByText("zonal changed since you opened it."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Reload" })).toBeInTheDocument();
});

test("weightings of 0 differ from a spacing of 1 millisecond", async () => {
	// Arrange
	current = {
		...current,
		timesteps: ["2019-01-01T00:00:00.000", "2019-01-01T00:00:00.001"],
	};
	held = { objective: [0, 0] };

	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(
		dialog.getByText(/^Weightings differ from the spacing/),
	).toBeInTheDocument();
	expect(
		dialog.getByRole("button", { name: "Weight by spacing" }),
	).toBeEnabled();
});

test("a network gone when Reload reads its weightings draws Not found", async () => {
	// Arrange
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			current = { ...current, version_id: "v9" };
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
		getGetNetworkSnapshotWeightingsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v9")
				throw problem(404, "/problems/network-not-found", "No such network.");
			return { version_id: version ?? "v2", weightings: held };
		}),
	);
	const { user, dialog } = await openDialog();
	await user.clear(dialog.getByLabelText("Objective"));
	await user.type(dialog.getByLabelText("Objective"), "2");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));
	const alert = await dialog.findByRole("alert");

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("a retry that fails after a 412 keeps the stale notice and Reload beside its detail", async () => {
	// Arrange
	let tries = 0;
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			tries += 1;
			throw tries === 1
				? problem(412, "/problems/precondition-failed", "Changed.")
				: problem(503, "/problems/storage-unavailable", "Storage is down.");
		}),
	);
	const { user, dialog } = await openDialog();
	await user.clear(dialog.getByLabelText("Objective"));
	await user.type(dialog.getByLabelText("Objective"), "2");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));
	await dialog.findByRole("button", { name: "Reload" });

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	const alert = await dialog.findByRole("alert");
	await waitFor(() => expect(alert).toHaveTextContent("Storage is down."));
	expect(alert).toHaveTextContent("zonal changed since you opened it.");
	expect(
		within(alert).getByRole("button", { name: "Reload" }),
	).toBeInTheDocument();
});

test("Reload is off while a Reload runs", async () => {
	// Arrange
	let reloading = false;
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
		getGetNetworkMockHandler(async () => {
			if (reloading) await delay("infinite");
			return current;
		}),
	);
	const { user, dialog } = await openDialog();
	await user.clear(dialog.getByLabelText("Objective"));
	await user.type(dialog.getByLabelText("Objective"), "2");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));
	const reload = await dialog.findByRole("button", { name: "Reload" });
	reloading = true;

	// Act
	await user.click(reload);

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Reload" })).toBeDisabled(),
	);
});

test("Reload is off while a retried write runs, and the writes are off while Reload runs", async () => {
	// Arrange
	let tries = 0;
	let release = () => {};
	const writing = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(async () => {
			tries += 1;
			if (tries > 1) await writing;
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
	);
	const { user, dialog } = await openDialog();
	await user.clear(dialog.getByLabelText("Objective"));
	await user.type(dialog.getByLabelText("Objective"), "2");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));
	const reload = await dialog.findByRole("button", { name: "Reload" });

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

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
	expect(dialog.getByRole("button", { name: "Set weightings" })).toBeDisabled();
	expect(
		dialog.getByRole("button", { name: "Weight by spacing" }),
	).toBeDisabled();
});

test("the fields are read-only while a write runs, and editable again once it fails", async () => {
	// Arrange
	let release = () => {};
	const writing = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(async () => {
			await writing;
			throw problem(503, "/problems/storage-unavailable", "Storage is down.");
		}),
	);
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "2");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	await waitFor(() => expect(objective).toHaveAttribute("readonly"));

	// Act
	release();

	// Assert
	await dialog.findByText("Storage is down.");
	expect(objective).not.toHaveAttribute("readonly");
});

test("a refusal whose messages are at no field shows them in the banner, not its detail", async () => {
	// Arrange
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			throw problem(
				422,
				"/problems/invalid-snapshot-weightings",
				"A weighting cannot be used.",
				[{ location: "line_loss", message: "Not a weighting here." }],
			);
		}),
	);
	const { user, dialog } = await openDialog();
	await user.clear(dialog.getByLabelText("Objective"));
	await user.type(dialog.getByLabelText("Objective"), "9");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent("Not a weighting here.");
	expect(alert).not.toHaveTextContent("A weighting cannot be used.");
});

test("a field refused twice shows its first message, and a message at no field goes to the banner", async () => {
	// Arrange
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			throw problem(
				422,
				"/problems/invalid-snapshot-weightings",
				"A weighting cannot be used.",
				[
					{ location: "objective[1]", message: "First." },
					{ location: "objective[2]", message: "Second." },
					{ location: "line_loss", message: "Not a weighting here." },
				],
			);
		}),
	);
	const { user, dialog } = await openDialog();
	await user.clear(dialog.getByLabelText("Objective"));
	await user.type(dialog.getByLabelText("Objective"), "9");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	expect(await dialog.findByText("First.")).toBeInTheDocument();
	expect(dialog.queryByText("Second.")).toBeNull();
	expect(dialog.getByText("Not a weighting here.")).toBeInTheDocument();
});

test("a project gone when the dialog opens draws Not found", async () => {
	// Arrange
	server.use(
		getGetNetworkSnapshotWeightingsMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v2")
				throw problem(404, "/problems/project-not-found", "No such project.");
			return { version_id: "v2", weightings: held };
		}),
	);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await user.click(
		await (await facts()).findByRole("button", { name: /^Weightings/ }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("a project gone when Reload reads its weightings draws Not found", async () => {
	// Arrange
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			current = { ...current, version_id: "v9" };
			throw problem(412, "/problems/precondition-failed", "Changed.");
		}),
		getGetNetworkSnapshotWeightingsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v9")
				throw problem(404, "/problems/project-not-found", "No such project.");
			return { version_id: version ?? "v2", weightings: held };
		}),
	);
	const { user, dialog } = await openDialog();
	await user.clear(dialog.getByLabelText("Objective"));
	await user.type(dialog.getByLabelText("Objective"), "2");
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));
	const alert = await dialog.findByRole("alert");

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("a weighting refused at a snapshot shows its message under the field", async () => {
	// Arrange
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			throw problem(
				422,
				"/problems/invalid-snapshot-weightings",
				"A weighting cannot be used.",
				[{ location: "objective[2]", message: "Too large for this model." }],
			);
		}),
	);
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "9");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	expect(
		await dialog.findByText("Too large for this model."),
	).toBeInTheDocument();
	expect(dialog.getByLabelText("Objective")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(dialog.queryByText("A weighting cannot be used.")).toBeNull();
});

test("any other refusal shows the problem's detail and keeps the dialog open", async () => {
	// Arrange
	server.use(
		getWriteNetworkSnapshotWeightingsMockHandler(() => {
			throw problem(503, "/problems/storage-unavailable", "Storage is down.");
		}),
	);
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "2");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent("Storage is down.");
	expect(within(alert).queryByRole("button", { name: "Reload" })).toBeNull();
	expect(dialog.getByLabelText("Objective")).toHaveValue("2");
});

test("a version retired before its weightings are read shows Reload", async () => {
	// Arrange
	server.use(
		getGetNetworkSnapshotWeightingsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			weightingsReads.push({ version });
			if (version === "v2")
				throw problem(404, "/problems/version-not-found", "No such version.");
			return { version_id: current.version_id ?? "v2", weightings: held };
		}),
	);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: NETWORK });
	await user.click(
		await (await facts()).findByRole("button", { name: /^Weightings/ }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Edit snapshot weightings" }),
	);
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent("zonal changed since you opened it.");
	current = { ...current, version_id: "v4" };

	// Act
	await user.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
	expect(dialog.getByLabelText("Objective")).toHaveValue("3");
	expect(weightingsReads.at(-1)?.version).toBe("v4");
});

test("the form keeps what it opened on when the weightings are read again", async () => {
	// Arrange
	const { dialog, queryClient } = await openDialog();
	held = { ...held, objective: [7, 7, 7, 7] };

	// Act
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(dialog.getByLabelText("Objective")).toHaveValue("3");
	expect(dialog.getByRole("button", { name: "Set weightings" })).toBeDisabled();
});

test("an earlier version's Weightings row opens nothing", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v1`,
	});

	// Assert
	const list = await facts();
	await waitFor(() =>
		expect(list.getByText(/^Weightings/)).toBeInTheDocument(),
	);
	expect(list.queryByRole("button", { name: /^Weightings/ })).toBeNull();
});

test("setting weightings sends network_edited for the weightings", async () => {
	// Arrange
	const track = startUserpilot();
	const { user, dialog } = await openDialog();
	const objective = dialog.getByLabelText("Objective");
	await user.clear(objective);
	await user.type(objective, "2.5");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set weightings" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	expect(track).toHaveBeenCalledWith("network_edited", { what: "weightings" });
});
