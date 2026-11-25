import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	CellValues,
	Constraint,
	ConstraintResult,
	NetworkResults,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkResultsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { arrange, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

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

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

function figures(row: string) {
	return ["value", "slack", "dual", "binding"].map(
		(column) => cell(row, column).textContent,
	);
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

test("a solved version shows each constraint's value, slack, dual and binding under Results", async () => {
	// Arrange
	solved([WIND, BATTERY], SINGLE);

	// Act
	await open();

	// Assert
	expect(screen.getByRole("switch", { name: "Results" })).toBeChecked();
	expect(leafColumns()).toEqual([
		"name",
		"expression",
		"description",
		"value",
		"slack",
		"dual",
		"binding",
	]);
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	expect(figures("battery_ratio")).toEqual(["1,500", "500", "0", "No"]);
	expect(cell("wind_share", "value")).toHaveClass("text-foreground-secondary");
});

test("turning Results off hides the results columns", async () => {
	// Arrange
	solved([WIND, BATTERY], SINGLE);
	await open();
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);

	// Act
	await userEvent.click(screen.getByRole("switch", { name: "Results" }));

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual(["name", "expression", "description"]),
	);
});

test("a version no solve wrote starts with Results off, and on shows its results empty without reading any", async () => {
	// Arrange
	const reads: URL[] = [];
	arrange({ supportsConstraints: true, constraints: [WIND] });
	server.use(
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.push(new URL(request.url));
			return results(SINGLE);
		}),
	);
	await open();
	const toggle = screen.getByRole("switch", { name: "Results" });
	expect(toggle).not.toBeChecked();

	// Act
	await userEvent.click(toggle);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("value"));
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
		versions: [version("v6", 6, "succeeded"), version("v7", 7, "not_run")],
	});

	// Act
	await open();

	// Assert
	const banner = await screen.findByRole("status");
	expect(banner).toHaveTextContent(
		"Results are for v6, the last version with results. v7 has not been solved.",
	);
	expect(within(banner).getByRole("link", { name: "Open v6" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v6/components/custom_constraints`,
	);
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
			reads.push(new URL(request.url));
			return results(SINGLE);
		}),
	);

	// Act
	await open(`${NETWORK}/versions/v3/components/custom_constraints`);

	// Assert
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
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
	expect(screen.queryByTestId(gridTestId.rowNode("gas_per_zone/0"))).toBeNull();
});

test("a per-cell constraint opens under its row to its first cells, and More shows the rest", async () => {
	// Arrange
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult, CELLS]);
	await open();
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	await userEvent.click(
		within(cell("gas_per_zone", "name")).getByRole("button", {
			name: "Show the cells of gas_per_zone",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual([
			"wind_share",
			"gas_per_zone",
			"gas_per_zone/0",
			"gas_per_zone/1",
			"gas_per_zone/2",
			"gas_per_zone/3",
			"gas_per_zone/more",
		]),
	);
	expect(cell("gas_per_zone/0", "name")).toHaveTextContent("Z1 gas");
	expect(figures("gas_per_zone/0")).toEqual(["2,000", "0", "-42.1", "Yes"]);
	expect(figures("gas_per_zone/2")).toEqual(["1,050", "950", "0", "No"]);
	expect(cell("gas_per_zone/more", "name")).toHaveTextContent("2 more");
	expect(
		screen.getByRole("heading", { level: 1, name: /^Custom constraints/ }),
	).toHaveTextContent("Custom constraints2");

	// Act
	await userEvent.click(
		within(cell("gas_per_zone/more", "name")).getByRole("button", {
			name: "2 more",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(shownRows().slice(-2)).toEqual(["gas_per_zone/4", "gas_per_zone/5"]),
	);
	expect(cell("gas_per_zone/5", "name")).toHaveTextContent("Z6 gas");
});

test("Enter on a per-cell constraint's results opens and closes its cells", async () => {
	// Arrange
	solved([PER_ZONE], [CELLS]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	fireEvent.keyDown(cell("gas_per_zone", "binding"), { key: "Enter" });

	// Assert
	await screen.findByTestId(gridTestId.rowNode("gas_per_zone/0"));

	// Act
	fireEvent.keyDown(cell("gas_per_zone", "binding"), { key: "Enter" });

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("gas_per_zone/0")),
		).toBeNull(),
	);
});

test("a per-timestep constraint opens to a row per timestep, and one per component and timestep leaves out a cell it holds no row for", async () => {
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
			{
				name: "gas_per_zone",
				value: {
					dimensions: ["components", "time"],
					rows: [byHour([5, null, 7], "Z1 gas")],
				},
				slack: {
					dimensions: ["components", "time"],
					rows: [byHour([0, null, 2], "Z1 gas")],
				},
				dual: {
					dimensions: ["components", "time"],
					rows: [byHour([-1, null, 0], "Z1 gas")],
				},
				binding: {
					dimensions: ["components", "time"],
					rows: [byHour([1, null, 0], "Z1 gas")],
				},
			},
		],
	);
	await open();
	await shown("wind_share", ["3 cells", "min 0", "—", "1 of 3"]);
	await shown("gas_per_zone", ["2 cells", "min 0", "min -1", "1 of 2"]);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of wind_share" }),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual([
			"wind_share",
			"wind_share/0",
			"wind_share/1",
			"wind_share/2",
			"gas_per_zone",
			"gas_per_zone/0",
			"gas_per_zone/1",
		]),
	);
	expect(cell("wind_share/1", "name")).toHaveTextContent("t2");
	expect(figures("wind_share/1")).toEqual(["900", "0", "—", "Yes"]);
	expect(cell("gas_per_zone/1", "name")).toHaveTextContent("Z1 gas · t3");
	expect(figures("gas_per_zone/1")).toEqual(["7", "2", "0", "No"]);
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
		screen.queryByRole("button", { name: "Show the cells of gas_per_zone" }),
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
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("gas_per_zone", "value")).toHaveTextContent(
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

test("a constraint's cells follow it through a sort, and a filter that hides it hides them", async () => {
	// Arrange
	solved([PER_ZONE, WIND], [CELLS, SINGLE[0] as ConstraintResult]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await screen.findByTestId(gridTestId.rowNode("gas_per_zone/0"));

	// Act
	await userEvent.click(screen.getByText("Name"));
	await userEvent.click(screen.getByText("Name"));

	// Assert
	await waitFor(() => expect(shownRows()[0]).toBe("wind_share"));
	expect(shownRows()).toEqual([
		"wind_share",
		"gas_per_zone",
		"gas_per_zone/0",
		"gas_per_zone/1",
		"gas_per_zone/2",
		"gas_per_zone/3",
		"gas_per_zone/more",
	]);

	// Act
	await userEvent.type(screen.getByRole("searchbox"), "wind");

	// Assert
	await waitFor(() => expect(shownRows()).toEqual(["wind_share"]));
});

test("an export with Results on holds each constraint's results, not its cells", async () => {
	// Arrange
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult, CELLS]);
	await open();
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await screen.findByTestId(gridTestId.rowNode("gas_per_zone/0"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Export" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
		'"name","expression","description","value","slack","dual","binding"',
		`"wind_share","${WIND.expression.replaceAll('"', '""')}","","214380","0","18.3","true"`,
		`"gas_per_zone","${PER_ZONE.expression.replaceAll('"', '""')}","","","","",""`,
	]);
});

test("a constraint's cells take no tick, and the header box ticks only the constraints", async () => {
	// Arrange
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult, CELLS]);
	await open();
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await screen.findByTestId(gridTestId.rowNode("gas_per_zone/0"));

	// Act
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);

	// Assert
	expect(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByText(
			"2 selected",
		),
	).toBeVisible();
	const line = screen.getByTestId(
		gridTestId.selectionColumnCheckbox("gas_per_zone/0"),
	);
	expect(line).not.toBeChecked();
	expect(line).not.toBeVisible();
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("gas_per_zone")),
	).toBeChecked();
});
