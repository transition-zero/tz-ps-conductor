import type {
	ComponentBody,
	FieldDescription,
	NetworkSeriesIndexSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesIndexQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { axisFingerprint } from "@/features/drafts/series-draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateSeries,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { withCells } from "@/features/series/cell-edits";
import { arrange, field, NETWORK } from "@/test/components";
import {
	holdIndexedDbWrites,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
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

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
	field("p_min_pu", {
		group: "operation",
		unit: "p.u.",
		default: 0,
		series: "optional",
		rank: 4,
	}),
	field("p_set", { unit: "MW", default: 0, series: "optional", rank: 5 }),
	field("p_aux", { unit: null, default: 0, series: "optional", rank: 6 }),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const GENERATORS = [
	generator("Z1 gas", { bus: "Z1", p_nom: 1600 }),
	generator("Z2 wind", { bus: "Z2", p_nom: 900 }),
	generator("Z3 solar", { bus: "Z3", p_nom: 300 }),
];

const HOURLY = [
	"2030-01-01 00:00",
	"2030-01-01 01:00",
	"2030-01-01 02:00",
	"2030-01-01 03:00",
	"2030-01-01 04:00",
	"2030-01-01 05:00",
	"2030-01-01 06:00",
];

const THREE_HOURLY_2019 = [
	"2019-01-01 00:00",
	"2019-01-01 03:00",
	"2019-01-01 06:00",
];

const KEY = draftKey("gb", "zonal");

const ZONAL_VALUES: Record<string, Record<string, number[]>> = {
	p_min_pu: { "Z1 gas": [0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3] },
	p_max_pu: {
		"Z1 gas": [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7],
		"Z2 wind": [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
	},
	p_set: { "Z1 gas": [10, 10, 10, 10, 10, 10, 10] },
	p_aux: { "Z1 gas": [1, 1, 1, 1, 1, 1, 1] },
	p_aux2: { "Z1 gas": [2, 2, 2, 2, 2, 2, 2] },
	p_ghost: { "Z1 gas": [3, 3, 3, 3, 3, 3, 3] },
};

let networkReads = 0;
let iberiaHolds: Record<string, Record<string, number[]>> = {};

const IBERIA = getGetNetworkResponseMock({
	project: "gb",
	name: "iberia",
	framework: "pypsa-2",
	timesteps: THREE_HOURLY_2019,
});

const indexOf = (
	values: Record<string, Record<string, number[]>>,
): NetworkSeriesIndexSeries => ({
	generators: Object.fromEntries(
		Object.entries(values).map(([attribute, components]) => [
			attribute,
			Object.fromEntries(
				Object.entries(components).map(([name, held]) => [name, held.length]),
			),
		]),
	),
});

beforeEach(() => {
	localStorage.clear();
	iberiaHolds = { p_max_pu: { "Iberia wind": [0, 3, 6] } };
	arrange({
		fields: { generators: FIELDS },
		families: {
			generators: [
				{
					name: "p_aux",
					base: "p_aux",
					input: true,
					pattern: "^p_aux[2-9]$",
					members: "p_aux2, p_aux3, …",
					references: null,
				},
			],
		},
		rows: { generators: GENERATORS },
		series: indexOf(ZONAL_VALUES),
		timesteps: HOURLY,
	});
	server.use(
		http.get("*/projects/gb/networks/iberia", () => {
			networkReads += 1;
			return HttpResponse.json(IBERIA);
		}),
		getListNetworksMockHandler({ items: [IBERIA] }),
		getGetNetworkSeriesIndexMockHandler(({ params }) => ({
			version_id: params.name === "iberia" ? "iberia-v2" : "v7",
			series:
				params.name === "iberia" ? indexOf(iberiaHolds) : indexOf(ZONAL_VALUES),
		})),
		getGetNetworkSeriesMockHandler(({ params, request }) => {
			const asked = new URL(request.url).searchParams;
			const attribute = asked.get("attribute") ?? "";
			const component = asked.get("component") ?? "";
			const iberia = params.name === "iberia";
			const held = (iberia ? iberiaHolds : ZONAL_VALUES)[attribute]?.[
				component
			];
			return {
				version_id: iberia ? "iberia-v2" : "v7",
				timesteps: iberia ? THREE_HOURLY_2019 : HOURLY,
				series: { generators: { [attribute]: { [component]: held ?? [] } } },
			};
		}),
	);
});

async function openPanel(name = "Z2 wind") {
	const user = userEvent.setup();
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await user.click(
		within(screen.getByTestId(gridTestId.cell(name, "p_max_pu"))).getByRole(
			"button",
			{ name: /Series · [\d,]+ steps$|Add series/ },
		),
	);
	const panel = await screen.findByRole("region", { name });
	return { user, panel, queryClient };
}

async function openDialogWithoutSource() {
	const opened = await openPanel();
	await within(opened.panel).findByRole("grid");
	await opened.user.click(
		within(opened.panel).getByRole("button", { name: "Copy from…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Copy from another series",
	});
	return { ...opened, dialog: within(dialog), element: dialog };
}

async function openDialog() {
	const opened = await openPanel();
	await within(opened.panel).findByRole("grid");
	await opened.user.click(
		within(opened.panel).getByRole("button", { name: "Copy from…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Copy from another series",
	});
	await within(dialog).findByText(/^Source ·/);
	await waitFor(() =>
		expect(
			within(dialog).getByRole("button", { name: "Copy into the draft" }),
		).toBeEnabled(),
	);
	return { ...opened, dialog: within(dialog), element: dialog };
}

const meanOf = (panel: HTMLElement) =>
	within(panel).getByText("Mean").nextElementSibling;

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| {
				values?: Record<string, Record<string, Record<string, Float64Array>>>;
		  }
		| undefined;
}

const copied = (
	record: Awaited<ReturnType<typeof stored>>,
	attribute = "p_max_pu",
) => Array.from(record?.values?.generators?.[attribute]?.["Z2 wind"] ?? []);

test("the same attribute is offered first, and Any attribute opens up the others", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	expect(dialog.getByRole("combobox", { name: "Component" })).toHaveTextContent(
		"Z1 gas",
	);
	await user.click(dialog.getByRole("checkbox", { name: "Any attribute" }));
	const attribute = dialog.getByRole("combobox", { name: "Attribute" });
	await user.click(attribute);

	// Assert
	expect(attribute).toHaveTextContent("p_max_pu");
	expect(
		(await screen.findAllByRole("option")).map((each) => each.textContent),
	).toEqual(["p_max_pu", "p_min_pu", "p_set", "p_aux", "p_aux2", "p_ghost"]);
});

test("the tiles under Source are the source's own, whatever the fit makes of it", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Network" }));
	await user.click(await screen.findByRole("option", { name: /^iberia/ }));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});

	// Assert
	const tiles = within(dialog.getByText("Length").closest("dl") as HTMLElement);
	expect(tiles.getAllByRole("term").map((each) => each.textContent)).toEqual([
		"Length",
		"Mean",
		"Min",
		"Max",
		"NaN / ±∞",
	]);
	expect(dialog.getByText("Length").nextElementSibling).toHaveTextContent("3");
	expect(dialog.getByText("Max").nextElementSibling).toHaveTextContent("6");
});

