import type {
	ComponentBody,
	ComponentOutputs,
	FieldReference,
	GlobalConstraintResult,
	NetworkResults,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkResultsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay, HttpResponse } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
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

const PAGE = `${NETWORK}/components/global_constraints`;

const FIELDS = [
	field("type", { group: "constraint", value_type: "string", rank: 1 }),
	field("constant", { group: "constraint", rank: 2 }),
	field("mu", {
		group: "constraint",
		unit: "currency/tCO2",
		rank: 1,
		pairedInput: "constant",
	}),
];

const ROWS = [
	{
		component_type: "GlobalConstraint",
		name: "co2_limit",
		type: "primary_energy",
		constant: 20,
	},
	{
		component_type: "GlobalConstraint",
		name: "gas_cap",
		type: "primary_energy",
		constant: 5,
	},
] as ComponentBody[];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { co2_limit: { mu: -82.4 }, gas_cap: { mu: 0 } },
	series: {},
};

const APPLIED: GlobalConstraintResult = {
	name: "co2_limit",
	value: 18.2,
	slack: 0,
	dual: -82.4,
	binding: true,
	is_applied: true,
	detail: null,
};

const NOT_APPLIED: GlobalConstraintResult = {
	name: "gas_cap",
	value: null,
	slack: null,
	dual: null,
	binding: false,
	is_applied: false,
	detail: "No carrier has a co2_emissions other than 0.",
};

function results(globals: GlobalConstraintResult[]): NetworkResults {
	return {
		version_id: "v7",
		objective: 1,
		snapshots: [],
		outputs: {},
		constraints: [],
		global_constraints: globals,
	};
}

function solved(
	globals: GlobalConstraintResult[] = [APPLIED, NOT_APPLIED],
	{
		fields = FIELDS,
		rows = ROWS,
	}: { fields?: typeof FIELDS; rows?: ComponentBody[] } = {},
) {
	arrange({
		fields: { global_constraints: fields },
		rows: { global_constraints: rows },
		outputs: { global_constraints: SOLVED },
		resultsRunId: "r1",
		status: "succeeded",
		results: results(globals),
	});
}

const RESULTS = ["result:value", "result:slack", "result:binding"];

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

function figures(row: string) {
	return ["mu", ...RESULTS].map((column) => cell(row, column).textContent);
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

async function open() {
	const rendered = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByTestId(gridTestId.cell("co2_limit", "name"));
	return rendered;
}

async function exportCounts() {
	await userEvent.click(screen.getByRole("button", { name: "Export" }));
	const count = async (name: RegExp, label: string) =>
		(await screen.findByRole("menuitem", { name })).textContent?.replace(
			label,
			"",
		);
	const counts = [
		await count(/^CSV \(shown columns\)/, "CSV (shown columns)"),
		await count(/^CSV \(all columns\)/, "CSV (all columns)"),
	];
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	return counts;
}

test("with Results on, the Global constraints table shows each one's value, slack and binding beside mu", async () => {
	// Arrange
	solved();

	// Act
	await open();

	// Assert
	expect(screen.getByRole("switch", { name: "Results" })).toBeChecked();
	await waitFor(() =>
		expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]),
	);
	expect(leafColumns()).toEqual(["name", "type", "constant", "mu", ...RESULTS]);
	expect(cell("co2_limit", "result:value")).toHaveClass(
		"text-foreground-secondary",
	);
	expect(await exportCounts()).toEqual(["7", "7"]);
});

test("turning Results off hides value, slack and binding with mu, and the Not applied badge", async () => {
	// Arrange
	solved();
	await open();
	await within(cell("gas_cap", "name")).findByText("Not applied");

	// Act
	await userEvent.click(screen.getByRole("switch", { name: "Results" }));

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual(["name", "type", "constant"]),
	);
	expect(within(cell("gas_cap", "name")).queryByText("Not applied")).toBeNull();
});

test("hiding mu hides value, slack and binding with it, and the shown-columns export leaves them out", async () => {
	// Arrange
	solved();
	await open();
	await waitFor(() => expect(leafColumns()).toContain("result:binding"));
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);

	// Act
	await userEvent.click(columns.getByRole("checkbox", { name: "Show Mu" }));
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual(["name", "type", "constant"]),
	);
	expect(await exportCounts()).toEqual(["3", "7"]);
});

