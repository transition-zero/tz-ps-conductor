import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	CellValues,
	Constraint,
	ConstraintCheckRequest,
	ConstraintResult,
	NetworkResults,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkConstraintsMockHandler,
	getGetNetworkResultsMockHandler,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storeInIndexedDb } from "@/test/indexed-db";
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

const PAGE = `${NETWORK}/components/custom_constraints`;

const downloads = captureDownloads();

const WIND: Constraint = {
	name: "wind_share",
	expression: 'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Load.p_set)',
};
const BATTERY: Constraint = {
	name: "battery_ratio",
	expression: "sum(Link.p_nom) == 2000",
};
const PER_ZONE: Constraint = {
	name: "gas_per_zone",
	expression: 'Generator[carrier="gas"].p_nom <= 2000',
};

const ZONES = ["Z1 gas", "Z2 gas", "Z3 gas", "Z4 gas", "Z5 gas", "Z6 gas"];

function byComponent(totals: number[]): CellValues {
	return {
		dimensions: ["components"],
		rows: totals.map((total, at) => ({
			component_type: "Generator",
			component: ZONES[at] ?? null,
			total,
			values: null,
		})),
	};
}

function byHour(values: (number | null)[], component: string | null = null) {
	return {
		component_type: component === null ? null : "Generator",
		component,
		total: values.reduce<number>((sum, value) => sum + (value ?? 0), 0),
		values,
	};
}

const SINGLE: ConstraintResult[] = [
	{ name: "wind_share", value: 214_380, slack: 0, dual: 18.3, binding: true },
	{ name: "battery_ratio", value: 1500, slack: 500, dual: 0, binding: false },
];

const CELLS: ConstraintResult = {
	name: "gas_per_zone",
	value: byComponent([2000, 2000, 1050, 2000, 900, 1200]),
	slack: byComponent([0, 0, 950, 0, 1100, 800]),
	dual: byComponent([-42.1, -17.8, 0, -3.2, 0, 0]),
	binding: byComponent([1, 1, 0, 1, 0, 0]),
};

function results(constraints: ConstraintResult[]): NetworkResults {
	return {
		version_id: "v7",
		objective: 1,
		snapshots: ["t1", "t2", "t3"],
		outputs: {},
		constraints,
		global_constraints: [],
	};
}

function solved(constraints: Constraint[], each: ConstraintResult[]) {
	arrange({
		supportsConstraints: true,
		constraints,
		resultsRunId: "r1",
		status: "succeeded",
		results: results(each),
	});
}

const RESULTS = [
	"result:value",
	"result:slack",
	"result:dual",
	"result:binding",
];

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

// What each results cell shows, without the words only a screen reader hears.
function figures(row: string) {
	return RESULTS.map((column) => {
		const shown = cell(row, column).cloneNode(true) as HTMLElement;
		for (const hidden of shown.querySelectorAll(".sr-only")) hidden.remove();
		return shown.textContent;
	});
}

function leafColumns() {
	return screen
		.getAllByRole("columnheader")
		.map((header) => header.getAttribute("col-id") ?? "")
		.filter(
			(id) =>
				!id.startsWith("group:") && !id.includes("ag-Grid-SelectionColumn"),
		);
}

// In the order the grid shows them, which a sort changes without moving the rows' DOM.
function shownRows() {
	const at = (row: Element) => Number(row.getAttribute("aria-rowindex"));
	return [
		...new Set(
			screen
				.queryAllByRole("gridcell")
				.filter((each) => each.getAttribute("col-id") === "name")
				.map((each) => each.closest("[role=row]"))
				.filter((row) => row !== null),
		),
	]
		.sort((a, b) => at(a) - at(b))
		.map((row) => row.getAttribute("row-id"));
}

async function open(path = PAGE, first = "wind_share") {
	await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(gridTestId.cell(first, "name"));
}

async function shown(row: string, values: (string | null)[]) {
	await waitFor(() => expect(figures(row)).toEqual(values));
}

const findBanner = async () => {
	const link = await screen.findByRole("link", { name: /^Open v\d+$/ });
	return link.closest("[role=status]") as HTMLElement;
};

test("a solved version shows each constraint's value, slack, dual and binding beside its expression", async () => {
	// Arrange
	solved([WIND, BATTERY], SINGLE);

	// Act
	await open();

	// Assert
	expect(leafColumns()).toEqual([
		"name",
		"expression",
		...RESULTS,
		"description",
	]);
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	expect(figures("battery_ratio")).toEqual(["1,500", "500", "0", "No"]);
	expect(cell("wind_share", "result:value")).toHaveClass(
		"text-foreground-secondary",
	);
});

test("a constraint's results cells carry the output fill and its expression cell and headers do not", async () => {
	// Arrange
	solved([WIND, BATTERY], SINGLE);

	// Act
	await open();

	// Assert
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	for (const column of RESULTS) {
		expect(cell("wind_share", column)).toHaveClass("data-grid-output");
	}
	expect(cell("wind_share", "expression")).not.toHaveClass("data-grid-output");
	for (const header of screen.getAllByRole("columnheader")) {
		expect(header).not.toHaveClass("data-grid-output");
	}
});

test("a version no solve wrote shows its results columns empty without reading any", async () => {
	// Arrange
	const reads: URL[] = [];
	arrange({ supportsConstraints: true, constraints: [WIND] });
	server.use(
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.push(new URL(request.url));
			return results(SINGLE);
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("result:value"));
	expect(figures("wind_share")).toEqual(["—", "—", "—", "—"]);
	expect(reads).toEqual([]);
});

