import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ComponentOutputs } from "@tz-ps-conductor/sdk/generated/model/componentOutputs";
import {
	getGetNetworkMockHandler,
	getGetNetworkOutputSeriesItemMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { afterEach, describe, expect, test } from "vitest";
import { writeSeriesDraft } from "#/features/components/draft/store";
import { gridTestId } from "#/lib/data-grid/testing";
import { storeDraft } from "#/test/draft";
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
	run,
	runPage,
	version,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { LABELS, stat } from "#/test/series";
import { server } from "#/test/server";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", { display_name: "Bus", value_type: "string", required: true }),
		field("p_nom", {
			display_name: "P Nom",
			unit: "MW",
			default: 0,
			group: "capacity",
			default_rank: 1,
		}),
		field("p_nom_opt", {
			display_name: "P Nom Opt",
			unit: "MW",
			is_output: true,
			group: "capacity",
			paired_input: "p_nom",
			default_rank: 2,
		}),
		field("p_max_pu", {
			display_name: "P Max Pu",
			default: 1,
			group: "operation",
			series_support: "optional",
		}),
		field("mu_upper", {
			display_name: "Mu Upper",
			is_output: true,
			group: "operation",
			paired_input: "p_max_pu",
		}),
		field("p", {
			display_name: "P",
			unit: "MW",
			is_output: true,
			group: "results",
			series_support: "optional",
		}),
	],
});

const GENERATORS = [
	component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 }),
	component("Generator", "ES1-ccgt", { bus: "ES1", p_nom: 3450 }),
];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: {
		"ES1-solar": { p_nom_opt: 4800, mu_upper: 12 },
		"ES1-ccgt": { p_nom_opt: 3600, mu_upper: 7 },
	},
	series: { "ES1-ccgt": { p: 3 } },
};

const UNSOLVED: ComponentOutputs = {
	status: "not_run",
	values: {},
	series: {},
};

const OUTPUT_TINT = "bg-primary/5";
const COLUMNS_KEY = "conductor.columns.PyPSA/generators";

interface Arrangement {
	outputs?: ComponentOutputs;
	history?: "kept" | "one version";
	runs?: ReturnType<typeof run>[];
	shown?: string[] | null;
	resultsRunId?: string;
}

function arrange({
	outputs = SOLVED,
	history = "kept",
	runs = [],
	shown = ["bus", "p_nom", "p_nom_opt", "mu_upper", "p"],
	resultsRunId,
}: Arrangement = {}) {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-8",
		results_run_id: resultsRunId ?? null,
		timesteps: LABELS,
		component_counts: { generators: GENERATORS.length },
	});
	const reads: { outputs: string | null }[] = [];
	server.use(
		getGetCapabilitiesMockHandler(capabilities(history)),
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(GENERATOR),
		getListComponentsMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("outputs");
			reads.push({ outputs: asked });
			return asked === "true"
				? componentPage(GENERATORS, { versionId: "v-8", outputs })
				: componentPage(GENERATORS, { versionId: "v-8" });
		}),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		getListRunsMockHandler(runPage(runs)),
		getGetNetworkVersionMockHandler(version(5, "Solved")),
		getGetNetworkOutputSeriesItemMockHandler({
			version_id: "v-8",
			timesteps: LABELS,
			values: [1, 2, 3],
		}),
	);
	if (shown !== null) {
		localStorage.setItem(COLUMNS_KEY, JSON.stringify(shown));
	}
	return reads;
}

const cell = (row: string, column: string) =>
	screen.findByTestId(gridTestId.cell(row, column));

const header = (column: string) =>
	screen.queryByTestId(gridTestId.headerCell(column));

const resultsSwitch = () => screen.findByRole("switch", { name: "Results" });

async function openPicker() {
	await userEvent.click(
		await screen.findByRole("button", { name: /^Columns/ }),
	);
	return within(await screen.findByRole("dialog", { name: "Columns" }));
}

afterEach(() => {
	localStorage.clear();
});

