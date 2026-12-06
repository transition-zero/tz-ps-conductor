import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	CellValues,
	Constraint,
	ConstraintResult,
	NetworkResults,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkResultsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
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
import { holdElsewhere } from "@/test/web-locks";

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

// A line under a constraint: one of its cells, or the line that ends them.
const line = (constraint: string, at: number | "end") =>
	`${constraint}\u0000${at}`;

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

// What each results cell shows, without the words only a screen reader hears.
function figures(row: string) {
	return ["value", "slack", "dual", "binding"].map((column) => {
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
	expect(
		screen.queryByTestId(gridTestId.rowNode(line("gas_per_zone", 0))),
	).toBeNull();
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
			line("gas_per_zone", 0),
			line("gas_per_zone", 1),
			line("gas_per_zone", 2),
			line("gas_per_zone", 3),
			line("gas_per_zone", "end"),
		]),
	);
	expect(cell(line("gas_per_zone", 0), "name")).toHaveTextContent("Z1 gas");
	expect(figures(line("gas_per_zone", 0))).toEqual([
		"2,000",
		"0",
		"-42.1",
		"Yes",
	]);
	expect(figures(line("gas_per_zone", 2))).toEqual(["1,050", "950", "0", "No"]);
	expect(cell(line("gas_per_zone", "end"), "name")).toHaveTextContent("2 more");
	expect(
		screen.getByRole("heading", { level: 1, name: /^Custom constraints/ }),
	).toHaveTextContent("Custom constraints2");

	// Act
	await userEvent.click(
		within(cell(line("gas_per_zone", "end"), "name")).getByRole("button", {
			name: "2 more",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(shownRows().slice(-3)).toEqual([
			line("gas_per_zone", 4),
			line("gas_per_zone", 5),
			line("gas_per_zone", "end"),
		]),
	);
	expect(cell(line("gas_per_zone", 5), "name")).toHaveTextContent("Z6 gas");
});

test("Enter on a per-cell constraint's results opens and closes its cells", async () => {
	// Arrange
	solved([PER_ZONE], [CELLS]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	fireEvent.keyDown(cell("gas_per_zone", "binding"), { key: "Enter" });

	// Assert
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 0)));

	// Act
	fireEvent.keyDown(cell("gas_per_zone", "binding"), { key: "Enter" });

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode(line("gas_per_zone", 0))),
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
			line("wind_share", 0),
			line("wind_share", 1),
			line("wind_share", 2),
			line("wind_share", "end"),
			"gas_per_zone",
			line("gas_per_zone", 0),
			line("gas_per_zone", 1),
			line("gas_per_zone", "end"),
		]),
	);
	expect(cell(line("wind_share", 1), "name")).toHaveTextContent("t2");
	expect(figures(line("wind_share", 1))).toEqual(["900", "0", "—", "Yes"]);
	expect(cell(line("gas_per_zone", 1), "name")).toHaveTextContent(
		"Z1 gas · t3",
	);
	expect(figures(line("gas_per_zone", 1))).toEqual(["7", "2", "0", "No"]);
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