test("a version no solve wrote says which earlier version holds results, and opens it", async () => {
	// Arrange
	const version = (
		version_id: string,
		version_number: number,
		status: NetworkVersion["status"],
	): NetworkVersion => ({
		version_id,
		version_number,
		title: `Edit ${version_number}`,
		created_at: "2026-11-01T09:30:00Z",
		parent_version_id: null,
		status,
	});
	arrange({
		supportsConstraints: true,
		constraints: [WIND],
		resultsRunId: "r1",
		results: results(SINGLE),
		versionStatuses: { v6: "succeeded" },
		versions: [version("v6", 6, "succeeded"), version("v7", 7, "not_run")],
	});
	await open();
	const banner = await findBanner();
	expect(banner).toHaveTextContent(
		"Results are for v6, the last version with results. v7 has not been solved.",
	);

	// Act
	await userEvent.click(within(banner).getByRole("link", { name: "Open v6" }));

	// Assert
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
});

test("a solved version reads the results of its own version", async () => {
	// Arrange
	const reads: URL[] = [];
	solved([WIND], SINGLE);
	server.use(
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.push(new URL(request.url));
			return results(SINGLE);
		}),
	);

	// Act
	await open();

	// Assert
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	expect(reads.map((url) => url.searchParams.get("version"))).toEqual(["v7"]);
	expect(reads[0]?.searchParams.get("series")).toBe("false");
});

test("an earlier version shows the results of that version", async () => {
	// Arrange
	const reads: URL[] = [];
	solved([WIND], SINGLE);
	server.use(
		getGetNetworkResultsMockHandler(({ request }) => {
			const url = new URL(request.url);
			reads.push(url);
			return url.searchParams.get("version") === "v3"
				? {
						...results([{ ...(SINGLE[0] as ConstraintResult), value: 111 }]),
						version_id: "v3",
					}
				: results(SINGLE);
		}),
	);

	// Act
	await open(`${NETWORK}/versions/v3/components/custom_constraints`);

	// Assert
	await shown("wind_share", ["111", "0", "18.3", "Yes"]);
	expect(reads.map((url) => url.searchParams.get("version"))).toEqual(["v3"]);
});

test("a constraint with no dual, as in a mixed-integer solve, shows a dash", async () => {
	// Arrange
	solved([WIND], [{ ...(SINGLE[0] as ConstraintResult), dual: null }]);

	// Act
	await open();

	// Assert
	await shown("wind_share", ["214,380", "0", "—", "Yes"]);
});

test("a per-cell constraint shows its cells, its least slack and dual, and how many bind", async () => {
	// Arrange
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult, CELLS]);

	// Act
	await open();

	// Assert
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull();
});

test("a per-cell constraint the solve kept no cells of says its duals are not stored, and does not open", async () => {
	// Arrange
	solved(
		[PER_ZONE],
		[
			{
				name: "gas_per_zone",
				value: null,
				slack: null,
				dual: null,
				binding: { dimensions: ["time"], rows: [] },
			},
		],
	);

	// Act
	await open(PAGE, "gas_per_zone");

	// Assert
	await shown("gas_per_zone", ["—", "—", "—", "Duals not stored"]);
	expect(
		within(cell("gas_per_zone", "result:value")).queryByRole("button"),
	).toBeNull();
});

test("where storage keeps no run values a per-cell constraint missing from the results says why", async () => {
	// Arrange
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult]);
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "This storage keeps no run values.",
			},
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

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("gas_per_zone", "result:value")).toHaveTextContent(
			"This storage keeps no run values.",
		),
	);
	expect(figures("wind_share")).toEqual(["214,380", "0", "18.3", "Yes"]);
});

test("a failed read of the results shows the problem's detail", async () => {
	// Arrange
	solved([WIND], SINGLE);
	server.use(
		getGetNetworkResultsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/internal-error",
					title: "Failed",
					status: 500,
					detail: "The store is down.",
				},
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);

	// Act
	await open();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Results could not be read. The store is down.",
	);
	expect(figures("wind_share")).toEqual(["—", "—", "—", "—"]);
});

test("a draft-renamed constraint takes its saved name back, and its figures with it", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([WIND, BATTERY], SINGLE);
	await open();
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	const rename = async (to: string) => {
		await user.dblClick(cell("wind_share", "name"));
		const name = await screen.findByRole("textbox", { name: "Name" });
		await user.clear(name);
		await user.type(name, `${to}{Enter}`);
	};
	await rename("wind_min");
	await waitFor(() =>
		expect(cell("wind_share", "name")).toHaveTextContent("wind_min"),
	);
	expect(figures("wind_share")).toEqual(["—", "—", "—", "—"]);

	// Act
	await rename("wind_share");

	// Assert
	await waitFor(() =>
		expect(cell("wind_share", "name")).toHaveTextContent("wind_share"),
	);
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	expect(screen.queryByRole("alert")).toBeNull();
});

test("a read of the results refused for another 409 than not solved shows the problem's detail", async () => {
	// Arrange
	solved([WIND], SINGLE);
	server.use(
		getGetNetworkResultsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/objective-unreportable",
					title: "Objective unreportable",
					status: 409,
					detail: "The objective is not reported.",
				},
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);

	// Act
	await open();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Results could not be read. The objective is not reported.",
	);
});

test("a row the draft changes shows no results", async () => {
	// Arrange
	solved([WIND, BATTERY], SINGLE);
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		constraints: [
			{
				op: "update",
				type: "custom_constraints",
				name: "battery_ratio",
				patch: { description: "Edited" },
				before: {},
			},
		],
		series: {},
	});

	// Act
	await open();

	// Assert
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	await waitFor(() =>
		expect(cell("battery_ratio", "description")).toHaveTextContent("Edited"),
	);
	expect(figures("battery_ratio")).toEqual(["—", "—", "—", "—"]);
});

test("an export holds each constraint's results, not its cells", async () => {
	// Arrange
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult, CELLS]);
	await open();
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Export" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
		'"name","expression","value","slack","dual","binding","description"',
		`"wind_share","${WIND.expression.replaceAll('"', '""')}","214380","0","18.3","1",""`,
		`"gas_per_zone","${PER_ZONE.expression.replaceAll('"', '""')}","","","","",""`,
	]);
});

