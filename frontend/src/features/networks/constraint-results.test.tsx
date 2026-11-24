import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { Constraint } from "@tz-ps-conductor/sdk/generated/model/constraint";
import type { ConstraintResult } from "@tz-ps-conductor/sdk/generated/model/constraintResult";
import type { GlobalConstraintResult } from "@tz-ps-conductor/sdk/generated/model/globalConstraintResult";
import type { NetworkResults } from "@tz-ps-conductor/sdk/generated/model/networkResults";
import {
	getGetNetworkMockHandler,
	getGetNetworkResultsMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetRunMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import { captureDownloads } from "#/test/download";
import { colouredText, expressionOf } from "#/test/expression";
import {
	capabilities,
	componentTypeDescription,
	field,
	network,
	run,
	version,
} from "#/test/fixtures";
import { headersOf, rowsOf } from "#/test/grid-text";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const NETWORK_PATH = "/projects/Iberia%202035/networks/iberia-base";

const WIND_SHARE: Constraint = {
	name: "wind_share",
	expression: 'sum(Generator[carrier="onwind"].p) >= 70000',
};
const SOLAR_CAP: Constraint = {
	name: "solar_cap",
	expression: 'Generator["PT-solar"].p_nom <= 5500',
};
const RAMP: Constraint = {
	name: "ccgt_ramp",
	expression: 'Generator[carrier="gas"].p <= 900',
};

const SINGLE: ConstraintResult[] = [
	{
		name: "wind_share",
		value: 74_120_500,
		slack: 3_308_500,
		dual: 0,
		binding: false,
	},
	{
		name: "solar_cap",
		value: 5500,
		slack: 0,
		dual: -12_400,
		binding: true,
	},
];

function byHour(values: (number | null)[], component: string | null = null) {
	return {
		component_type: component === null ? null : "Generator",
		component,
		total: values.reduce<number>((sum, value) => sum + (value ?? 0), 0),
		values,
	};
}

function perHour(values: number[]) {
	return { dimensions: ["time" as const], rows: [byHour(values)] };
}

function results(
	constraints: ConstraintResult[],
	globals: GlobalConstraintResult[] = [],
): NetworkResults {
	return {
		version_id: "v-7",
		objective: 1,
		snapshots: ["t1", "t2", "t3"],
		outputs: {},
		constraints,
		global_constraints: globals,
	};
}

function serveNetwork(
	constraints: Constraint[],
	solved: NetworkResults | undefined,
) {
	const reads: URL[] = [];
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-7",
				constraints,
				results_run_id: solved === undefined ? null : "r-1",
			}),
		),
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.push(new URL(request.url));
			return solved ?? results([]);
		}),
	);
	return reads;
}

async function openList() {
	await renderWithRouter({ initialLocation: NETWORK_PATH });
	await screen.findByRole("heading", { name: "Constraints" });
	return within(screen.getByRole("region", { name: "Constraints" }));
}

function itemOf(list: ReturnType<typeof within>, name: string) {
	const item = list.getByText(name).closest("li");
	if (item === null) {
		throw new Error(`No list item for ${name}`);
	}
	return item;
}

function resultsOf(item: HTMLElement) {
	return Object.fromEntries(
		[...item.querySelectorAll("dt")].map((term) => [
			term.textContent,
			term.nextElementSibling?.textContent,
		]),
	);
}

