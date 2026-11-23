import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ComponentOutputs } from "@tz-ps-conductor/sdk/generated/model/componentOutputs";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { afterEach, describe, expect, test } from "vitest";
import {
	capabilities,
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
	runPage,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { LABELS } from "#/test/series";
import { server } from "#/test/server";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", { display_name: "Bus", value_type: "string", required: true }),
		field("p_nom", { display_name: "P Nom", default_rank: 1 }),
		field("p_max_pu", { display_name: "P Max Pu", default_rank: 2 }),
		field("committable", {
			display_name: "Committable",
			value_type: "bool",
			group: "unit_commitment",
		}),
		field("start_up_cost", {
			display_name: "Start Up Cost",
			default: 0,
			group: "unit_commitment",
		}),
		field("shut_down_cost", {
			display_name: "Shut Down Cost",
			default: 0,
			group: "unit_commitment",
		}),
		field("p_nom_opt", {
			display_name: "P Nom Opt",
			is_output: true,
			paired_input: "p_nom",
			default_rank: 4,
		}),
		field("mu_upper", {
			display_name: "Mu Upper",
			is_output: true,
			paired_input: "p_max_pu",
		}),
		field("p", { display_name: "P", is_output: true, default_rank: 3 }),
		field("status", {
			display_name: "Status",
			is_output: true,
			group: "unit_commitment",
		}),
		field("start_up", {
			display_name: "Start Up",
			is_output: true,
			group: "unit_commitment",
		}),
		field("shut_down", {
			display_name: "Shut Down",
			is_output: true,
			group: "unit_commitment",
		}),
	],
});

const LINE = componentTypeDescription("Line", "lines", {
	fields: [
		field("bus0", {
			display_name: "Bus0",
			value_type: "string",
			required: true,
		}),
		field("s_max_pu", { display_name: "S Max Pu", default_rank: 1 }),
		field("mu_upper", {
			display_name: "Mu Upper",
			is_output: true,
			paired_input: "s_max_pu",
		}),
		field("p0", { display_name: "P0", is_output: true, default_rank: 2 }),
		field("p1", { display_name: "P1", is_output: true, default_rank: 3 }),
	],
});

type Values = Record<string, number | boolean | string>;

const SOLVED = (
	values: Record<string, Record<string, number>>,
): ComponentOutputs => ({
	status: "succeeded",
	values,
	series: {},
});

function arrange(
	description: ComponentTypeDescription,
	rows: Values[],
	outputs: ComponentOutputs,
	inputSeries: Record<string, Record<string, number>> = {},
) {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-8",
		timesteps: LABELS,
		component_counts: { [description.url_token]: rows.length },
	});
	const components = rows.map((row, index) =>
		component(description.component_type, `row-${index}`, row),
	);
	server.use(
		getGetCapabilitiesMockHandler(capabilities("kept")),
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary(description.component_type, description.url_token),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(description),
		getListComponentsMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("outputs") === "true"
				? componentPage(components, { versionId: "v-8", outputs })
				: componentPage(components, { versionId: "v-8" }),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-8",
			series: { [description.url_token]: inputSeries },
		}),
		getListRunsMockHandler(runPage([])),
	);
}

const OUTPUTS = ["p", "p_nom_opt", "mu_upper", "p0", "p1"];
const UNIT_COMMITMENT = ["status", "start_up", "shut_down"];

const findGrid = () => screen.findByText("row-0");

const columns = () =>
	[...document.querySelectorAll("[role=columnheader][col-id]")]
		.sort(
			(a, b) =>
				Number(a.getAttribute("aria-colindex")) -
				Number(b.getAttribute("aria-colindex")),
		)
		.map((header) => header.getAttribute("col-id"));

afterEach(() => {
	localStorage.clear();
});