test("a constraint with a great many cells shows its least slack and dual", async () => {
	// Arrange
	const hours = 8760;
	const zones = Array.from({ length: 20 }, (_, at) => `Z${at} gas`);
	const shaped = (
		each: (zone: number, hour: number) => number,
	): CellValues => ({
		dimensions: ["components", "time"],
		rows: zones.map((zone, at) =>
			byHour(
				Array.from({ length: hours }, (_, hour) => each(at, hour)),
				zone,
			),
		),
	});
	solved(
		[PER_ZONE],
		[
			{
				name: "gas_per_zone",
				value: shaped(() => 1),
				slack: shaped((zone, hour) => zone + hour + 2),
				dual: shaped((zone, hour) => -(zone + hour)),
				binding: shaped(() => 0),
			},
		],
	);

	// Act
	await open(PAGE, "gas_per_zone");

	// Assert
	await shown("gas_per_zone", [
		"175,200 cells",
		"min 2",
		"min -8,778",
		"0 of 175,200",
	]);
});

test("a per-cell constraint sorts and filters by its least dual", async () => {
	// Arrange
	solved(
		[WIND, PER_ZONE, BATTERY],
		[
			SINGLE[0] as ConstraintResult,
			CELLS,
			{ ...(SINGLE[1] as ConstraintResult), dual: -50 },
		],
	);
	await open();
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	await userEvent.click(screen.getByText("dual"));

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual([
			"battery_ratio",
			"gas_per_zone",
			"wind_share",
		]),
	);

	// Act
	await userEvent.type(screen.getByRole("searchbox"), "-42.1");

	// Assert
	await waitFor(() => expect(shownRows()).toEqual(["gas_per_zone"]));
});

test("a version that keeps a run's results but reads not solved shows none, as its banner says", async () => {
	// Arrange
	const reads: URL[] = [];
	arrange({
		supportsConstraints: true,
		constraints: [WIND],
		resultsRunId: "r1",
		status: "not_run",
		results: results(SINGLE),
		versions: [
			{
				version_id: "v6",
				version_number: 6,
				title: "Edit 6",
				created_at: "2026-11-01T09:30:00Z",
				parent_version_id: null,
				status: "succeeded",
			},
			{
				version_id: "v7",
				version_number: 7,
				title: "Edit 7",
				created_at: "2026-11-01T09:30:00Z",
				parent_version_id: null,
				status: "not_run",
			},
		],
	});
	server.use(
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.push(new URL(request.url));
			return results(SINGLE);
		}),
	);

	// Act
	await open();

	// Assert
	expect(await findBanner()).toHaveTextContent("v7 has not been solved.");
	await waitFor(() => expect(leafColumns()).toContain("result:value"));
	expect(figures("wind_share")).toEqual(["—", "—", "—", "—"]);
	expect(reads).toEqual([]);
});

test("a read that fails after one that answered shows no figures, and a failure with no detail still says so", async () => {
	// Arrange
	solved([WIND], SINGLE);
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	server.use(
		getGetNetworkResultsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/internal-error",
					title: "Failed",
					status: 500,
					detail: "The store is down.",
				},
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);

	// Act
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Results could not be read. The store is down.",
	);
	expect(figures("wind_share")).toEqual(["—", "—", "—", "—"]);

	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name/results", () =>
			HttpResponse.error(),
		),
	);

	// Act
	await act(async () => queryClient.refetchQueries());

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("alert").textContent).toBe(
			"Results could not be read.",
		),
	);
});

test("Export waits while the results are read", async () => {
	// Arrange
	solved([WIND], SINGLE);
	server.use(
		getGetNetworkResultsMockHandler(async () => {
			await delay("infinite");
			return results(SINGLE);
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("result:value"));
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
});

test("Export waits while a read that failed after one that answered is tried again", async () => {
	// Arrange
	solved([WIND], SINGLE);
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	const reread = () =>
		queryClient.refetchQueries({
			predicate: ({ queryKey }) => String(queryKey[0]).endsWith("/results"),
		});
	server.use(
		getGetNetworkResultsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/internal-error",
					title: "Failed",
					status: 500,
					detail: "The store is down.",
				},
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);
	await act(async () => reread());
	await screen.findByRole("alert");
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);
	server.use(
		getGetNetworkResultsMockHandler(async () => {
			await delay("infinite");
			throw new Error("never answers");
		}),
	);

	// Act
	void reread();

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeDisabled(),
	);
});

test("an earlier version no solve wrote says which version before it holds results, and opens it", async () => {
	// Arrange
	const version = (
		version_id: string,
		version_number: number,
		status: NetworkVersion["status"],
	): NetworkVersion => ({
		version_id,
		version_number,
		title: `Edit ${version_number}`,
		created_at: "2026-11-01T09:30:00Z",
		parent_version_id: null,
		status,
	});
	arrange({
		supportsConstraints: true,
		constraints: [WIND],
		currentVersion: "v9",
		resultsRunId: "r1",
		results: results(SINGLE),
		versionStatuses: { v7: "succeeded" },
		versions: [
			version("v7", 7, "succeeded"),
			version("v8", 8, "not_run"),
			version("v9", 9, "not_run"),
		],
	});
	await open(`${NETWORK}/versions/v8/components/custom_constraints`);
	const banner = await findBanner();
	expect(banner).toHaveTextContent(
		"Results are for v7, the last version with results. v8 has not been solved.",
	);

	// Act
	await userEvent.click(within(banner).getByRole("link", { name: "Open v7" }));

	// Assert
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
});

test("Binding sorts per-cell constraints by how many cells bind, and Value leaves their count out", async () => {
	// Arrange
	const many = (binds: number, total: number): CellValues => ({
		dimensions: ["time"],
		rows: [
			byHour(Array.from({ length: total }, (_, at) => (at < binds ? 1 : 0))),
		],
	});
	const perHour = (
		name: string,
		binds: number,
		total = 12,
	): ConstraintResult => ({
		name,
		value: many(0, total),
		slack: many(0, total),
		dual: many(0, total),
		binding: many(binds, total),
	});
	solved(
		[
			{ ...PER_ZONE, name: "ten" },
			{ ...PER_ZONE, name: "two" },
			{ ...PER_ZONE, name: "four" },
			BATTERY,
		],
		[
			perHour("ten", 10),
			perHour("two", 2),
			perHour("four", 2, 4),
			{ ...(SINGLE[1] as ConstraintResult), value: 2 },
		],
	);
	await open(PAGE, "ten");
	await shown("ten", ["12 cells", "min 0", "min 0", "10 of 12"]);

	// Act
	await userEvent.click(screen.getByText("binding"));

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual(["battery_ratio", "four", "two", "ten"]),
	);

	// Act
	await userEvent.click(screen.getByText("value"));

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual(["ten", "two", "four", "battery_ratio"]),
	);
});

