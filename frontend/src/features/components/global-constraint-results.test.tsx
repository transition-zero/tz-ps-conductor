import { onlineManager } from "@tanstack/react-query";
import type {
	ComponentBody,
	ComponentOutputs,
	FieldReference,
	GlobalConstraintResult,
	NetworkResults,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkResultsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay, HttpResponse } from "msw";
import { expect, onTestFinished, test } from "vitest";
import { editorPopupClass } from "@/components/data-grid";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, field, NETWORK } from "@/test/components";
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

const REASON = "No carrier has a co2_emissions other than 0.";

const NOT_APPLIED: GlobalConstraintResult = {
	name: "gas_cap",
	value: null,
	slack: null,
	dual: null,
	binding: false,
	is_applied: false,
	detail: REASON,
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
	showMu();
}

function hideMu() {
	localStorage.setItem(
		"conductor.columns.pypsa/global_constraints",
		JSON.stringify(["type", "constant"]),
	);
}

function showMu() {
	localStorage.setItem(
		"conductor.columns.pypsa/global_constraints",
		JSON.stringify(["type", "constant", "mu"]),
	);
}

const downloads = captureDownloads();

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

test("on a solved version, the Global constraints table shows each one's value, slack and binding beside mu", async () => {
	// Arrange
	solved();

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]),
	);
	expect(leafColumns()).toEqual(["name", "type", "constant", "mu", ...RESULTS]);
	expect(cell("co2_limit", "result:value")).toHaveClass(
		"text-foreground-secondary",
	);
	expect(await exportCounts()).toEqual(["7", "7"]);
});

test("the Global constraints results cells and mu carry the output fill and the inputs and headers do not", async () => {
	// Arrange
	solved();

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]),
	);
	for (const column of ["mu", ...RESULTS]) {
		expect(cell("co2_limit", column)).toHaveClass("data-grid-output");
	}
	expect(cell("co2_limit", "constant")).not.toHaveClass("data-grid-output");
	for (const header of screen.getAllByRole("columnheader")) {
		expect(header).not.toHaveClass("data-grid-output");
	}
});

test("the View menu counts value, slack and binding beside mu under Results, as Export does", async () => {
	// Arrange
	solved();
	localStorage.clear();
	await open();
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
	await userEvent.click(
		within(await screen.findByRole("dialog", { name: "Columns" })).getByRole(
			"button",
			{ name: /^View/ },
		),
	);
	const results = within(await screen.findByRole("menu")).getByRole(
		"menuitemcheckbox",
		{ name: /^Results/ },
	);
	expect(results).toHaveAccessibleName("Results, 5 columns");

	// Act
	await userEvent.click(results);
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("result:binding"));
	expect(await exportCounts()).toEqual(["5", "7"]);
});

test("Default on a solved version shows mu and its figures, and the Not applied badge", async () => {
	// Arrange
	solved();
	localStorage.clear();

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]),
	);
	expect(leafColumns()).toEqual(["name", "type", "constant", "mu", ...RESULTS]);
	expect(screen.getByRole("button", { name: /^Columns/ })).toHaveAccessibleName(
		"Columns: Default",
	);
	expect(
		await within(cell("gas_cap", "name")).findByText("Not applied"),
	).toBeVisible();
});