test("the fitted preview has no time window control, so the dialog keeps its footer in view", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Network" }));
	await user.click(await screen.findByRole("option", { name: /^iberia/ }));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});

	// Assert
	expect(dialog.queryByRole("button", { name: /^Time window/ })).toBeNull();
});

test("a source in another unit says so before it is copied", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("checkbox", { name: "Any attribute" }));
	await user.click(dialog.getByRole("combobox", { name: "Attribute" }));
	await user.click(await screen.findByRole("option", { name: "p_set" }));

	// Assert
	expect(await dialog.findByText("MW into p.u.")).toBeVisible();
});

test("a source with no unit says so in a whole message", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("checkbox", { name: "Any attribute" }));
	await user.click(dialog.getByRole("combobox", { name: "Attribute" }));
	await user.click(await screen.findByRole("option", { name: "p_aux" }));

	// Assert
	expect(await dialog.findByText("No unit into p.u.")).toBeVisible();
});

test("Copy stays off until the source field is read, and Try again reads it again", async () => {
	// Arrange
	let down = true;
	server.use(
		http.get("*/frameworks/pypsa-2/component-types/generators", () =>
			down
				? HttpResponse.json(
						{
							type: "/problems/unavailable",
							title: "Unavailable",
							status: 503,
							detail: "The framework is not answering.",
						},
						{
							status: 503,
							headers: { "content-type": "application/problem+json" },
						},
					)
				: undefined,
		),
	);
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Network" }));
	await user.click(await screen.findByRole("option", { name: /^iberia/ }));
	const retry = await dialog.findByRole("button", { name: "Try again" });
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"The framework is not answering.",
	);
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});

	// Assert
	expect(
		dialog.getByRole("button", { name: "Copy into the draft" }),
	).toBeDisabled();

	// Act
	down = false;
	const reads = networkReads;
	await user.click(retry);

	// Assert
	await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Copy into the draft" }),
		).toBeEnabled(),
	);
	expect(networkReads).toBe(reads);
});