describe("output column order", () => {
	test("Outputs only on a generator lists the ranked outputs first, then the unranked", async () => {
		// Arrange
		arrange(
			GENERATOR,
			[{ bus: "ES1", p_nom: 10 }],
			SOLVED({ "row-0": { p_nom_opt: 1, mu_upper: 2 } }),
		);
		await renderComponentGrid("generators");
		await findGrid();
		await userEvent.click(
			await screen.findByRole("button", { name: /^Columns/ }),
		);
		const picker = within(
			await screen.findByRole("dialog", { name: "Columns" }),
		);

		// Act
		await userEvent.click(picker.getByRole("button", { name: "Outputs only" }));

		// Assert
		await waitFor(() => expect(columns()).toContain("mu_upper"));
		expect(columns().filter((id) => OUTPUTS.includes(id ?? ""))).toEqual([
			"p",
			"p_nom_opt",
			"mu_upper",
		]);
	});

	test("Outputs only on a line lists P0 then P1 before the unranked outputs", async () => {
		// Arrange
		arrange(LINE, [{ bus0: "ES1" }], SOLVED({ "row-0": { mu_upper: 2 } }));
		await renderComponentGrid("lines");
		await findGrid();
		await userEvent.click(
			await screen.findByRole("button", { name: /^Columns/ }),
		);
		const picker = within(
			await screen.findByRole("dialog", { name: "Columns" }),
		);

		// Act
		await userEvent.click(picker.getByRole("button", { name: "Outputs only" }));

		// Assert
		await waitFor(() => expect(columns()).toContain("mu_upper"));
		expect(columns().filter((id) => OUTPUTS.includes(id ?? ""))).toEqual([
			"p0",
			"p1",
			"mu_upper",
		]);
	});

	test("a committable generator shows Status, Start Up and Shut Down by default", async () => {
		// Arrange
		arrange(
			GENERATOR,
			[{ bus: "ES1", p_nom: 10, committable: true }],
			SOLVED({ "row-0": { status: 1, start_up: 0, shut_down: 0 } }),
		);

		// Act
		await renderComponentGrid("generators");
		await findGrid();

		// Assert
		expect(columns()).toEqual(
			expect.arrayContaining(["status", "start_up", "shut_down"]),
		);
	});

	test("Outputs only on a committable generator lists Status, Start Up and Shut Down before the other unranked outputs", async () => {
		// Arrange
		arrange(
			GENERATOR,
			[{ bus: "ES1", p_nom: 10, committable: true }],
			SOLVED({
				"row-0": {
					p_nom_opt: 1,
					mu_upper: 2,
					status: 1,
					start_up: 0,
					shut_down: 0,
				},
			}),
		);
		await renderComponentGrid("generators");
		await findGrid();
		await userEvent.click(
			await screen.findByRole("button", { name: /^Columns/ }),
		);
		const picker = within(
			await screen.findByRole("dialog", { name: "Columns" }),
		);

		// Act
		await userEvent.click(picker.getByRole("button", { name: "Outputs only" }));

		// Assert
		await waitFor(() => expect(columns()).toContain("mu_upper"));
		expect(
			columns().filter((id) =>
				[...OUTPUTS, ...UNIT_COMMITMENT].includes(id ?? ""),
			),
		).toEqual([
			"p",
			"p_nom_opt",
			"status",
			"start_up",
			"shut_down",
			"mu_upper",
		]);
	});

	test("Start Up's header says it is not an event when the start-up cost is 0, and says nothing when it is not", async () => {
		// Arrange
		const solved = SOLVED({
			"row-0": { status: 1, start_up: 1, shut_down: 0 },
		});
		arrange(GENERATOR, [{ bus: "ES1", committable: true }], solved);

		// Act
		await renderComponentGrid("generators");
		await findGrid();

		// Assert
		expect(
			await screen.findByTitle("Not events: the start-up cost is 0."),
		).toBeInTheDocument();
		expect(
			screen.getByTitle("Not events: the shut-down cost is 0."),
		).toBeInTheDocument();
	});

	test("Start Up's header has no note when a start-up cost is charged", async () => {
		// Arrange
		const solved = SOLVED({
			"row-0": { status: 1, start_up: 1, shut_down: 0 },
		});
		arrange(
			GENERATOR,
			[{ bus: "ES1", committable: true, start_up_cost: 50 }],
			solved,
		);

		// Act
		await renderComponentGrid("generators");
		await findGrid();

		// Assert
		await screen.findByTitle("Not events: the shut-down cost is 0.");
		expect(
			screen.queryByTitle("Not events: the start-up cost is 0."),
		).toBeNull();
	});

	test("Start Up's header has no note when the start-up cost is a series", async () => {
		// Arrange
		const solved = SOLVED({
			"row-0": { status: 1, start_up: 1, shut_down: 0 },
		});
		arrange(GENERATOR, [{ bus: "ES1", committable: true }], solved, {
			start_up_cost: { "row-0": 4 },
		});

		// Act
		await renderComponentGrid("generators");
		await findGrid();

		// Assert
		await screen.findByTitle("Not events: the shut-down cost is 0.");
		expect(
			screen.queryByTitle("Not events: the start-up cost is 0."),
		).toBeNull();
	});

	test("a generator that is not committable leaves them out by default", async () => {
		// Arrange
		arrange(
			GENERATOR,
			[{ bus: "ES1", p_nom: 10 }],
			SOLVED({ "row-0": { p_nom_opt: 1 } }),
		);

		// Act
		await renderComponentGrid("generators");
		await findGrid();

		// Assert
		expect(columns()).not.toContain("status");
	});
});