describe("the network page's Constraints list", () => {
	const downloads = captureDownloads();

	test("a solved network shows each constraint's value, slack, dual and binding beside its expression", async () => {
		// Arrange
		serveNetwork([WIND_SHARE, SOLAR_CAP], results(SINGLE));

		// Act
		const list = await openList();

		// Assert
		const wind = itemOf(list, "wind_share");
		await waitFor(() =>
			expect(resultsOf(wind)).toEqual({
				Value: "74,120,500",
				Slack: "3,308,500",
				Dual: "0",
				Binding: "No",
			}),
		);
		expect(
			within(wind).getByText(expressionOf(WIND_SHARE.expression)),
		).toBeVisible();
		expect(resultsOf(itemOf(list, "solar_cap"))).toEqual({
			Value: "5,500",
			Slack: "0",
			Dual: "-12,400",
			Binding: "Yes",
		});
	});

	test("a solved network's constraints name the run whose results they show", async () => {
		// Arrange
		serveNetwork([WIND_SHARE], results(SINGLE));
		server.use(
			getGetRunMockHandler(
				run("r-1", { status: "succeeded", solve_params: { mip_gap: 0.01 } }),
			),
		);

		// Act
		const list = await openList();

		// Assert
		const section = screen.getByRole("region", { name: "Constraints" });
		await waitFor(() =>
			expect(within(section).getByText(/^Results of run/)).toHaveTextContent(
				"Results of run r-1 · mip_gap 0.01",
			),
		);
		expect(list.getByText("wind_share")).toBeVisible();
	});

	test("a constraint with no dual, as in a mixed-integer solve, shows a dash", async () => {
		// Arrange
		serveNetwork(
			[SOLAR_CAP],
			results([{ ...(SINGLE[1] as ConstraintResult), dual: null }]),
		);

		// Act
		const list = await openList();

		// Assert
		await waitFor(() =>
			expect(resultsOf(itemOf(list, "solar_cap")).Dual).toBe("—"),
		);
	});

	test("each GlobalConstraint is listed with its value, slack, dual in its unit, and binding", async () => {
		// Arrange
		serveNetwork(
			[WIND_SHARE],
			results(
				[SINGLE[0] as ConstraintResult],
				[
					{
						name: "co2_limit",
						value: 18.2,
						slack: 0,
						dual: -82.4,
						binding: true,
						is_applied: true,
						detail: null,
					},
				],
			),
		);
		server.use(
			getGetFrameworkComponentTypeMockHandler(
				componentTypeDescription("GlobalConstraint", "global_constraints", {
					fields: [
						field("mu", {
							display_name: "Mu",
							unit: "currency/constant",
							is_output: true,
						}),
					],
				}),
			),
		);

		// Act
		const list = await openList();

		// Assert
		const global = await waitFor(() => itemOf(list, "co2_limit"));
		await waitFor(() =>
			expect(resultsOf(global)).toEqual({
				Value: "18.2",
				Slack: "0",
				Dual: "-82.4 currency/constant",
				Binding: "Yes",
			}),
		);
		expect(within(global).getByText("Global")).toBeVisible();
		expect(within(global).queryByRole("button")).toBeNull();
	});

	test("a GlobalConstraint the solve did not apply shows Not applied with its reason and no numbers", async () => {
		// Arrange
		serveNetwork(
			[WIND_SHARE],
			results(
				[SINGLE[0] as ConstraintResult],
				[
					{
						name: "co2_limit",
						value: null,
						slack: null,
						dual: null,
						binding: false,
						is_applied: false,
						detail: "No carrier has a co2_emissions other than 0.",
					},
				],
			),
		);

		// Act
		const list = await openList();

		// Assert
		const global = await waitFor(() => itemOf(list, "co2_limit"));
		expect(within(global).getByText("Not applied")).toBeVisible();
		expect(
			within(global).getByText("No carrier has a co2_emissions other than 0."),
		).toBeVisible();
		expect(resultsOf(global)).toEqual({
			Value: "",
			Slack: "",
			Dual: "",
			Binding: "",
		});
	});

	test("an unsolved network shows the expressions with empty numbers and reads no results", async () => {
		// Arrange
		const reads = serveNetwork([WIND_SHARE, SOLAR_CAP], undefined);

		// Act
		const list = await openList();

		// Assert
		const wind = itemOf(list, "wind_share");
		expect(
			within(wind).getByText(expressionOf(WIND_SHARE.expression)),
		).toBeVisible();
		expect(resultsOf(wind)).toEqual({
			Value: "",
			Slack: "",
			Dual: "",
			Binding: "",
		});
		expect(reads).toEqual([]);
	});

	test("editing a constraint, which clears the solve, empties the numbers beside the new expression", async () => {
		// Arrange
		serveNetwork([WIND_SHARE, SOLAR_CAP], results(SINGLE));
		let current = network("Iberia 2035", "iberia-base", {
			version_id: "v-7",
			constraints: [WIND_SHARE, SOLAR_CAP],
			results_run_id: "r-1",
		});
		server.use(
			getGetNetworkMockHandler(() => current),
			http.put(
				"*/projects/:project/networks/:name/constraints",
				async ({ request }) => {
					const body = (await request.json()) as {
						constraints: Constraint[];
					};
					current = {
						...current,
						version_id: "v-8",
						constraints: body.constraints,
						results_run_id: null,
					};
					return HttpResponse.json(version(8, "Saved constraints"));
				},
			),
		);
		const list = await openList();
		await waitFor(() =>
			expect(resultsOf(itemOf(list, "wind_share")).Value).toBe("74,120,500"),
		);
		await userEvent.click(
			list.getByRole("button", { name: "Edit wind_share" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Edit constraint",
		});
		const expression = within(dialog).getByLabelText("Expression");
		await userEvent.clear(expression);
		await userEvent.click(expression);
		await userEvent.paste('sum(Generator[carrier="onwind"].p) >= 1');

		// Act
		await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

		// Assert
		await waitFor(() =>
			expect(
				within(itemOf(list, "wind_share")).getByText(
					expressionOf('sum(Generator[carrier="onwind"].p) >= 1'),
				),
			).toBeVisible(),
		);
		expect(resultsOf(itemOf(list, "wind_share"))).toEqual({
			Value: "",
			Slack: "",
			Dual: "",
			Binding: "",
		});
	});

	test.each([
		{
			shape: "a row per timestep",
			cells: perHour([1, 0, 1]),
			summary: "Binding in 2 of 3 timesteps",
		},
		{
			shape: "one timestep",
			cells: perHour([1]),
			summary: "Binding in 1 of 1 timestep",
		},
		{
			shape: "a row per component",
			cells: {
				dimensions: ["components" as const],
				rows: [1, 0].map((total, index) => ({
					component_type: "Generator",
					component: `G${index}`,
					total,
					values: null,
				})),
			},
			summary: "Binding in 1 of 2 components",
		},
		{
			shape: "a cell where a component holds none",
			cells: {
				dimensions: ["components" as const, "time" as const],
				rows: [byHour([1, null, 0], "wind")],
			},
			summary: "Binding in 1 of 2 cells",
		},
		{
			shape: "thousands of timesteps",
			cells: perHour(Array.from({ length: 8760 }, () => 1)),
			summary: "Binding in 8,760 of 8,760 timesteps",
		},
	])(
		"a constraint with $shape shows a cell summary",
		async ({ cells, summary }) => {
			// Arrange
			serveNetwork(
				[RAMP],
				results([
					{
						name: "ccgt_ramp",
						value: perHour([1, 2, 3]),
						slack: perHour([1, 2, 3]),
						dual: perHour([4, 0, 2]),
						binding: cells,
					},
				]),
			);

			// Act
			const list = await openList();

			// Assert
			await waitFor(() =>
				expect(resultsOf(itemOf(list, "ccgt_ramp")).Binding).toContain(summary),
			);
		},
	);

	test("a per-cell constraint's cells sheet shows each timestep's value, slack, dual and binding", async () => {
		// Arrange
		serveNetwork(
			[RAMP],
			results([
				{
					name: "ccgt_ramp",
					value: perHour([800, 900, 850]),
					slack: perHour([100, 0, 50]),
					dual: perHour([0, -4, 0]),
					binding: perHour([0, 1, 0]),
				},
			]),
		);
		const list = await openList();
		const item = itemOf(list, "ccgt_ramp");

		// Act
		await userEvent.click(
			await within(item).findByRole("button", { name: "Cells" }),
		);
		const sheet = await screen.findByRole("dialog");
		await waitFor(() => expect(sheet.querySelector("[row-id]")).not.toBeNull());

		// Assert
		expect(headersOf(sheet)).toEqual([
			"Timestep",
			"Value",
			"Slack",
			"Dual",
			"Binding",
		]);
		expect(rowsOf(sheet)).toEqual([
			["t1", "800", "100", "0", ""],
			["t2", "900", "0", "-4", "Binding"],
			["t3", "850", "50", "0", ""],
		]);
	});

	test("a per-cell constraint's Download CSV holds every cell", async () => {
		// Arrange
		serveNetwork(
			[RAMP],
			results([
				{
					name: "ccgt_ramp",
					value: perHour([800, 900, 850]),
					slack: perHour([100, 0, 50]),
					dual: perHour([0, -4, 0]),
					binding: perHour([0, 1, 0]),
				},
			]),
		);
		const list = await openList();
		await userEvent.click(
			await within(itemOf(list, "ccgt_ramp")).findByRole("button", {
				name: "Cells",
			}),
		);

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Download CSV" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe("iberia-base-ccgt_ramp.csv");
		expect(await downloads[0]?.text).toBe(
			[
				"timestep,value,slack,dual,binding",
				"t1,800,100,0,0",
				"t2,900,0,-4,1",
				"t3,850,50,0,0",
			].join("\r\n"),
		);
	});

	test("a per-cell constraint the solve kept no cells of says its duals are not stored and offers no cells", async () => {
		// Arrange
		serveNetwork(
			[RAMP],
			results([
				{
					name: "ccgt_ramp",
					value: null,
					slack: null,
					dual: null,
					binding: { dimensions: ["time"], rows: [] },
				},
			]),
		);

		// Act
		const list = await openList();

		// Assert
		const item = itemOf(list, "ccgt_ramp");
		await waitFor(() =>
			expect(resultsOf(item).Binding).toBe("Duals not stored"),
		);
		expect(within(item).queryByRole("button", { name: "Cells" })).toBeNull();
	});

	test("where storage keeps no run values a per-cell constraint missing from the results says why", async () => {
		// Arrange
		serveNetwork([SOLAR_CAP, RAMP], results([SINGLE[1] as ConstraintResult]));
		server.use(
			getGetCapabilitiesMockHandler({
				...capabilities(),
				run_measures: {
					is_available: false,
					reason: "storage-keeps-no-measures",
					detail: "This storage keeps no run values.",
				},
			}),
		);

		// Act
		const list = await openList();

		// Assert
		const ramp = itemOf(list, "ccgt_ramp");
		expect(
			await within(ramp).findByText("This storage keeps no run values."),
		).toBeVisible();
		expect(
			within(itemOf(list, "solar_cap")).queryByText(/keeps no/),
		).toBeNull();
	});

	test("a failed read of the results shows the problem's detail", async () => {
		// Arrange
		serveNetwork([SOLAR_CAP], results([]));
		server.use(
			http.get("*/projects/:project/networks/:name/results", () =>
				problemResponse(500, "internal-error", "The store is down."),
			),
		);

		// Act
		const list = await openList();

		// Assert
		expect(await list.findByText("The store is down.")).toBeVisible();
	});
});

describe("the version page's Constraints list", () => {
	const V3 = version(3, "Results of run 3f2a91c4", {
		version_id: "v-3",
		status: "succeeded",
	});

	function serveVersion(solved: boolean) {
		const reads: URL[] = [];
		const body = network("Iberia 2035", "iberia-base", {
			version_id: "v-3",
			constraints: [WIND_SHARE, SOLAR_CAP],
		});
		server.use(
			getGetNetworkMockHandler(({ request }) =>
				new URL(request.url).searchParams.get("version") === "v-3"
					? body
					: network("Iberia 2035", "iberia-base", { version_id: "v-4" }),
			),
			getListNetworkVersionsMockHandler({ items: [V3] }),
			getGetNetworkVersionMockHandler(V3),
			http.get("*/projects/:project/networks/:name/results", ({ request }) => {
				reads.push(new URL(request.url));
				return solved
					? HttpResponse.json(results(SINGLE))
					: problemResponse(
							409,
							"network-not-solved",
							"The version carries no results.",
						);
			}),
		);
		return reads;
	}

	async function openVersion() {
		await renderWithRouter({
			initialLocation: `${NETWORK_PATH}/versions/v-3`,
		});
		await screen.findByRole("heading", { level: 1 });
		return within(await screen.findByRole("region", { name: "Constraints" }));
	}

	test("shows the constraints and their numbers at that version, read-only", async () => {
		// Arrange
		const reads = serveVersion(true);

		// Act
		const list = await openVersion();

		// Assert
		const solar = itemOf(list, "solar_cap");
		await waitFor(() =>
			expect(resultsOf(solar)).toEqual({
				Value: "5,500",
				Slack: "0",
				Dual: "-12,400",
				Binding: "Yes",
			}),
		);
		expect(
			within(solar).getByText(expressionOf(SOLAR_CAP.expression)),
		).toBeVisible();
		expect(reads.at(-1)?.searchParams.get("version")).toBe("v-3");
		expect(list.queryByRole("button", { name: "Add constraint" })).toBeNull();
		expect(list.queryByRole("button", { name: "Edit solar_cap" })).toBeNull();
		expect(list.queryByRole("button", { name: "Delete solar_cap" })).toBeNull();
	});

	test("colours each constraint's expression by class", async () => {
		// Arrange
		serveVersion(true);

		// Act
		const list = await openVersion();

		// Assert
		const expression = await within(itemOf(list, "solar_cap")).findByText(
			expressionOf(SOLAR_CAP.expression),
		);
		expect(colouredText(expression)).toEqual([
			["type", "Generator"],
			["value", '"PT-solar"'],
			["attribute", "p_nom"],
			["value", "5500"],
		]);
	});

	test("shows the numbers empty where the version holds no solve", async () => {
		// Arrange
		const reads = serveVersion(false);

		// Act
		const list = await openVersion();

		// Assert
		expect(resultsOf(itemOf(list, "solar_cap"))).toEqual({
			Value: "",
			Slack: "",
			Dual: "",
			Binding: "",
		});
		await waitFor(() => expect(reads).not.toHaveLength(0));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(list.queryByText(/no results/)).toBeNull();
	});
});

describe("the run page", () => {
	test("links its Output version card to the Constraints at that version", async () => {
		// Arrange
		const ID = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
		server.use(
			http.get("*/runs/:id", () =>
				HttpResponse.json({
					id: ID,
					status: "succeeded",
					submitted_at: "2026-10-07T14:02:11Z",
					network: {
						project: "Iberia 2035",
						name: "iberia-base",
						version_id: "v-9",
					},
					output_version_id: "v-10",
					method: "optimize",
					solve_params: {},
					warnings: [],
				}),
			),
			getGetNetworkMockHandler(
				network("Iberia 2035", "iberia-base", { version_id: "v-10" }),
			),
			getListNetworkVersionsMockHandler({
				items: [version(10, "Results", { version_id: "v-10" })],
			}),
			getGetNetworkVersionMockHandler(version(10, "Results")),
		);

		// Act
		await renderWithRouter({ initialLocation: `/runs/${ID}` });
		const output = await screen.findByRole("region", {
			name: "Output version",
		});

		// Assert
		expect(
			await within(output).findByRole("link", { name: "Constraints" }),
		).toHaveAttribute("href", `${NETWORK_PATH}/versions/v-10`);
		expect(screen.queryByRole("tab", { name: "Constraints" })).toBeNull();
	});
});