test("a failed refresh of the cached series list takes Copy away, not just the picker", async () => {
	// Arrange
	let failing = false;
	server.use(
		http.get("*/projects/gb/networks/zonal/series:index", () =>
			failing ? down("The series list is not answering.") : undefined,
		),
	);
	const { dialog, queryClient } = await openDialog();

	// Act
	failing = true;
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkSeriesIndexQueryKey("gb", "zonal", {
				version: "v7",
			}),
		}),
	);

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The series list is not answering.",
	);
	expect(dialog.queryByRole("combobox", { name: "Component" })).toBeNull();
	expect(
		dialog.getByRole("button", { name: "Copy into the draft" }),
	).toBeDisabled();
});

test("a failed refresh of the source series takes its fit and Copy away, and a failure with no body names the read", async () => {
	// Arrange
	let failing = false;
	server.use(
		http.get("*/projects/gb/networks/iberia/series", () =>
			failing ? new HttpResponse(null, { status: 500 }) : undefined,
		),
	);
	const { user, dialog, queryClient } = await openDialog();
	await user.click(dialog.getByRole("combobox", { name: "Network" }));
	await user.click(await screen.findByRole("option", { name: /^iberia/ }));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});

	// Act
	failing = true;
	await act(async () =>
		Promise.allSettled(
			queryClient
				.getQueryCache()
				.findAll({
					predicate: (query) =>
						query.queryKey.at(-1) === "whole" &&
						String(query.queryKey[0]).includes("/iberia/"),
				})
				.map((query) => query.fetch()),
		),
	);

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Could not read the series.",
	);
	expect(
		dialog.queryByRole("heading", { name: "Fit to the network's timesteps" }),
	).toBeNull();
	expect(
		dialog.getByRole("button", { name: "Copy into the draft" }),
	).toBeDisabled();
});

test("a failed refresh of the source network takes its field and Copy away", async () => {
	// Arrange
	let failing = false;
	server.use(
		http.get("*/projects/gb/networks/iberia", () =>
			failing ? down("The network is not answering.") : undefined,
		),
	);
	const { user, dialog, queryClient } = await openDialog();
	await user.click(dialog.getByRole("combobox", { name: "Network" }));
	await user.click(await screen.findByRole("option", { name: /^iberia/ }));
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Copy into the draft" }),
		).toBeEnabled(),
	);

	// Act
	failing = true;
	await act(async () =>
		Promise.allSettled(
			queryClient
				.getQueryCache()
				.findAll({
					predicate: (query) =>
						query.queryKey[0] === "/projects/gb/networks/iberia",
				})
				.map((query) => query.fetch()),
		),
	);

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The network is not answering.",
	);
	expect(
		dialog.getByRole("button", { name: "Copy into the draft" }),
	).toBeDisabled();
});