test("a paste over mu and the results writes the input it reaches and counts the rest as not written", async () => {
	// Arrange
	const user = userEvent.setup();
	solved();
	await open();
	await waitFor(() =>
		expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]),
	);
	await user.click(cell("co2_limit", "constant"));

	// Act
	await user.paste("30\t1\t2\t3\t4");

	// Assert
	expect(await screen.findByText("4 cells not written")).toBeVisible();
	await waitFor(() =>
		expect(cell("co2_limit", "constant")).toHaveTextContent("30"),
	);
});

test("a global constraint the solve did not apply reads Not applied on its name, with its reason on hover and by keyboard, and no figures", async () => {
	// Arrange
	solved();

	// Act
	await open();

	// Assert
	const badge = await within(cell("gas_cap", "name")).findByText("Not applied");
	expect(figures("gas_cap")).toEqual(["0", "—", "—", "—"]);
	expect(
		within(cell("co2_limit", "name")).queryByText("Not applied"),
	).toBeNull();

	// Act
	await userEvent.hover(badge);

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=popover-content]"),
		).toHaveTextContent("No carrier has a co2_emissions other than 0."),
	);

	// Act
	await userEvent.unhover(badge);
	await waitFor(() =>
		expect(document.querySelector("[data-slot=popover-content]")).toBeNull(),
	);
	fireEvent.keyDown(cell("gas_cap", "name"), { key: "Enter" });

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=popover-content]"),
		).toHaveTextContent("No carrier has a co2_emissions other than 0."),
	);
});

test("the Global constraints table reads the results of the rows' solved version, though the network has moved on and names no run", async () => {
	// Arrange
	const reads: URL[] = [];
	arrange({
		fields: { global_constraints: FIELDS },
		rows: { global_constraints: ROWS },
		outputs: { global_constraints: SOLVED },
		currentVersion: "v8",
		resultsRunId: null,
	});
	server.use(
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.push(new URL(request.url));
			return results([APPLIED]);
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]),
	);
	expect(new Set(reads.map((url) => url.searchParams.get("version")))).toEqual(
		new Set(["v7"]),
	);
});

test("a version no solve wrote reads no results, and on shows value, slack and binding empty", async () => {
	// Arrange
	const reads: URL[] = [];
	arrange({
		fields: { global_constraints: FIELDS },
		rows: { global_constraints: ROWS },
		resultsRunId: "r1",
	});
	server.use(
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.push(new URL(request.url));
			return results([APPLIED]);
		}),
	);
	const { queryClient } = await open();

	// Act
	await userEvent.click(screen.getByRole("switch", { name: "Results" }));

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("result:binding"));
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	expect(figures("co2_limit")).toEqual(["—", "—", "—", "—"]);
	expect(reads).toEqual([]);
});

test("a global constraint the draft changes shows no results", async () => {
	// Arrange
	solved();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "global_constraints",
				name: "co2_limit",
				patch: { constant: 25 },
				before: { constant: 20 },
			},
		],
		series: {},
	});

	// Act
	await open();

	// Assert
	await within(cell("gas_cap", "name")).findByText("Not applied");
	expect(cell("co2_limit", "constant")).toHaveTextContent("25");
	expect(figures("co2_limit")).toEqual(["—", "—", "—", "—"]);
});

test("a global constraint a draft's rename reaches shows no results, mu included", async () => {
	// Arrange
	const BUS: FieldReference = {
		kind: "component",
		component_types: ["Bus"],
		type_from_field: null,
		component_type: null,
		strength: null,
		also_catalogue: false,
	};
	solved([APPLIED, NOT_APPLIED], {
		fields: [
			...FIELDS,
			{
				...field("bus", { group: "constraint", value_type: "string" }),
				references: BUS,
			},
		],
		rows: ROWS.map((row, at) => ({ ...row, bus: at === 0 ? "Z1" : "Z2" })),
	});
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "buses",
				name: "Z1",
				patch: { name: "Z9" },
				before: { name: "Z1" },
			},
		],
		series: {},
	});

	// Act
	await open();

	// Assert
	await within(cell("gas_cap", "name")).findByText("Not applied");
	expect(figures("gas_cap")[0]).toBe("0");
	expect(figures("co2_limit")).toEqual(["—", "—", "—", "—"]);
});

test("a failed read of the results shows the problem's detail", async () => {
	// Arrange
	solved();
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
});

test("Export waits while the results are read", async () => {
	// Arrange
	solved();
	server.use(
		getGetNetworkResultsMockHandler(async () => {
			await delay("infinite");
			return results([APPLIED]);
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("result:binding"));
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
});