test("with Results on, a draft-renamed constraint takes its saved name back", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([WIND, BATTERY], SINGLE);
	await open();
	await shown("wind_share", ["214,380", "0", "18.3", "Yes"]);
	const rename = async (to: string) => {
		await user.dblClick(cell("wind_share", "name"));
		const name = await screen.findByRole("textbox", {
			name: "Name of wind_share",
		});
		await user.clear(name);
		await user.type(name, `${to}{Enter}`);
	};
	await rename("wind_min");
	await waitFor(() =>
		expect(cell("wind_share", "name")).toHaveTextContent("wind_min"),
	);

	// Act
	await rename("wind_share");

	// Assert
	await waitFor(() =>
		expect(cell("wind_share", "name")).toHaveTextContent("wind_share"),
	);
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

test("a constraint's cells follow it through a sort, and a filter that hides it hides them", async () => {
	// Arrange
	solved([PER_ZONE, WIND], [CELLS, SINGLE[0] as ConstraintResult]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 0)));

	// Act
	await userEvent.click(screen.getByText("Name"));
	await userEvent.click(screen.getByText("Name"));

	// Assert
	await waitFor(() => expect(shownRows()[0]).toBe("wind_share"));
	expect(shownRows()).toEqual([
		"wind_share",
		"gas_per_zone",
		line("gas_per_zone", 0),
		line("gas_per_zone", 1),
		line("gas_per_zone", 2),
		line("gas_per_zone", 3),
		line("gas_per_zone", "end"),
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
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 0)));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Export" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
		'"name","expression","description","value","slack","dual","binding"',
		`"wind_share","${WIND.expression.replaceAll('"', '""')}","","214380","0","18.3","1"`,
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
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 0)));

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
	const box = screen.getByTestId(
		gridTestId.selectionColumnCheckbox(line("gas_per_zone", 0)),
	);
	expect(box).not.toBeChecked();
	expect(box).not.toBeVisible();
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("gas_per_zone")),
	).toBeChecked();
});

test("a reader's header box ticks only the constraints, not their cells", async () => {
	// Arrange
	holdElsewhere("conductor.draft/gb/zonal");
	solved([WIND, PER_ZONE], [SINGLE[0] as ConstraintResult, CELLS]);
	await open();
	await screen.findByText("Editing in another tab");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 0)));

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
	expect(
		screen.getByTestId(
			gridTestId.selectionColumnCheckbox(line("gas_per_zone", 0)),
		),
	).not.toBeChecked();
});

test("a constraint named as another's cell might be keeps its own row and figures", async () => {
	// Arrange
	const cap = { name: "cap", expression: PER_ZONE.expression };
	const capZero = { name: "cap/0", expression: WIND.expression };
	solved(
		[cap, capZero],
		[
			{ ...CELLS, name: "cap" },
			{ ...(SINGLE[0] as ConstraintResult), name: "cap/0" },
		],
	);
	await open(PAGE, "cap");
	await shown("cap", ["6 cells", "min 0", "min -42.1", "3 of 6"]);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of cap" }),
	);

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual([
			"cap",
			line("cap", 0),
			line("cap", 1),
			line("cap", 2),
			line("cap", 3),
			line("cap", "end"),
			"cap/0",
		]),
	);
	expect(cell("cap/0", "name")).toHaveTextContent("cap/0");
	expect(figures("cap/0")).toEqual(["214,380", "0", "18.3", "Yes"]);
	expect(cell(line("cap", 0), "name")).toHaveTextContent("Z1 gas");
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

test("a paste over an open constraint's cells writes the constraints below it", async () => {
	// Arrange
	const user = userEvent.setup();
	solved(
		[PER_ZONE, BATTERY, WIND],
		[CELLS, SINGLE[1] as ConstraintResult, SINGLE[0] as ConstraintResult],
	);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 0)));
	await user.click(cell("gas_per_zone", "description"));

	// Act
	await user.paste("first\nsecond\nthird");

	// Assert
	expect(await screen.findByText("Pasted into 3 cells")).toBeVisible();
	await waitFor(() =>
		expect(cell("wind_share", "description")).toHaveTextContent("third"),
	);
	expect(cell("gas_per_zone", "description")).toHaveTextContent("first");
	expect(cell("battery_ratio", "description")).toHaveTextContent("second");
});

test("a paste that leaves an open constraint as it was keeps the pasted cells selected across its cells", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE, BATTERY], [CELLS, SINGLE[1] as ConstraintResult]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 0)));
	await user.click(cell("gas_per_zone", "description"));

	// Act
	await user.paste("\nsecond");

	// Assert
	await waitFor(() =>
		expect(cell("battery_ratio", "description")).toHaveTextContent("second"),
	);
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(
		["gas_per_zone", "battery_ratio"].map((row) =>
			cell(row, "description").classList.contains("data-grid-range"),
		),
	).toEqual([true, true]);
});

