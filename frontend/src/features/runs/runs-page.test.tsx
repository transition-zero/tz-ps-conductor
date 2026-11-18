import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { RunComparison } from "@tz-ps-conductor/sdk/generated/model/runComparison";
import type { RunComparisonQuery } from "@tz-ps-conductor/sdk/generated/model/runComparisonQuery";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import {
	capabilities,
	network,
	networkPage,
	pypsaConstraintVocabulary,
	run,
	runPage,
} from "#/test/fixtures";
import { findGrid, headersOf, rowsOf } from "#/test/grid-text";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";
import { server } from "#/test/server";

const FIRST = "11111111-aaaa-4bbb-8ccc-000000000001";
const SECOND = "22222222-aaaa-4bbb-8ccc-000000000002";
const QUEUED = "33333333-aaaa-4bbb-8ccc-000000000003";

function succeeded(id: string, project: string, name: string) {
	return run(id, {
		status: "succeeded",
		network: { project, name, version_id: "v-1" },
		finished_at: "2026-10-07T14:06:40Z",
	});
}

const RUNS = [
	run(QUEUED, { network: { project: "Iberia 2035", name: "iberia-base" } }),
	succeeded(SECOND, "Nordics", "nordic-wind"),
	succeeded(FIRST, "Iberia 2035", "iberia-base"),
];

function arrangeNetworks() {
	server.use(
		getListNetworksMockHandler(({ params }) =>
			networkPage(
				params.project === "Nordics"
					? [network("Nordics", "nordic-wind")]
					: [network("Iberia 2035", "iberia-base")],
			),
		),
	);
}

describe("Runs page", () => {
	test("lists every run with its network", async () => {
		// Arrange
		server.use(getListRunsMockHandler(runPage(RUNS)));

		// Act
		await renderWithRouter({ initialLocation: "/runs" });

		// Assert
		const table = await findGrid();
		expect(headersOf(table)).toEqual([
			"Choose",
			"Status",
			"Method",
			"Network",
			"Project",
			"When",
			"Objective",
			"Run",
		]);
		expect(rowsOf(table).map((cells) => cells[3])).toEqual([
			"iberia-base",
			"nordic-wind",
			"iberia-base",
		]);
		expect(
			within(table).getByRole("link", { name: "nordic-wind" }),
		).toHaveAttribute("href", "/projects/Nordics/networks/nordic-wind");
		expect(
			within(table).getAllByRole("link", { name: /View (results|log)/ }),
		).toHaveLength(RUNS.length);
	});

	test("names each run's method as its network's framework labels it", async () => {
		// Arrange
		arrangeNetworks();
		server.use(
			getListRunsMockHandler(
				runPage([
					{ ...succeeded(SECOND, "Nordics", "nordic-wind"), method: "pf" },
					{
						...succeeded(FIRST, "Iberia 2035", "iberia-base"),
						method: "fix_optimal_capacities",
					},
					run(QUEUED),
				]),
			),
		);

		// Act
		await renderWithRouter({ initialLocation: "/runs" });

		// Assert
		const table = await findGrid();
		await within(table).findByText("Fix optimal capacities");
		expect(rowsOf(table).map((cells) => cells[2])).toEqual([
			"Power flow",
			"Fix optimal capacities",
			"optimize",
		]);
	});

	test("a run that fixed capacities cannot be chosen to compare, and its link opens the run, since it holds no results", async () => {
		// Arrange
		arrangeNetworks();
		server.use(
			getListRunsMockHandler(
				runPage([
					{
						...succeeded(FIRST, "Iberia 2035", "iberia-base"),
						method: "fix_optimal_capacities",
					},
					succeeded(SECOND, "Nordics", "nordic-wind"),
				]),
			),
		);

		// Act
		await renderWithRouter({ initialLocation: "/runs" });

		// Assert
		const table = await findGrid();
		expect(
			await within(table).findByRole("link", { name: /View run/ }),
		).toHaveAttribute("href", `/runs/${FIRST}`);
		expect(
			within(table).queryByRole("checkbox", {
				name: `Choose run ${FIRST.slice(0, 8)}`,
			}),
		).toBeNull();
		expect(
			within(table).getByRole("checkbox", {
				name: `Choose run ${SECOND.slice(0, 8)}`,
			}),
		).toBeInTheDocument();
	});

	test("two finished runs chosen open their comparison, in the order chosen", async () => {
		// Arrange
		const asked: RunComparisonQuery[] = [];
		server.use(
			getListRunsMockHandler(runPage(RUNS)),
			getGetCapabilitiesMockHandler(capabilities()),
			getGetFrameworkConstraintVocabularyMockHandler(
				pypsaConstraintVocabulary(),
			),
			http.post("*/runs\\:compare", async ({ request }) => {
				const query = (await request.json()) as RunComparisonQuery;
				asked.push(query);
				const body: RunComparison = {
					runs: [],
					timesteps: [],
					group_by: [],
					measures: [],
					derived_values: [],
				};
				return HttpResponse.json(body);
			}),
		);
		await renderWithRouter({ initialLocation: "/runs" });
		const table = await findGrid();
		const compare = screen.getByRole("button", { name: "Compare" });
		expect(compare).toBeDisabled();
		expect(
			within(table).queryByRole("checkbox", {
				name: `Choose run ${QUEUED.slice(0, 8)}`,
			}),
		).toBeNull();

		// Act
		await userEvent.click(
			within(table).getByRole("checkbox", {
				name: `Choose run ${FIRST.slice(0, 8)}`,
			}),
		);
		await userEvent.click(
			within(table).getByRole("checkbox", {
				name: `Choose run ${SECOND.slice(0, 8)}`,
			}),
		);
		await userEvent.click(compare);

		// Assert
		expect(
			await screen.findByRole("heading", { name: "Compare runs" }),
		).toBeVisible();
		expect(asked[0]?.runs).toEqual([FIRST, SECOND]);
	});

	test("an eleventh run cannot be chosen once ten are", async () => {
		// Arrange
		const many = Array.from({ length: 11 }, (_, index) =>
			succeeded(
				`${String(index + 10).padStart(8, "0")}-aaaa-4bbb-8ccc-000000000000`,
				"Nordics",
				`network-${index}`,
			),
		);
		server.use(getListRunsMockHandler(runPage(many)));
		await renderWithRouter({ initialLocation: "/runs" });
		const table = await findGrid();
		const boxes = within(table).getAllByRole("checkbox");

		// Act
		for (const box of boxes.slice(0, 10)) {
			await userEvent.click(box);
		}

		// Assert
		expect(boxes[10]).toHaveAttribute("data-disabled");
		expect(boxes[0]).not.toHaveAttribute("data-disabled");
		expect(screen.getByRole("button", { name: "Compare" })).toBeEnabled();
	});
});