test("hiding mu hides value, slack and binding with it, and the shown-columns export leaves them out", async () => {
	// Arrange
	solved();
	await open();
	await waitFor(() => expect(leafColumns()).toContain("result:binding"));
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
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

	// Act
	const lines = async (name: RegExp) => {
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
		await userEvent.click(await screen.findByRole("menuitem", { name }));
		await waitFor(() => expect(downloads.length).toBeGreaterThan(0));
		const text = await downloads.at(-1)?.text;
		downloads.length = 0;
		return text?.split(/\r?\n/);
	};

	// Assert
	expect(await lines(/^CSV \(shown columns\)/)).toEqual([
		'"name","type","constant"',
		'"co2_limit","primary_energy","20"',
		'"gas_cap","primary_energy","5"',
	]);
	expect(await lines(/^CSV \(all columns\)/)).toEqual([
		'"name","type","constant","mu","value","slack","binding"',
		'"co2_limit","primary_energy","20","-82.4","18.2","0","1"',
		'"gas_cap","primary_energy","5","0","","",""',
	]);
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
	expect(await screen.findByText(REASON)).toBeVisible();

	// Act
	await userEvent.unhover(badge);
	await waitFor(() => expect(screen.queryByText(REASON)).toBeNull());
	fireEvent.keyDown(cell("gas_cap", "name"), { key: "Enter" });

	// Assert
	expect(await screen.findByText(REASON)).toBeVisible();
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(document.querySelector(`.${editorPopupClass}`)).toBeNull();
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
	showMu();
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

test("a version no solve wrote reads no results and lists no mu, though a column choice names it", async () => {
	// Arrange
	const reads: URL[] = [];
	arrange({
		fields: { global_constraints: FIELDS },
		rows: { global_constraints: ROWS },
		resultsRunId: "r1",
	});
	showMu();
	server.use(
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.push(new URL(request.url));
			return results([APPLIED]);
		}),
	);

	// Act
	const { queryClient } = await open();

	// Assert
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	expect(leafColumns()).toEqual(["name", "type", "constant"]);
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

test("a global constraint a draft's rename reaches keeps its results, as mu does", async () => {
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
	localStorage.setItem(
		"conductor.columns.pypsa/global_constraints",
		JSON.stringify(["type", "constant", "mu", "bus"]),
	);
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
	await waitFor(() => expect(cell("co2_limit", "bus")).toHaveTextContent("Z9"));
	expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]);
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

test("Export does not wait for the results read while mu and its figures are hidden", async () => {
	// Arrange
	solved();
	hideMu();
	server.use(
		getGetNetworkResultsMockHandler(async () => {
			await delay("infinite");
			return results([APPLIED]);
		}),
	);

	// Act
	await open();

	// Assert
	expect(leafColumns()).toEqual(["name", "type", "constant"]);
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);
});

test("with mu hidden, CSV (all columns) waits for the results read and then holds them, while CSV (shown columns) does not wait", async () => {
	// Arrange
	solved();
	hideMu();
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getGetNetworkResultsMockHandler(async () => {
			await held;
			return results([APPLIED, NOT_APPLIED]);
		}),
	);
	await open();
	const exportButton = screen.getByRole("button", { name: "Export" });
	await waitFor(() => expect(exportButton).toBeEnabled());
	await userEvent.click(exportButton);
	const menu = within(await screen.findByRole("menu"));
	const all = menu.getByRole("menuitem", { name: /^CSV \(all columns\)/ });
	expect(all).toHaveAttribute("aria-disabled", "true");
	expect(
		menu.getByRole("menuitem", { name: /^CSV \(shown columns\)/ }),
	).not.toHaveAttribute("aria-disabled", "true");

	// Act
	release();
	await waitFor(() => expect(all).not.toHaveAttribute("aria-disabled", "true"));
	await userEvent.click(all);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/).slice(0, 2)).toEqual([
		'"name","type","constant","mu","value","slack","binding"',
		'"co2_limit","primary_energy","20","-82.4","18.2","0","1"',
	]);
});

test("Export waits while a read that failed after one that answered is tried again", async () => {
	// Arrange
	solved();
	const { queryClient } = await open();
	await waitFor(() =>
		expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]),
	);
	const results = (
		resolver: Parameters<typeof getGetNetworkResultsMockHandler>[0],
	) => server.use(getGetNetworkResultsMockHandler(resolver));
	const reread = () =>
		queryClient.refetchQueries({
			predicate: ({ queryKey }) => String(queryKey[0]).endsWith("/results"),
		});
	results(() => {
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
	});
	await act(async () => reread());
	await screen.findByRole("alert");
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);
	results(async () => {
		await delay("infinite");
		throw new Error("never answers");
	});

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
		fields: { global_constraints: FIELDS },
		rows: { global_constraints: ROWS },
		versionRows: { global_constraints: ROWS },
		currentVersion: "v9",
		versions: [
			version("v7", 7, "succeeded"),
			version("v8", 8, "not_run"),
			version("v9", 9, "not_run"),
		],
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v8/components/global_constraints`,
	});
	await screen.findByTestId(gridTestId.cell("co2_limit", "name"));

	// Assert
	const link = await screen.findByRole("link", { name: "Open v7" });
	const banner = link.closest<HTMLElement>("[role=status]") as HTMLElement;
	expect(banner).toHaveTextContent(
		"Results are for v7, the last version with results. v8 has not been solved.",
	);
	expect(link).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v7/components/global_constraints`,
	);
});

test("the name column widens for a Not applied badge, so the name beside it is not cut short", async () => {
	// Arrange
	solved();

	// Act
	await open();
	await within(cell("gas_cap", "name")).findByText("Not applied");

	// Assert
	const header = document.querySelector<HTMLElement>(
		'.ag-header-cell[col-id="name"]',
	);
	await waitFor(() =>
		expect(
			Number.parseFloat(header?.style.width ?? "0"),
		).toBeGreaterThanOrEqual(270),
	);
});

test("Export waits while the results read waits for the connection", async () => {
	// Arrange
	solved();
	const { queryClient } = await open();
	await waitFor(() =>
		expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]),
	);
	onTestFinished(() => onlineManager.setOnline(true));
	onlineManager.setOnline(false);

	// Act
	void queryClient.refetchQueries({
		predicate: ({ queryKey }) => String(queryKey[0]).endsWith("/results"),
	});

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeDisabled(),
	);
});