test("a per-cell constraint sorts and filters by its least dual, its cells with it", async () => {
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
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 0)));

	// Act
	await userEvent.click(screen.getByText("Dual"));

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual([
			"battery_ratio",
			"gas_per_zone",
			line("gas_per_zone", 0),
			line("gas_per_zone", 1),
			line("gas_per_zone", 2),
			line("gas_per_zone", 3),
			line("gas_per_zone", "end"),
			"wind_share",
		]),
	);

	// Act
	await userEvent.type(screen.getByRole("searchbox"), "-42.1");

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual([
			"gas_per_zone",
			line("gas_per_zone", 0),
			line("gas_per_zone", 1),
			line("gas_per_zone", 2),
			line("gas_per_zone", 3),
			line("gas_per_zone", "end"),
		]),
	);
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
	await open();
	expect(await screen.findByRole("status")).toHaveTextContent(
		"v7 has not been solved.",
	);
	const toggle = screen.getByRole("switch", { name: "Results" });
	expect(toggle).not.toBeChecked();

	// Act
	await userEvent.click(toggle);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("value"));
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

test("a per-cell constraint's results cell says whether its cells are open, and Enter on its last line shows the rest", async () => {
	// Arrange
	solved([PER_ZONE], [CELLS]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	expect(cell("gas_per_zone", "value")).toHaveAttribute(
		"aria-expanded",
		"false",
	);

	// Act
	fireEvent.keyDown(cell("gas_per_zone", "value"), { key: "Enter" });

	// Assert
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 0)));
	await waitFor(() =>
		expect(cell("gas_per_zone", "value")).toHaveAttribute(
			"aria-expanded",
			"true",
		),
	);

	// Act
	fireEvent.keyDown(cell(line("gas_per_zone", "end"), "name"), {
		key: "Enter",
	});

	// Assert
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 5)));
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
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);

	// Assert
	await screen.findByTestId(gridTestId.rowNode(line("gas_per_zone", 1)));
	expect(figures(line("gas_per_zone", 0))).toEqual(["10", "1", "-1", "No"]);
	expect(figures(line("gas_per_zone", 1))).toEqual(["20", "2", "-2", "Yes"]);
	expect(cell(line("gas_per_zone", 0), "name")).toHaveTextContent(
		"Z1 (Generator)",
	);
	expect(cell(line("gas_per_zone", 1), "name")).toHaveTextContent("Z1 (Link)");
});

test("Export cells writes every cell of a per-cell constraint as CSV", async () => {
	// Arrange
	solved(
		[PER_ZONE],
		[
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
				dual: null,
				binding: {
					dimensions: ["components", "time"],
					rows: [byHour([1, null, 0], "Z1 gas")],
				},
			},
		],
	);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["2 cells", "min 0", "—", "1 of 2"]);
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);

	// Act
	await userEvent.click(
		within(
			await screen.findByTestId(
				gridTestId.cell(line("gas_per_zone", "end"), "expression"),
			),
		).getByRole("button", { name: "Export cells" }),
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
});

test("Export cells sends results_exported for the constraint results, with no table", async () => {
	// Arrange
	const track = startUserpilot();
	solved(
		[PER_ZONE],
		[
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
				dual: null,
				binding: {
					dimensions: ["components", "time"],
					rows: [byHour([1, null, 0], "Z1 gas")],
				},
			},
		],
	);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["2 cells", "min 0", "—", "1 of 2"]);
	await userEvent.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);

	// Act
	await userEvent.click(
		within(
			await screen.findByTestId(
				gridTestId.cell(line("gas_per_zone", "end"), "expression"),
			),
		).getByRole("button", { name: "Export cells" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(track.mock.calls).toEqual([
		["results_exported", { what: "constraint_results" }],
	]);
});

test("a paste anchored on a constraint's cell writes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE, BATTERY], [CELLS, SINGLE[1] as ConstraintResult]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await user.click(
		await screen.findByTestId(
			gridTestId.cell(line("gas_per_zone", 3), "description"),
		),
	);

	// Act
	await user.paste("pasted");
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
	expect(await screen.findByText("This row takes no paste.")).toBeVisible();
	expect(screen.queryByText(/^Pasted into/)).toBeNull();
	expect(cell("battery_ratio", "description")).toHaveTextContent("");
});