describe("output columns in the editable grid", () => {
	test("a solved type shows its ticked outputs, tinted and not editable", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();

		// Act
		const output = await cell("ES1-ccgt", "p_nom_opt");

		// Assert
		expect(output).toHaveTextContent("3,600");
		expect(output).toHaveClass(OUTPUT_TINT);
		expect(await cell("ES1-solar", "mu_upper")).toHaveTextContent("12");

		// Act
		await userEvent.dblClick(output);

		// Assert
		expect(
			screen.queryByRole("textbox", { name: /^Filter/ }),
		).toBeInTheDocument();
		expect(screen.getAllByRole("textbox")).toHaveLength(1);

		// Act
		await userEvent.dblClick(await cell("ES1-ccgt", "p_nom"));

		// Assert
		await waitFor(() => expect(screen.getAllByRole("textbox")).toHaveLength(2));
	});

	test("a solved type names the run whose results it shows, with that run's options", async () => {
		// Arrange
		arrange({ resultsRunId: "run-2" });
		server.use(
			getGetRunMockHandler(
				run("run-2", {
					status: "succeeded",
					solve_params: { algorithm: "ipm" },
				}),
			),
		);

		// Act
		await renderComponentGrid();

		// Assert
		const named = await screen.findByText(/^Results of run/);
		await waitFor(() =>
			expect(named).toHaveTextContent("Results of run run-2 · algorithm ipm"),
		);
		expect(within(named).getByRole("link", { name: "run-2" })).toHaveAttribute(
			"href",
			"/runs/run-2",
		);
	});

	test("Outputs only in the column picker leaves the outputs and the required columns", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		await cell("ES1-ccgt", "p_nom");
		const picker = await openPicker();

		// Act
		await userEvent.click(picker.getByRole("button", { name: "Outputs only" }));

		// Assert
		await waitFor(() => expect(header("p_nom")).not.toBeInTheDocument());
		expect(header("bus")).toBeInTheDocument();
		for (const output of ["p_nom_opt", "mu_upper", "p"]) {
			expect(header(output)).toBeInTheDocument();
		}
	});

	test("Outputs only on an unsolved type turns the results on", async () => {
		// Arrange
		arrange({ outputs: UNSOLVED });
		await renderComponentGrid();
		await cell("ES1-ccgt", "p_nom");
		const picker = await openPicker();

		// Act
		await userEvent.click(picker.getByRole("button", { name: "Outputs only" }));

		// Assert
		await waitFor(() => expect(header("p_nom_opt")).toBeInTheDocument());
		expect(await resultsSwitch()).toBeChecked();
	});

	test("an unsolved type opens with no output columns, the switch off and the banner kept", async () => {
		// Arrange
		arrange({
			outputs: UNSOLVED,
			runs: [
				run("run-2", { status: "failed", output_version_id: "v-6" }),
				run("run-1", { status: "succeeded", output_version_id: "v-5" }),
			],
		});

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("3,450");
		expect(header("p_nom_opt")).not.toBeInTheDocument();
		expect(header("mu_upper")).not.toBeInTheDocument();
		expect(await resultsSwitch()).not.toBeChecked();
		const banner = await screen.findByRole("status");
		expect(banner).toHaveTextContent("Results are for v5");
		expect(within(banner).getByRole("link", { name: "v5" })).toHaveAttribute(
			"href",
			"/projects/Iberia%202035/networks/iberia-base/components/generators?version=v-5",
		);
	});

	test("a solved type opens with its ticked outputs and the switch on", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom", "p_nom_opt"] });

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-ccgt", "p_nom_opt")).toHaveTextContent("3,600");
		expect(header("mu_upper")).not.toBeInTheDocument();
		expect(await resultsSwitch()).toBeChecked();
	});

	test("the switch is a real switch, named Results", async () => {
		// Arrange
		arrange();

		// Act
		await renderComponentGrid();

		// Assert
		expect(
			await screen.findByRole("switch", { name: "Results" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Results" }),
		).not.toBeInTheDocument();
	});

	test("a flip holds for the visit, is not stored and resets on a new visit", async () => {
		// Arrange
		arrange({ outputs: UNSOLVED });
		const first = await renderComponentGrid();
		await cell("ES1-ccgt", "p_nom");

		// Act
		await userEvent.click(await resultsSwitch());

		// Assert
		expect(await cell("ES1-ccgt", "p_nom_opt")).toHaveTextContent("—");
		expect(await resultsSwitch()).toBeChecked();

		// Act
		const picker = await openPicker();
		await userEvent.click(picker.getByRole("checkbox", { name: "Show P Nom" }));

		// Assert
		await waitFor(() => expect(header("p_nom")).not.toBeInTheDocument());
		expect(header("p_nom_opt")).toBeInTheDocument();
		expect(await resultsSwitch()).toBeChecked();
		expect(
			Object.keys(localStorage).filter((key) => key.includes("results")),
		).toEqual([]);

		// Act
		first.unmount();
		await renderComponentGrid();

		// Assert
		expect(await resultsSwitch()).not.toBeChecked();
		expect(header("p_nom_opt")).not.toBeInTheDocument();
	});

	test("a flip lasts only until the solve state changes", async () => {
		// Arrange
		arrange();
		let outputs: ComponentOutputs = SOLVED;
		server.use(
			getListComponentsMockHandler(() =>
				componentPage(GENERATORS, { versionId: "v-8", outputs }),
			),
		);
		const { queryClient } = await renderComponentGrid();
		await cell("ES1-ccgt", "p_nom_opt");
		await userEvent.click(await resultsSwitch());
		await waitFor(() => expect(header("p_nom_opt")).not.toBeInTheDocument());

		// Act
		outputs = UNSOLVED;
		await queryClient.invalidateQueries();

		// Assert
		await waitFor(async () => expect(await resultsSwitch()).not.toBeChecked());

		// Act
		outputs = SOLVED;
		await queryClient.invalidateQueries();

		// Assert
		expect(await cell("ES1-ccgt", "p_nom_opt")).toHaveTextContent("3,600");
		expect(await resultsSwitch()).toBeChecked();
	});

	test("no banner where the storage keeps one version", async () => {
		// Arrange
		arrange({
			outputs: UNSOLVED,
			history: "one version",
			runs: [run("run-1", { status: "succeeded", output_version_id: "v-5" })],
		});

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("3,450");
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	test("no banner for a network no run has solved, nor for a solved version", async () => {
		// Arrange
		arrange({ outputs: UNSOLVED });
		const unsolved = await renderComponentGrid();
		await cell("ES1-ccgt", "p_nom");

		// Assert
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
		unsolved.unmount();

		// Arrange
		arrange({
			runs: [run("run-1", { status: "succeeded", output_version_id: "v-5" })],
		});

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-ccgt", "p_nom_opt")).toHaveTextContent("3,600");
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	test("an edit blanks that row's outputs only", async () => {
		// Arrange
		arrange();
		storeDraft([
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 4000 },
				before: { p_nom: 3450 },
			},
		]);

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("4,000");
		expect(await cell("ES1-ccgt", "p_nom_opt")).toHaveTextContent("—");
		expect(await cell("ES1-ccgt", "mu_upper")).toHaveTextContent("—");
		expect(await cell("ES1-solar", "p_nom_opt")).toHaveTextContent("4,800");
	});

	test("a series edit blanks that row's outputs only", async () => {
		// Arrange
		arrange();
		writeSeriesDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-8",
			changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
		});

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-solar", "p_nom_opt")).toHaveTextContent("—");
		expect(await cell("ES1-ccgt", "p_nom_opt")).toHaveTextContent("3,600");
	});

	test("the switch hides every output and shows the same ones again", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom", "p_nom_opt", "p"] });
		await renderComponentGrid();
		await cell("ES1-ccgt", "p_nom_opt");
		expect(await resultsSwitch()).toBeChecked();

		// Act
		await userEvent.click(await resultsSwitch());

		// Assert
		await waitFor(() => expect(header("p_nom_opt")).not.toBeInTheDocument());
		expect(header("p")).not.toBeInTheDocument();
		expect(header("p_nom")).toBeInTheDocument();
		expect(await resultsSwitch()).not.toBeChecked();

		// Act
		await userEvent.click(await resultsSwitch());

		// Assert
		expect(await cell("ES1-ccgt", "p_nom_opt")).toHaveTextContent("3,600");
		expect(header("p")).toBeInTheDocument();
		expect(header("mu_upper")).not.toBeInTheDocument();
	});

	test("ticking an output turns the switch on", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom", "p_nom_opt"] });
		await renderComponentGrid();
		await userEvent.click(await resultsSwitch());
		await waitFor(() => expect(header("p_nom_opt")).not.toBeInTheDocument());
		const picker = await openPicker();

		// Act
		await userEvent.click(
			picker.getByRole("checkbox", { name: "Show Mu Upper" }),
		);

		// Assert
		expect(await cell("ES1-ccgt", "mu_upper")).toHaveTextContent("7");
		expect(header("p_nom_opt")).toBeInTheDocument();
		expect(await resultsSwitch()).toBeChecked();
	});

	test("the picker lists an output after its input, in the input's group", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();

		// Act
		const picker = await openPicker();

		// Assert
		const capacity = within(picker.getByRole("group", { name: "Capacity" }));
		expect(
			capacity
				.getAllByRole("checkbox", { name: /^Show (?!all)/ })
				.map((box) => box.getAttribute("aria-label")),
		).toEqual(["Show P Nom", "Show P Nom Opt"]);
	});

	test("an output series opens the series sheet read-only", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();

		// Act
		await userEvent.click(
			await within(await cell("ES1-ccgt", "p")).findByRole("button", {
				name: "Open the p series of ES1-ccgt",
			}),
		);

		// Assert
		const sheet = within(await screen.findByRole("dialog"));
		expect(await sheet.findByText("Read-only")).toBeInTheDocument();
		await waitFor(() => expect(stat(sheet, "Max")).toHaveTextContent("3"));
	});

	test("a draft on the row takes its output series away", async () => {
		// Arrange
		arrange();
		storeDraft([
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 4000 },
				before: { p_nom: 3450 },
			},
		]);

		// Act
		await renderComponentGrid();

		// Assert
		await cell("ES1-ccgt", "p_nom_opt");
		expect(
			screen.queryByRole("button", { name: "Open the p series of ES1-ccgt" }),
		).not.toBeInTheDocument();
	});

	test("the grid reads outputs with its rows", async () => {
		// Arrange
		const reads = arrange();

		// Act
		await renderComponentGrid();
		await cell("ES1-ccgt", "p_nom_opt");

		// Assert
		expect(reads.map((read) => read.outputs)).toContain("true");
	});
});

describe("the stored column choice", () => {
	test("carries the solved grid's outputs into the one choice and drops the old key", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom"] });
		localStorage.setItem(
			`${COLUMNS_KEY}#solved`,
			JSON.stringify(["bus", "p_nom", "p_nom_opt", "marginal_cost"]),
		);

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-ccgt", "p_nom_opt")).toHaveTextContent("3,600");
		expect(header("mu_upper")).not.toBeInTheDocument();
		expect(localStorage.getItem(`${COLUMNS_KEY}#solved`)).toBeNull();
		expect(JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? "[]")).toEqual([
			"bus",
			"p_nom",
			"p_nom_opt",
		]);
	});

	test("takes the solved grid's choice whole when the editable grid had none", async () => {
		// Arrange
		arrange({ shown: null });
		localStorage.setItem(
			`${COLUMNS_KEY}#solved`,
			JSON.stringify(["bus", "mu_upper"]),
		);

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-ccgt", "mu_upper")).toHaveTextContent("7");
		expect(header("p_nom")).not.toBeInTheDocument();
		expect(localStorage.getItem(`${COLUMNS_KEY}#solved`)).toBeNull();
	});
});