test("the dialog names the component as the draft does after a rename, and the types as the board does", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z2 wind",
				patch: { name: "Z2 renamed" },
				before: { name: "Z2 wind" },
			},
		],
		series: {},
	});
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await user.click(
		await within(
			await screen.findByTestId(gridTestId.cell("Z2 wind", "p_max_pu")),
		).findByRole("button", { name: /Series · [\d,]+ steps$/ }),
	);
	const panel = await screen.findByRole("region", { name: "Z2 renamed" });
	await within(panel).findByRole("grid");

	// Act
	await user.click(within(panel).getByRole("button", { name: "Copy from…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);
	await dialog.findByText(/^Source ·/);

	// Assert
	expect(dialog.getByText("Z2 renamed")).toBeVisible();
	expect(
		dialog.getByRole("combobox", { name: "Component type" }),
	).toHaveTextContent("Generators");
});

test("a port-family source is read through its family, so its unit is checked", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("checkbox", { name: "Any attribute" }));
	await user.click(dialog.getByRole("combobox", { name: "Attribute" }));
	await user.click(await screen.findByRole("option", { name: "p_aux2" }));

	// Assert
	expect(await dialog.findByText("No unit into p.u.")).toBeVisible();
	expect(
		dialog.getByRole("button", { name: "Copy into the draft" }),
	).toBeEnabled();
});

test("a source field the type does not describe cannot be copied", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("checkbox", { name: "Any attribute" }));
	await user.click(dialog.getByRole("combobox", { name: "Attribute" }));
	await user.click(await screen.findByRole("option", { name: "p_ghost" }));

	// Assert
	expect(
		await dialog.findByText("Could not read the unit of p_ghost."),
	).toBeVisible();
	expect(
		dialog.getByRole("button", { name: "Copy into the draft" }),
	).toBeDisabled();
});

const down = (detail: string) =>
	HttpResponse.json(
		{
			type: "/problems/unavailable",
			title: "Unavailable",
			status: 503,
			detail,
		},
		{ status: 503, headers: { "content-type": "application/problem+json" } },
	);

test("a source network whose series list cannot be read says why, and Try again reads it again", async () => {
	// Arrange
	let failing = true;
	server.use(
		http.get("*/projects/gb/networks/iberia/series:index", () =>
			failing ? down("The series list is not answering.") : undefined,
		),
	);
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Network" }));
	await user.click(await screen.findByRole("option", { name: /^iberia/ }));
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent("The series list is not answering.");
	failing = false;
	await user.click(within(alert).getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() => expect(alert).not.toBeInTheDocument());
	expect(
		await dialog.findByRole("combobox", { name: "Component" }),
	).toHaveTextContent("Iberia wind");
});

test("a project whose network list cannot be read says why, and Try again offers the other networks", async () => {
	// Arrange
	let failing = true;
	server.use(
		http.get("*/projects/gb/networks", () =>
			failing ? down("The network list is not answering.") : undefined,
		),
	);
	const { user, dialog } = await openDialog();

	// Act
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent("The network list is not answering.");
	failing = false;
	await user.click(within(alert).getByRole("button", { name: "Try again" }));
	await waitFor(() => expect(alert).not.toBeInTheDocument());
	await user.click(dialog.getByRole("combobox", { name: "Network" }));

	// Assert
	expect(await screen.findByRole("option", { name: /^iberia/ })).toBeVisible();
});