test("a paste over a range that starts on a constraint's cell writes the constraints the range holds", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE, BATTERY], [CELLS, SINGLE[1] as ConstraintResult]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	await user.click(
		await screen.findByTestId(
			gridTestId.cell(line("gas_per_zone", 3), "description"),
		),
	);
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

	// Act
	await user.paste("pasted");

	// Assert
	expect(await screen.findByText("Pasted into 1 cell")).toBeVisible();
	await waitFor(() =>
		expect(cell("battery_ratio", "description")).toHaveTextContent("pasted"),
	);
});

test("Copy is on offer over a constraint's cell", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE, BATTERY], [CELLS, SINGLE[1] as ConstraintResult]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	const target = await screen.findByTestId(
		gridTestId.cell(line("gas_per_zone", 0), "value"),
	);

	// Act
	await user.pointer({ keys: "[MouseRight]", target });

	// Assert
	const menu = within(await screen.findByRole("menu"));
	expect(
		menu.getByRole("menuitem", { name: /^Copy(?! with)/ }),
	).not.toHaveAttribute("aria-disabled", "true");
	expect(menu.getByRole("menuitem", { name: /^Paste/ })).toHaveAttribute(
		"aria-disabled",
		"true",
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
	await waitFor(() => expect(leafColumns()).toContain("value"));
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
		versions: [
			version("v7", 7, "succeeded"),
			version("v8", 8, "not_run"),
			version("v9", 9, "not_run"),
		],
	});

	// Act
	await open(`${NETWORK}/versions/v8/components/custom_constraints`);

	// Assert
	const banner = await screen.findByRole("status");
	expect(banner).toHaveTextContent(
		"Results are for v7, the last version with results. v8 has not been solved.",
	);
	expect(within(banner).getByRole("link", { name: "Open v7" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v7/components/custom_constraints`,
	);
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
	await userEvent.click(screen.getByText("Binding"));

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual(["battery_ratio", "four", "two", "ten"]),
	);

	// Act
	await userEvent.click(screen.getByText("Value"));

	// Assert
	await waitFor(() =>
		expect(shownRows()).toEqual(["ten", "two", "four", "battery_ratio"]),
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
	await user.click(cell("battery_ratio", "description"));

	// Act
	await user.paste("pasted\t1");

	// Assert
	expect(await screen.findByText(/value is read-only/)).toBeVisible();
	await waitFor(() =>
		expect(cell("battery_ratio", "description")).toHaveTextContent("pasted"),
	);
});

test("Ctrl+D on a constraint's cell is kept from the browser and fills nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	solved([PER_ZONE, BATTERY], [CELLS, SINGLE[1] as ConstraintResult]);
	await open(PAGE, "gas_per_zone");
	await shown("gas_per_zone", ["6 cells", "min 0", "min -42.1", "3 of 6"]);
	await user.click(
		screen.getByRole("button", { name: "Show the cells of gas_per_zone" }),
	);
	const target = await screen.findByTestId(
		gridTestId.cell(line("gas_per_zone", 1), "description"),
	);
	await user.click(target);

	// Act
	const allowed = fireEvent.keyDown(target, { key: "d", ctrlKey: true });

	// Assert
	expect(allowed).toBe(false);
	expect(cell("battery_ratio", "description")).toHaveTextContent("");
});