test.each([
	["binding", ["Select all3", "3 of 61", "No1", "Yes1"]],
	[
		"expression",
		[
			"Select all3",
			...[PER_ZONE, WIND, BATTERY].map(({ expression }) => `${expression}1`),
		],
	],
])("the checklist of %s lists what its cells read", async (column, entries) => {
	// Arrange
	solved([WIND, BATTERY, PER_ZONE], [...SINGLE, CELLS]);
	await open();
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: `Filter ${column}` }),
	);

	// Assert
	const popover = within(
		await screen.findByRole("dialog", { name: `Filter ${column}` }),
	);
	expect(
		popover
			.getAllByRole("checkbox")
			.map((box) => box.closest("label")?.textContent)
			.sort(),
	).toEqual([...entries].sort());
});

test.each([
	["true", ["battery_ratio", "gas_per_zone"], "3 of 6, No"],
	["false", ["wind_share", "gas_per_zone"], "3 of 6, Yes"],
	["3/6", ["wind_share", "battery_ratio"], "No, Yes"],
])(
	"the address's filter on binding hides %s once the results are read",
	async (value, rows, chip) => {
		// Arrange
		solved([WIND, BATTERY, PER_ZONE], [...SINGLE, CELLS]);
		const filter = { "result:binding": { not: [value] } };

		// Act
		await renderWithRouter({
			initialLocation: `${PAGE}?filter=${encodeURIComponent(JSON.stringify(filter))}`,
		});

		// Assert
		await waitFor(() => expect(shownRows()).toEqual(rows));
		expect(screen.getByText(chip)).toBeVisible();
	},
);

test.each([
	["value", { max: 2000 }, ["battery_ratio"]],
	["slack", { is: "zero" }, ["wind_share", "gas_per_zone"]],
	["dual", { max: -40 }, ["gas_per_zone"]],
])(
	"the address's filter on %s keeps %o, a per-cell constraint by the least it shows",
	async (figure, filter, rows) => {
		// Arrange
		solved([WIND, BATTERY, PER_ZONE], [...SINGLE, CELLS]);

		// Act
		await renderWithRouter({
			initialLocation: `${PAGE}?filter=${encodeURIComponent(JSON.stringify({ [`result:${figure}`]: filter }))}`,
		});

		// Assert
		await waitFor(() => expect(shownRows()).toEqual(rows));
	},
);

test.each([
	[{ is: "empty" }, ["battery_ratio"]],
	[{ is: "zero" }, ["wind_share"]],
	[{ is: "not_zero" }, ["gas_total"]],
	[{ min: -1e9 }, ["wind_share", "gas_total"]],
])(
	"the address's filter on value keeps %o, and a constraint that shows its cell count is neither a number nor Empty",
	async (filter, rows) => {
		// Arrange
		solved(
			[WIND, BATTERY, PER_ZONE, { ...WIND, name: "gas_total" }],
			[
				{ ...(SINGLE[0] as ConstraintResult), value: 0 },
				CELLS,
				{ ...(SINGLE[0] as ConstraintResult), name: "gas_total" },
			],
		);
		const path = `${PAGE}?filter=${encodeURIComponent(JSON.stringify({ "result:value": filter }))}`;

		// Act
		const { router } = await renderWithRouter({ initialLocation: path });

		// Assert
		await waitFor(() => expect(shownRows()).toEqual(rows));
		expect(router.history.location.href).toBe(path);
	},
);

test.each([
	["binding", { notKind: ["empty"] }],
	["slack", { min: 0 }],
])(
	"the address's filter on %s hides nothing and survives a reveal until the results are read",
	async (figure, filter) => {
		// Arrange
		solved([WIND, BATTERY], []);
		let answer = () => {};
		const held = new Promise<void>((resolve) => {
			answer = resolve;
		});
		server.use(
			getGetNetworkResultsMockHandler(async () => {
				await held;
				return results(SINGLE.slice(0, 1));
			}),
		);
		const path = `${PAGE}?filter=${encodeURIComponent(JSON.stringify({ [`result:${figure}`]: filter }))}`;
		const { router } = await renderWithRouter({ initialLocation: path });
		await screen.findByRole("button", { name: `Remove the ${figure} filter` });

		// Act
		act(() =>
			useSaveVersion.getState().goTo({
				project: "gb",
				name: "zonal",
				type: "custom_constraints",
				key: "wind_share",
				field: "name",
			}),
		);

		// Assert
		await waitFor(() => expect(cell("wind_share", "name")).toHaveFocus());
		expect(router.history.location.href).toBe(path);
		expect(shownRows()).toEqual(["wind_share", "battery_ratio"]);

		// Act
		answer();

		// Assert
		await waitFor(() => expect(shownRows()).toEqual(["wind_share"]));
		expect(router.history.location.href).toBe(path);
	},
);