test("a version whose solve no longer reads as succeeded drops mu, its results and the Not applied badge", async () => {
	// Arrange
	solved();
	const { queryClient } = await open();
	await waitFor(() =>
		expect(figures("co2_limit")).toEqual(["-82.4", "18.2", "0", "Yes"]),
	);
	arrange({
		fields: { global_constraints: FIELDS },
		rows: { global_constraints: ROWS },
		outputs: { global_constraints: { ...SOLVED, status: "failed" } },
		resultsRunId: "r1",
		status: "succeeded",
		results: results([APPLIED, NOT_APPLIED]),
	});

	// Act
	await act(async () => queryClient.invalidateQueries());

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual(["name", "type", "constant"]),
	);
	expect(within(cell("gas_cap", "name")).queryByText("Not applied")).toBeNull();
});

const filteredOn = (
	figure = "binding",
	filter: object = { notKind: ["empty"] },
) =>
	`${PAGE}?filter=${encodeURIComponent(JSON.stringify({ [`result:${figure}`]: filter }))}`;

test("the address's filter on slack hides nothing until the results are read, then a constraint not applied", async () => {
	// Arrange
	solved();
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getGetNetworkResultsMockHandler(async () => {
			await held;
			return results([APPLIED, NOT_APPLIED]);
		}),
	);
	await renderWithRouter({
		initialLocation: filteredOn("slack", { is: "zero" }),
	});
	await screen.findByRole("button", { name: "Remove the slack filter" });
	expect(
		await screen.findByTestId(gridTestId.cell("gas_cap", "name")),
	).toBeVisible();

	// Act
	answer();

	// Assert
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("gas_cap", "name"))).toBeNull(),
	);
	expect(cell("co2_limit", "name")).toBeVisible();
});

test("the address's filter on binding reads a constraint not applied as Empty", async () => {
	// Arrange
	solved();

	// Act
	await renderWithRouter({ initialLocation: filteredOn() });

	// Assert
	await waitFor(() => {
		expect(cell("co2_limit", "name")).toBeVisible();
		expect(screen.queryByTestId(gridTestId.cell("gas_cap", "name"))).toBeNull();
	});
	expect(
		screen.getByRole("button", { name: /^Remove the binding/ }),
	).toBeVisible();
});

test.each([
	["binding", { notKind: ["empty"] }],
	["slack", { min: 0 }],
	["value", { is: "not_zero" }],
])(
	"the address's filter on %s stays and hides nothing when the results cannot be read",
	async (figure, filter) => {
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
		const { router } = await renderWithRouter({
			initialLocation: filteredOn(figure, filter),
		});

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
		// Not the grid's live region, which can say so while the grid starts.
		expect(
			screen.queryByText("No matching rows", { selector: "span" }),
		).toBeNull();
		expect(cell("co2_limit", "name")).toBeVisible();
		expect(cell("gas_cap", "name")).toBeVisible();
		expect(
			screen.getByRole("button", { name: `Remove the ${figure} filter` }),
		).toBeVisible();
		expect(router.history.location.href).toBe(filteredOn(figure, filter));
	},
);

test.each([
	["binding", { notKind: ["empty"] }],
	["slack", { min: 0 }],
	["value", { is: "not_zero" }],
])(
	"the address's filter on %s is dropped from a version with no solve",
	async (figure, filter) => {
		// Arrange
		arrange({
			fields: { global_constraints: FIELDS },
			rows: { global_constraints: ROWS },
		});

		// Act
		const { router } = await renderWithRouter({
			initialLocation: filteredOn(figure, filter),
		});

		// Assert
		await waitFor(() => {
			expect(cell("co2_limit", "name")).toBeVisible();
			expect(cell("gas_cap", "name")).toBeVisible();
		});
		expect(router.history.location.search).toBe("");
	},
);

test.each([
	["shown", showMu],
	["hidden by the view", hideMu],
])(
	"the address's filter on binding, with mu %s, hides nothing and survives a reveal until the results are read",
	async (_, choose) => {
		// Arrange
		solved();
		choose();
		let answer = () => {};
		const held = new Promise<void>((resolve) => {
			answer = resolve;
		});
		server.use(
			getGetNetworkResultsMockHandler(async () => {
				await held;
				return results([APPLIED, NOT_APPLIED]);
			}),
		);
		const path = filteredOn();
		const { router } = await renderWithRouter({ initialLocation: path });
		await screen.findByRole("button", { name: /^Remove the binding/ });

		// Act
		act(() =>
			useSaveVersion.getState().goTo({
				project: "gb",
				name: "zonal",
				type: "global_constraints",
				key: "co2_limit",
				field: "name",
			}),
		);

		// Assert
		await waitFor(() => expect(cell("co2_limit", "name")).toHaveFocus());
		expect(router.history.location.href).toBe(path);

		// Act
		answer();

		// Assert
		await waitFor(() => {
			expect(cell("co2_limit", "name")).toBeVisible();
			expect(
				screen.queryByTestId(gridTestId.cell("gas_cap", "name")),
			).toBeNull();
		});
		expect(router.history.location.href).toBe(path);
	},
);