test("a source series that cannot be read says why, and Try again reads it again", async () => {
	// Arrange
	let failing = false;
	server.use(
		http.get("*/projects/gb/networks/zonal/series", ({ request }) =>
			failing && new URL(request.url).searchParams.get("component") === "Z1 gas"
				? down("The series is not answering.")
				: undefined,
		),
	);
	const opened = await openPanel();
	await within(opened.panel).findByRole("grid");
	failing = true;
	await opened.user.click(
		within(opened.panel).getByRole("button", { name: "Copy from…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);

	// Act
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent("The series is not answering.");
	failing = false;
	await opened.user.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(() => expect(alert).not.toBeInTheDocument());
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Copy into the draft" }),
		).toBeEnabled(),
	);
});

test("this network's source is read as the draft shows it, edits included", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "0.9" } } } },
	});
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Copy/ })).toBeNull(),
	);
	expect(copied(await stored())).toEqual([0.9, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]);
});

test("a series only the draft holds is offered as a source", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { "Z3 solar": new Float64Array(7).fill(5) } },
		},
		seriesBaseAxis: axisFingerprint(HOURLY),
	});
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Component" }));
	await user.click(await screen.findByRole("option", { name: "Z3 solar" }));
	await waitFor(() =>
		expect(dialog.getByText("Mean").nextElementSibling).toHaveTextContent("5"),
	);
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Copy/ })).toBeNull(),
	);
	expect(copied(await stored())).toEqual([5, 5, 5, 5, 5, 5, 5]);
});

test("a series the draft removed is not offered as a source", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "Z1 gas": true } } },
	});

	// Act
	const { dialog } = await openDialogWithoutSource();

	// Assert
	expect(
		await dialog.findByText("zonal holds no other p_max_pu series."),
	).toBeVisible();
});

test("a series whose component the draft deletes is not offered as a source, though the draft changes no series", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "Z1 gas",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});

	// Act
	const { dialog } = await openDialogWithoutSource();

	// Assert
	expect(
		await dialog.findByText("zonal holds no other p_max_pu series."),
	).toBeVisible();
});

test("the series being copied into is not offered as its own source", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Component" }));

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((each) => each.textContent),
	).toEqual(["Z1 gas"]);
});

test("a copy goes into the draft, and the panel shows it", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();

	// Act
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Copy/ })).toBeNull(),
	);
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.4"));
	await waitFor(() =>
		expect(
			within(panel).getByRole("button", { name: "Copy from…" }),
		).toHaveFocus(),
	);
	expect(copied(await stored())).toEqual(ZONAL_VALUES.p_max_pu?.["Z1 gas"]);
});

const seriesEdits = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "series_edited");

test("a copy stored in the draft sends series_edited with the cells it wrote", async () => {
	// Arrange
	const track = startUserpilot();
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Copy/ })).toBeNull(),
	);
	expect(seriesEdits(track)).toEqual([
		[
			"series_edited",
			{
				via: "copy_from_component",
				component_type: "generators",
				attribute: "p_max_pu",
				cells: HOURLY.length,
			},
		],
	]);
});

test("Add series sends series_edited as an add of a whole series", async () => {
	// Arrange
	const track = startUserpilot();

	// Act
	const { panel } = await openPanel("Z3 solar");

	// Assert
	await within(panel).findByRole("grid");
	await waitFor(() =>
		expect(seriesEdits(track)).toEqual([
			[
				"series_edited",
				{
					via: "add",
					component_type: "generators",
					attribute: "p_max_pu",
					cells: HOURLY.length,
				},
			],
		]),
	);
});

test("another attribute of the component can be copied in", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	await user.click(dialog.getByRole("checkbox", { name: "Any attribute" }));
	await user.click(dialog.getByRole("combobox", { name: "Attribute" }));
	await user.click(await screen.findByRole("option", { name: "p_min_pu" }));
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Copy into the draft" }),
		).toBeEnabled(),
	);

	// Act
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));

	// Assert
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.3"));
});

test("Undo takes the whole copy back", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.4"));

	// Act
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);

	// Assert
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.5"));
});

test("a network on another axis says how it differs, and its series is fitted to this one", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Network" }));
	const option = await screen.findByRole("option", { name: /^iberia/ });
	expect(option).toHaveTextContent("3 timesteps, not 7");
	await user.click(option);
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Copy into the draft" }),
		).toBeEnabled(),
	);
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Copy/ })).toBeNull(),
	);
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("3"));
	expect(copied(await stored())).toEqual([0, 1, 2, 3, 4, 5, 6]);
});