test.each([
	["binding", { notKind: ["empty"] }],
	["slack", { min: 0 }],
	["value", { is: "not_zero" }],
	["dual", { max: 0 }],
])(
	"the address's filter on %s stays and hides nothing when the results cannot be read",
	async (figure, filter) => {
		// Arrange
		solved([WIND, BATTERY], SINGLE);
		server.use(
			getGetNetworkResultsMockHandler(() => {
				throw HttpResponse.json(
					{
						type: "/problems/internal-error",
						title: "Failed",
						status: 500,
						detail: "The store is down.",
					},
					{
						status: 500,
						headers: { "content-type": "application/problem+json" },
					},
				);
			}),
		);
		const path = `${PAGE}?filter=${encodeURIComponent(JSON.stringify({ [`result:${figure}`]: filter }))}`;

		// Act
		const { router } = await renderWithRouter({ initialLocation: path });

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Results could not be read. The store is down.",
		);

		// Act
		// The grid filters its rows after the alert shows, and has done so once it sorts.
		const header = screen.getByRole("columnheader", { name: /^name/i });
		await userEvent.click(within(header).getByText("name"));
		await waitFor(() =>
			expect(header).toHaveAttribute("aria-sort", "ascending"),
		);

		// Assert
		expect(shownRows()).toEqual(["battery_ratio", "wind_share"]);
		expect(
			screen.getByRole("button", { name: `Remove the ${figure} filter` }),
		).toBeVisible();
		expect(router.history.location.href).toBe(path);
	},
);

test.each([
	["binding", { notKind: ["empty"] }],
	["slack", { min: 0 }],
	["value", { is: "not_zero" }],
	["dual", { max: 0 }],
])(
	"with no solve the %s column is still drawn, and a filter on it keeps its chip but hides nothing",
	async (figure, filter) => {
		// Arrange
		arrange({ supportsConstraints: true, constraints: [WIND, BATTERY] });
		const path = `${PAGE}?filter=${encodeURIComponent(JSON.stringify({ [`result:${figure}`]: filter }))}`;

		// Act
		const { router } = await renderWithRouter({ initialLocation: path });

		// Assert
		await screen.findByRole("button", { name: `Remove the ${figure} filter` });
		await waitFor(() => expect(leafColumns()).toContain(`result:${figure}`));
		// The grid filters its rows once it has them, and has done so once it sorts.
		const header = screen.getByRole("columnheader", { name: /^name/i });
		await userEvent.click(within(header).getByText("name"));
		await waitFor(() =>
			expect(header).toHaveAttribute("aria-sort", "ascending"),
		);
		expect(shownRows()).toEqual(["battery_ratio", "wind_share"]);
		expect(figures("wind_share")).toEqual(["—", "—", "—", "—"]);
		expect(router.history.location.href).toBe(path);
	},
);

test("with no solve a number filter's popover counts every row and still sets the filter", async () => {
	// Arrange
	arrange({ supportsConstraints: true, constraints: [WIND, BATTERY] });
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}?filter=${encodeURIComponent(JSON.stringify({ "result:value": { is: "zero" } }))}`,
	});
	await waitFor(() => expect(leafColumns()).toContain("result:value"));

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: /^Filter value\b/ }),
	);
	const popover = within(
		await screen.findByRole("dialog", { name: "Filter value" }),
	);

	// Assert
	expect(popover.getByText("2 of 2 rows")).toBeVisible();
	expect(popover.queryByRole("checkbox")).toBeNull();
	expect(popover.getByRole("button", { name: "Zero" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);

	// Act
	await userEvent.click(popover.getByRole("button", { name: "Unbounded" }));

	// Assert
	await waitFor(() =>
		expect(
			JSON.parse(
				new URLSearchParams(router.history.location.search).get("filter") ??
					"null",
			),
		).toEqual({ "result:value": { is: "unbounded" } }),
	);
	expect(shownRows()).toEqual(["wind_share", "battery_ratio"]);
});

test.each([
	[undefined, false, { notKind: ["empty"] }],
	[{ not: ["false"] }, false, { not: ["false"], notKind: ["empty"] }],
	[{ keep: ["true"] }, true, { keep: ["true"], keepKind: ["empty"] }],
])(
	"with no solve, a tick on Empty in binding from %o edits only that filter's own list",
	async (filter, on, written) => {
		// Arrange
		arrange({ supportsConstraints: true, constraints: [WIND, BATTERY] });
		const { router } = await renderWithRouter({
			initialLocation:
				filter === undefined
					? PAGE
					: `${PAGE}?filter=${encodeURIComponent(JSON.stringify({ "result:binding": filter }))}`,
		});
		await waitFor(() => expect(leafColumns()).toContain("result:binding"));
		await userEvent.click(
			screen.getByRole("button", { name: /^Filter binding/ }),
		);
		const popover = within(
			await screen.findByRole("dialog", { name: "Filter binding" }),
		);
		const empty = popover.getByRole("checkbox", { name: /^Empty/ });
		expect(empty).toHaveAttribute("aria-checked", String(!on));

		// Act
		await userEvent.click(empty);

		// Assert
		await waitFor(() =>
			expect(
				JSON.parse(
					new URLSearchParams(router.history.location.search).get("filter") ??
						"null",
				),
			).toEqual({ "result:binding": written }),
		);
	},
);

test("with no solve, Only on No in binding keeps just false, over a filter already there", async () => {
	// Arrange
	arrange({ supportsConstraints: true, constraints: [WIND, BATTERY] });
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}?filter=${encodeURIComponent(JSON.stringify({ "result:binding": { not: ["false"] } }))}`,
	});
	await waitFor(() => expect(leafColumns()).toContain("result:binding"));
	await userEvent.click(
		screen.getByRole("button", { name: /^Filter binding/ }),
	);
	const popover = within(
		await screen.findByRole("dialog", { name: "Filter binding" }),
	);

	// Act
	await userEvent.click(popover.getByRole("button", { name: "Only No" }));

	// Assert
	await waitFor(() =>
		expect(
			JSON.parse(
				new URLSearchParams(router.history.location.search).get("filter") ??
					"null",
			),
		).toEqual({ "result:binding": { keep: ["false"] } }),
	);
});

test("a per-cell constraint's cell count is no value a filter finds, and its binding filters as it reads", async () => {
	// Arrange
	const hours = (values: number[]): CellValues => ({
		dimensions: ["time"],
		rows: [byHour(values)],
	});
	const zeros = Array.from({ length: 1234 }, () => 0);
	solved(
		[PER_ZONE],
		[
			{
				name: "gas_per_zone",
				value: hours(zeros),
				slack: hours(zeros),
				dual: hours(zeros),
				binding: hours(zeros),
			},
		],
	);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["1,234 cells", "min 0", "min 0", "0 of 1,234"]);

	// Act
	await userEvent.type(screen.getByRole("searchbox"), "1234");

	// Assert
	await waitFor(() => expect(shownRows()).toEqual([]));

	// Act
	await userEvent.clear(screen.getByRole("searchbox"));
	await userEvent.type(screen.getByRole("searchbox"), "1,234");

	// Assert
	await waitFor(() => expect(shownRows()).toEqual(["gas_per_zone"]));
});

test("a paste that reaches a results column lists it as read-only", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([WIND, BATTERY], SINGLE);
	await open();
	await shown("battery_ratio", ["1,500", "500", "0", "No"]);
	await user.click(cell("battery_ratio", "result:binding"));

	// Act
	await user.paste("1\tpasted");

	// Assert
	expect(await screen.findByText(/binding is read-only/)).toBeVisible();
	await waitFor(() =>
		expect(cell("battery_ratio", "description")).toHaveTextContent("pasted"),
	);
});

const PANEL_COLUMNS = ["cell", "value", "slack", "dual", "binding"];

// What each of the panel's rows shows, in the order the solve held them.
function panelRows(panel: HTMLElement) {
	return within(panel)
		.queryAllByRole("gridcell")
		.filter((each) => each.getAttribute("col-id") === "cell")
		.map((each) => each.closest("[role=row]")?.getAttribute("row-id") ?? "")
		.sort((a, b) => Number(a) - Number(b))
		.map((row) =>
			PANEL_COLUMNS.map(
				(column) =>
					within(panel).getByTestId(gridTestId.cell(row, column)).textContent,
			),
		);
}

async function openCells(row: string) {
	await userEvent.click(
		within(cell(row, "result:value")).getByRole("button", { name: /cells$/ }),
	);
	return screen.findByRole("region", { name: row });
}

const PER_HOUR: ConstraintResult = {
	name: "gas_per_zone",
	value: {
		dimensions: ["components", "time"],
		rows: [byHour([5, null, 7], "Z1 gas")],
	},
	slack: {
		dimensions: ["components", "time"],
		rows: [byHour([0, null, 2], "Z1 gas")],
	},
	dual: null,
	binding: {
		dimensions: ["components", "time"],
		rows: [byHour([1, null, 0], "Z1 gas")],
	},
};

test("a per-cell constraint's Value cell opens its cells read-only in the side panel", async () => {
	// Arrange
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult, CELLS]);
	await open();
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	const panel = await openCells("gas_per_zone");

	// Assert
	await waitFor(() => expect(panelRows(panel)).toHaveLength(6));
	expect(
		within(panel)
			.getAllByRole("columnheader")
			.map((header) => header.textContent?.trim()),
	).toEqual(["Component", "value", "slack", "dual", "binding"]);
	expect(panelRows(panel)).toEqual([
		["Z1 gas", "2,000", "0", "-42.1", "Yes"],
		["Z2 gas", "2,000", "0", "-17.8", "Yes"],
		["Z3 gas", "1,050", "950", "0", "No"],
		["Z4 gas", "2,000", "0", "-3.2", "Yes"],
		["Z5 gas", "900", "1,100", "0", "No"],
		["Z6 gas", "1,200", "800", "0", "No"],
	]);

	// Act
	await userEvent.dblClick(
		within(panel).getByTestId(gridTestId.cell("0", "value")),
	);

	// Assert
	expect(within(panel).queryByRole("textbox")).toBeNull();
});

test("Enter on a per-cell constraint's Value cell opens its cells", async () => {
	// Arrange
	solved([PER_ZONE], [CELLS]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	fireEvent.keyDown(cell("gas_per_zone", "result:value"), { key: "Enter" });

	// Assert
	const panel = await screen.findByRole("region", { name: "gas_per_zone" });
	await waitFor(() => expect(panelRows(panel)).toHaveLength(6));
});

test("a per-timestep constraint's cells are its timesteps, and one per component and timestep leaves out a cell it holds no row for", async () => {
	// Arrange
	solved(
		[WIND, PER_ZONE],
		[
			{
				name: "wind_share",
				value: { dimensions: ["time"], rows: [byHour([800, 900, 850])] },
				slack: { dimensions: ["time"], rows: [byHour([100, 0, 50])] },
				dual: null,
				binding: { dimensions: ["time"], rows: [byHour([0, 1, 0])] },
			},
			PER_HOUR,
		],
	);
	await open();
	await shown("wind_share", ["3 cells", "min 0", "—", "1 of 3"]);
	await shown("gas_per_zone", ["2 cells", "min 0", "—", "1 of 2"]);

	// Act
	const hours = await openCells("wind_share");

	// Assert
	await waitFor(() =>
		expect(panelRows(hours)).toEqual([
			["t1", "800", "100", "—", "No"],
			["t2", "900", "0", "—", "Yes"],
			["t3", "850", "50", "—", "No"],
		]),
	);

	// Act
	const zones = await openCells("gas_per_zone");

	// Assert
	await waitFor(() =>
		expect(panelRows(zones)).toEqual([
			["Z1 gas · t1", "5", "0", "—", "Yes"],
			["Z1 gas · t3", "7", "2", "—", "No"],
		]),
	);
});

test("a constraint with a row for each window shows one cell for each window, named by the window's first timestep", async () => {
	// Arrange
	const daily: Constraint = {
		name: "daily_gas",
		expression: 'sum(Generator["gas"].p, over=day) <= 1600',
	};
	solved(
		[daily],
		[
			{
				name: "daily_gas",
				value: { dimensions: ["time"], rows: [byHour([1600, null, 1200])] },
				slack: { dimensions: ["time"], rows: [byHour([0, null, 400])] },
				dual: { dimensions: ["time"], rows: [byHour([-60, null, 0])] },
				binding: { dimensions: ["time"], rows: [byHour([1, null, 0])] },
			},
		],
	);
	await open(PAGE, "daily_gas");
	await shown("daily_gas", ["2 cells", "min 0", "min -60", "1 of 2"]);

	// Act
	const days = await openCells("daily_gas");

	// Assert
	await waitFor(() =>
		expect(panelRows(days)).toEqual([
			["t1", "1,600", "0", "-60", "Yes"],
			["t3", "1,200", "400", "0", "No"],
		]),
	);
});

test("a cell is matched by its component's type as well as its name", async () => {
	// Arrange
	const both = (generator: number, link: number): CellValues => ({
		dimensions: ["components"],
		rows: [
			{
				component_type: "Generator",
				component: "Z1",
				total: generator,
				values: null,
			},
			{ component_type: "Link", component: "Z1", total: link, values: null },
		],
	});
	solved(
		[PER_ZONE],
		[
			{
				name: "gas_per_zone",
				value: both(10, 20),
				slack: both(1, 2),
				dual: both(-1, -2),
				binding: both(0, 1),
			},
		],
	);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["2 cells", "min 1", "min -2", "1 of 2"]);

	// Act
	const panel = await openCells("gas_per_zone");

	// Assert
	await waitFor(() =>
		expect(panelRows(panel)).toEqual([
			["Z1 (Generator)", "10", "1", "-1", "No"],
			["Z1 (Link)", "20", "2", "-2", "Yes"],
		]),
	);
});