test("a network holding no series of the attribute says so and leaves Copy off", async () => {
	// Arrange
	iberiaHolds = {};
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Network" }));
	await user.click(await screen.findByRole("option", { name: /^iberia/ }));

	// Assert
	expect(
		await dialog.findByText("iberia holds no p_max_pu series."),
	).toBeVisible();
	expect(
		dialog.getByRole("button", { name: "Copy into the draft" }),
	).toBeDisabled();
});

test("a copy the draft does not store keeps the dialog open and says so", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	refuseIndexedDbWrites();

	// Act
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The copy was not saved to your draft.",
	);
});

test("Copy is off while its write is pending, so two clicks make one edit", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	const release = holdIndexedDbWrites();

	// Act
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));

	// Assert
	expect(
		dialog.getByRole("button", { name: "Copy into the draft" }),
	).toBeDisabled();
	release();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Copy/ })).toBeNull(),
	);
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.5"));
});

test("a refused copy leaves the Undo of an edit made after it on another series, which takes only that edit back", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	const release = holdIndexedDbWrites();
	const recover = refuseIndexedDbWrites();
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));
	act(() => {
		useDraftUndo
			.getState()
			.undoable("gb", "zonal", () =>
				updateSeries(
					"gb",
					"zonal",
					"v7",
					{ type: "generators", attribute: "p_max_pu", component: "Z1 gas" },
					(part, at) =>
						withCells(part, at, { "0": "0.9" }, axisFingerprint(HOURLY)),
				),
			);
	});

	// Act
	release();
	await dialog.findByRole("alert");
	recover();
	await user.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.5"));
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);

	// Assert
	await act(async () => draftsSettled());
	expect(await stored()).toBeUndefined();
});

test("Add series starts a series at once, and Copy from… in its panel copies in", async () => {
	// Arrange
	const { user, panel } = await openPanel("Z3 solar");
	await within(panel).findByRole("grid");
	await user.click(within(panel).getByRole("button", { name: "Copy from…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);
	await dialog.findByText(/^Source ·/);
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Copy into the draft" }),
		).toBeEnabled(),
	);

	// Act
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Copy/ })).toBeNull(),
	);
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.4"));
});

test("Copy from… is off while the draft is on another time axis", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } } },
		seriesBaseAxis: axisFingerprint(["a", "b"]),
	});

	// Act
	const { panel } = await openPanel();

	// Assert
	expect(
		within(panel).getByRole("button", { name: "Copy from…" }),
	).toBeDisabled();
});

test("after a refused copy, a cell edit to the series and an unrelated edit are not taken back together", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	const release = holdIndexedDbWrites();
	const recover = refuseIndexedDbWrites();
	await user.click(dialog.getByRole("button", { name: "Copy into the draft" }));
	const edit = (component: string, index: string, text: string) =>
		act(() => {
			useDraftUndo
				.getState()
				.undoable("gb", "zonal", () =>
					updateSeries(
						"gb",
						"zonal",
						"v7",
						{ type: "generators", attribute: "p_max_pu", component },
						(part, at) =>
							withCells(part, at, { [index]: text }, axisFingerprint(HOURLY)),
					),
				);
		});
	edit("Z2 wind", "0", "0.9");
	edit("Z1 gas", "0", "0.8");

	// Act
	release();
	await dialog.findByRole("alert");
	recover();
	await user.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.557"));

	// Assert
	await act(async () => draftsSettled());
	expect(
		screen.queryByRole("button", { name: "Undo last edit" }),
	).not.toBeInTheDocument();
	expect(meanOf(panel)).toHaveTextContent("0.557");
});

test("the dialog has no accessibility violations", async () => {
	// Arrange
	const { element } = await openDialog();

	// Act
	const results = await axe.run(element);

	// Assert
	expect(results.violations).toEqual([]);
});