test("Export cells writes every cell of a per-cell constraint as CSV, and sends results_exported for the constraint results", async () => {
	// Arrange
	const track = startUserpilot();
	solved([PER_ZONE], [PER_HOUR]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["2 cells", "min 0", "—", "1 of 2"]);
	const panel = await openCells("gas_per_zone");

	// Act
	await userEvent.click(
		within(panel).getByRole("button", { name: "Export cells" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("zonal-gas_per_zone.csv");
	expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
		"component_type,component,timestep,value,slack,dual,binding",
		"Generator,Z1 gas,t1,5,0,,1",
		"Generator,Z1 gas,t2,,,,",
		"Generator,Z1 gas,t3,7,2,,0",
	]);
	expect(track.mock.calls).toEqual([
		["results_exported", { what: "constraint_results" }],
	]);
});

test("an earlier version opens the cells of its own results", async () => {
	// Arrange
	solved([PER_ZONE], [SINGLE[1] as ConstraintResult]);
	server.use(
		getGetNetworkResultsMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") === "v3"
				? { ...results([CELLS]), version_id: "v3" }
				: results([SINGLE[1] as ConstraintResult]),
		),
	);
	await open(
		`${NETWORK}/versions/v3/components/custom_constraints`,
		"gas_per_zone",
	);
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	const panel = await openCells("gas_per_zone");

	// Assert
	await waitFor(() => expect(panelRows(panel)).toHaveLength(6));
	expect(panelRows(panel)[0]).toEqual(["Z1 gas", "2,000", "0", "-42.1", "Yes"]);
});

test("Enter on the Value cell moves focus into the cells, and Escape closes them and puts focus back on the Value cell", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE], [CELLS]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(cell("gas_per_zone", "result:value"));
	await user.keyboard("{Enter}");
	const panel = await screen.findByRole("region", { name: "gas_per_zone" });
	await waitFor(() =>
		expect(panel).toContainElement(document.activeElement as HTMLElement),
	);

	// Act
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull(),
	);
	await waitFor(() =>
		expect(cell("gas_per_zone", "result:value")).toHaveFocus(),
	);
});

test.each(["slack", "dual", "binding"])(
	"Enter on the %s cell opens the cells, and Escape puts focus back on that cell",
	async (figure) => {
		// Arrange
		const user = userEvent.setup();
		solved([PER_ZONE], [CELLS]);
		await open(PAGE, "gas_per_zone");
		await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
		await user.click(cell("gas_per_zone", `result:${figure}`));

		// Act
		await user.keyboard("{Enter}");
		const panel = await screen.findByRole("region", { name: "gas_per_zone" });
		await waitFor(() =>
			expect(panel).toContainElement(document.activeElement as HTMLElement),
		);
		await user.keyboard("{Escape}");

		// Assert
		await waitFor(() =>
			expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull(),
		);
		await waitFor(() =>
			expect(cell("gas_per_zone", `result:${figure}`)).toHaveFocus(),
		);
	},
);

test.each([
	["slack", "min 0"],
	["dual", "min -42.1"],
	["binding", "3 of 6"],
])(
	"clicking the summary in the %s cell opens the cells",
	async (figure, text) => {
		// Arrange
		solved([PER_ZONE], [CELLS]);
		await open(PAGE, "gas_per_zone");
		await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

		// Act
		await userEvent.click(
			within(cell("gas_per_zone", `result:${figure}`)).getByRole("button", {
				name: text,
			}),
		);

		// Assert
		expect(
			await screen.findByRole("region", { name: "gas_per_zone" }),
		).toBeInTheDocument();
	},
);

test.each([
	["Escape", "{Escape}"],
	["Close", null],
])(
	"cells reopened from another column of the same row return focus there on %s",
	async (_how, key) => {
		// Arrange
		const user = userEvent.setup();
		solved([PER_ZONE], [CELLS]);
		await open(PAGE, "gas_per_zone");
		await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
		const panel = await openCells("gas_per_zone");
		await user.click(cell("gas_per_zone", "result:binding"));

		// Act
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(panel).toContainElement(document.activeElement as HTMLElement),
		);
		if (key === null)
			await user.click(within(panel).getByRole("button", { name: "Close" }));
		else await user.keyboard(key);

		// Assert
		await waitFor(() =>
			expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull(),
		);
		await waitFor(() =>
			expect(cell("gas_per_zone", "result:binding")).toHaveFocus(),
		);
	},
);

test("clicking a summary and then Close puts focus back on that column's cell", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE], [CELLS]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(
		within(cell("gas_per_zone", "result:slack")).getByRole("button", {
			name: "min 0",
		}),
	);
	const panel = await screen.findByRole("region", { name: "gas_per_zone" });

	// Act
	await user.click(within(panel).getByRole("button", { name: "Close" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull(),
	);
	await waitFor(() =>
		expect(cell("gas_per_zone", "result:slack")).toHaveFocus(),
	);
});

test("cells opened from the dual column that close as their results fail to read put focus back on the dual cell", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE], [CELLS]);
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(cell("gas_per_zone", "result:dual"));
	await user.keyboard("{Enter}");
	const panel = await screen.findByRole("region", { name: "gas_per_zone" });
	await waitFor(() =>
		expect(panel).toContainElement(document.activeElement as HTMLElement),
	);
	server.use(
		getGetNetworkResultsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/internal-error",
					title: "Failed",
					status: 500,
					detail: "The store is down.",
				},
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);

	// Act
	await act(async () => queryClient.refetchQueries());

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull(),
	);
	await waitFor(() =>
		expect(cell("gas_per_zone", "result:dual")).toHaveFocus(),
	);
});

test("Enter on, and a click on, a per-cell row's dash open its cells", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE], [PER_HOUR]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["2 cells", "min 0", "—", "1 of 2"]);
	await user.click(cell("gas_per_zone", "result:dual"));

	// Act
	await user.keyboard("{Enter}");

	// Assert
	const panel = await screen.findByRole("region", { name: "gas_per_zone" });
	await user.click(within(panel).getByRole("button", { name: "Close" }));
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull(),
	);

	// Act
	await user.click(
		within(cell("gas_per_zone", "result:dual")).getByRole("button", {
			name: "—",
		}),
	);

	// Assert
	expect(
		await screen.findByRole("region", { name: "gas_per_zone" }),
	).toBeInTheDocument();
});

test("Enter on the Value cell of cells already open moves focus into them again", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE], [CELLS]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(cell("gas_per_zone", "result:value"));
	await user.keyboard("{Enter}");
	const panel = await screen.findByRole("region", { name: "gas_per_zone" });
	await waitFor(() =>
		expect(panel).toContainElement(document.activeElement as HTMLElement),
	);
	await user.click(cell("gas_per_zone", "result:value"));
	expect(cell("gas_per_zone", "result:value")).toHaveFocus();

	// Act
	await user.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(panel).toContainElement(document.activeElement as HTMLElement),
	);
});

test("Close puts focus back on the Value cell that opened the cells, wherever focus went meanwhile", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult, CELLS]);
	await open();
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	const panel = await openCells("gas_per_zone");
	await user.click(cell("wind_share", "description"));

	// Act
	await user.click(within(panel).getByRole("button", { name: "Close" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull(),
	);
	await waitFor(() =>
		expect(cell("gas_per_zone", "result:value")).toHaveFocus(),
	);
});

test("cells that close as their results fail to read put focus back on the Value cell", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE], [CELLS]);
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	const panel = await openCells("gas_per_zone");
	const exportCells = within(panel).getByRole("button", {
		name: "Export cells",
	});
	await user.click(cell("gas_per_zone", "description"));
	exportCells.focus();
	server.use(
		getGetNetworkResultsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/internal-error",
					title: "Failed",
					status: 500,
					detail: "The store is down.",
				},
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);

	// Act
	await act(async () => queryClient.refetchQueries());

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull(),
	);
	await waitFor(() =>
		expect(cell("gas_per_zone", "result:value")).toHaveFocus(),
	);
});

test("a copy of the cells' figures reads binding as 1 or 0, as Export cells writes it", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE], [CELLS]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	const panel = await openCells("gas_per_zone");
	await waitFor(() => expect(panelRows(panel)).toHaveLength(6));
	await user.click(within(panel).getByTestId(gridTestId.cell("1", "dual")));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

	const copied: Record<string, string> = {};

	// Act
	fireEvent.copy(document.activeElement ?? document.body, {
		clipboardData: {
			setData: (type: string, text: string) => {
				copied[type] = text;
			},
		},
	});

	// Assert
	expect(copied["text/plain"]).toBe("-17.8\t1\n0\t0");
});

test("a draft edit to a constraint whose cells are open closes them, and its Undo leaves them closed", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE], [CELLS]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await openCells("gas_per_zone");

	// Act
	await user.dblClick(cell("gas_per_zone", "description"));
	await user.keyboard("Edited{Enter}");

	// Assert
	await waitFor(() =>
		expect(cell("gas_per_zone", "description")).toHaveTextContent("Edited"),
	);
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull(),
	);
	expect(figures("gas_per_zone")).toEqual(["—", "—", "—", "—"]);

	// Act
	await user.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	expect(screen.queryByRole("region", { name: "gas_per_zone" })).toBeNull();
});

test("opening a constraint's cells while the form holds input asks to discard it first", async () => {
	// Arrange
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult, CELLS]);
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: [],
		}),
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as ConstraintCheckRequest;
			return {
				constraints: body.constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			};
		}),
		getPreviewNetworkExpressionMockHandler({
			version_id: "v7",
			timesteps: [],
			matched: 0,
			components: [],
			value: null,
			problem: null,
		}),
	);
	await open();
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("wind_share", "name"),
	});
	await userEvent.click(await screen.findByRole("menuitem", { name: "Edit…" }));
	const form = await screen.findByRole("form", { name: "wind_share" });
	await userEvent.type(within(form).getByLabelText("description"), "Wind");

	// Act
	await userEvent.click(
		within(cell("gas_per_zone", "result:value")).getByRole("button", {
			name: /cells$/,
		}),
	);

	// Assert
	const asking = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	expect(
		screen.queryByRole("region", { name: "gas_per_zone" }),
	).not.toBeInTheDocument();
	await userEvent.click(
		within(asking).getByRole("button", { name: "Discard" }),
	);
	const panel = await screen.findByRole("region", { name: "gas_per_zone" });
	await waitFor(() => expect(panelRows(panel)).toHaveLength(6));
});
