import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model/constraintCheckProblem";
import type { DerivedValue } from "@tz-ps-conductor/sdk/generated/model/derivedValue";
import type { DerivedValueCells } from "@tz-ps-conductor/sdk/generated/model/derivedValueCells";
import type { DerivedValueResult } from "@tz-ps-conductor/sdk/generated/model/derivedValueResult";
import type { DerivedValueResults } from "@tz-ps-conductor/sdk/generated/model/derivedValueResults";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkDerivedValues } from "@tz-ps-conductor/sdk/generated/model/networkDerivedValues";
import {
	getCheckNetworkDerivedValuesMockHandler,
	getGetNetworkMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetRunDerivedValuesMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { network, run, runPage, version } from "#/test/fixtures";
import { findGrid, headersOf, rowsOf } from "#/test/grid-text";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const ID = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
const TIMESTEPS = ["t1", "t2", "t3"];
let search = `?run=${ID}`;
const DERIVED_VALUES = "*/projects/:project/networks/:name/derived-values";

const FACTOR: DerivedValue = {
	name: "Wind capacity factor",
	expression: 'capacity_factor(Generator[carrier="wind"])',
	unit: "p.u.",
	description: "",
};
const PRICE: DerivedValue = {
	name: "Mean price",
	expression: "mean(Bus.marginal_price, over=time)",
	unit: "currency/MWh",
	description: "",
};

afterEach(() => {
	vi.restoreAllMocks();
});

function scalar(total: number): DerivedValueCells {
	return {
		dimensions: [],
		rows: [{ component_type: null, component: null, total, values: null }],
	};
}

interface Calculated {
	body: NetworkDerivedValues;
}

interface Arranged {
	calculated: Calculated[];
	written: NetworkDerivedValues[];
}

function arrange({
	saved = [FACTOR, PRICE],
	solved = true,
	isLive = true,
	answer = ({ derived_values: [one] }) => ({
		name: one?.name ?? "",
		expression: one?.expression ?? "",
		unit: "",
		description: "",
		value: scalar(7),
		problem: null,
	}),
}: {
	saved?: DerivedValue[];
	solved?: boolean;
	isLive?: boolean;
	answer?: (
		sent: NetworkDerivedValues,
	) => DerivedValueResult | Promise<DerivedValueResult> | Response;
} = {}): Arranged & { network: Network } {
	search = solved ? `?run=${ID}` : "";
	const state: Arranged & { network: Network } = {
		calculated: [],
		written: [],
		network: network("Iberia 2035", "iberia-base", {
			version_id: "v-7",
			results_run_id: solved ? ID : undefined,
			timesteps: TIMESTEPS,
			derived_values: saved,
		}),
	};
	const results = (): DerivedValueResults => ({
		version_id: "v-9",
		authoring_run_id: ID,
		timesteps: TIMESTEPS,
		derived_values: (state.network.derived_values ?? []).map((one) => ({
			...one,
			unit: one.unit ?? "",
			description: one.description ?? "",
			value: scalar(1),
			problem: null,
		})),
		measures_computing: [],
		measures_unavailable: [],
		is_live: isLive,
	});
	server.use(
		getGetNetworkMockHandler(() => state.network),
		getListRunsMockHandler(
			runPage([
				run(ID, {
					status: "succeeded",
					network: {
						project: "Iberia 2035",
						name: "iberia-base",
						version_id: "v-7",
					},
				}),
			]),
		),
		getGetRunDerivedValuesMockHandler(results),
		http.post("*/runs/:id/derived-values\\:calculate", async ({ request }) => {
			const body = (await request.json()) as NetworkDerivedValues;
			const record: Calculated = { body };
			state.calculated.push(record);
			const one = await answer(body);
			if (one instanceof Response) {
				return one;
			}
			return HttpResponse.json({
				...results(),
				derived_values: [one],
			} satisfies DerivedValueResults);
		}),
		http.put(DERIVED_VALUES, async ({ request }) => {
			const body = (await request.json()) as NetworkDerivedValues;
			state.written.push(body);
			state.network = {
				...state.network,
				version_id: "v-8",
				derived_values: body.derived_values,
			};
			return HttpResponse.json(version(8, "Saved custom statistics"));
		}),
	);
	return state;
}

async function openPage() {
	await renderWithRouter({
		initialLocation: `/projects/Iberia%202035/networks/iberia-base/statistics${search}`,
	});
	await screen.findByRole("heading", { name: "Custom statistics" });
	return within(screen.getByRole("region", { name: "Custom statistics" }));
}

async function openAdd() {
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add custom statistic" }),
	);
	return within(
		await screen.findByRole("dialog", { name: "Add custom statistic" }),
	);
}

async function openEdit(name: string) {
	const section = await openPage();
	await userEvent.click(section.getByRole("button", { name: `Edit ${name}` }));
	return within(
		await screen.findByRole("dialog", { name: "Edit custom statistic" }),
	);
}

async function enter(
	panel: ReturnType<typeof within>,
	label: string,
	value: string,
) {
	const box = panel.getByLabelText(label);
	await userEvent.clear(box);
	await userEvent.click(box);
	await userEvent.paste(value);
}

function delay(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

test("typing a formula shows its value without a save", async () => {
	// Arrange
	const state = arrange();
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "sum(Generator.p_nom_opt)");

	// Assert
	expect(await panel.findByText("7")).toBeVisible();
	expect(state.calculated.at(-1)?.body).toEqual({
		derived_values: [{ name: "Draft", expression: "sum(Generator.p_nom_opt)" }],
	});
	expect(state.written).toEqual([]);
});

test("the value is worked out once after a pause, from the whole formula", async () => {
	// Arrange
	const state = arrange();
	const panel = await openAdd();
	await enter(panel, "Name", "Total");

	// Act
	await enter(panel, "Expression", "1");
	await userEvent.paste(" + 2");
	await userEvent.paste(" + 3");

	// Assert
	expect(state.calculated).toHaveLength(0);
	await waitFor(() => expect(state.calculated).toHaveLength(1));
	await delay(600);
	expect(state.calculated).toHaveLength(1);
	expect(state.calculated[0]?.body.derived_values[0]?.expression).toBe(
		"1 + 2 + 3",
	);
});

test("a request still in flight is cancelled when the formula changes", async () => {
	// Arrange
	const state = arrange({
		answer: async ({ derived_values: [one] }) => {
			if (one?.expression === "1") {
				await delay(3000);
			}
			return {
				name: one?.name ?? "",
				expression: one?.expression ?? "",
				unit: "",
				description: "",
				value: scalar(one?.expression === "1" ? 41 : 42),
				problem: null,
			};
		},
	});
	const signals: AbortSignal[] = [];
	const send = globalThis.fetch;
	vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
		if (String(input).endsWith("derived-values:calculate") && init?.signal) {
			signals.push(init.signal);
		}
		return send(input, init);
	});
	const panel = await openAdd();
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "1");
	await waitFor(() => expect(state.calculated).toHaveLength(1));

	// Act
	await enter(panel, "Expression", "2");

	// Assert
	expect(await panel.findByText("42")).toBeVisible();
	expect(state.calculated).toHaveLength(2);
	expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
});

test("a value per component shows a table, and the result carries the unit typed", async () => {
	// Arrange
	arrange({
		answer: ({ derived_values: [one] }) => ({
			name: one?.name ?? "",
			expression: one?.expression ?? "",
			unit: "p.u.",
			description: "",
			value: {
				dimensions: ["components"],
				rows: [
					{
						component_type: "Generator",
						component: "ES-wind",
						total: 0.36,
						values: null,
					},
					{
						component_type: "Generator",
						component: "PT-wind",
						total: 0.31,
						values: null,
					},
				],
			},
			problem: null,
		}),
	});
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Wind");
	await enter(panel, "Unit (optional)", "p.u.");
	await enter(panel, "Expression", "capacity_factor(Generator)");

	// Assert
	const table = await findGrid("Value");
	expect(headersOf(table)).toEqual(["Component", "p.u."]);
	expect(rowsOf(table)).toEqual([
		["ES-wind", "0.36"],
		["PT-wind", "0.31"],
	]);
});

test("a value per timestep shows a row per timestep", async () => {
	// Arrange
	arrange({
		answer: ({ derived_values: [one] }) => ({
			name: one?.name ?? "",
			expression: one?.expression ?? "",
			unit: "MW",
			description: "",
			value: {
				dimensions: ["time"],
				rows: [
					{
						component_type: null,
						component: null,
						total: 3,
						values: [1, null, 2],
					},
				],
			},
			problem: null,
		}),
	});
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Load");
	await enter(panel, "Expression", "sum(Load.p)");

	// Assert
	const table = await findGrid("Value");
	expect(rowsOf(table)).toEqual([
		["t1", "1"],
		["t2", "—"],
		["t3", "2"],
	]);
});

test("a problem from the evaluation underlines its position and leaves the value a dash", async () => {
	// Arrange
	arrange({
		answer: ({ derived_values: [one] }) => ({
			name: one?.name ?? "",
			expression: one?.expression ?? "",
			unit: "",
			description: "",
			value: null,
			problem: {
				severity: "error",
				message: "`over=` takes time or components.",
				position: 4,
				end: 5,
			},
		}),
	});
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "sum(Generator.p, over=days)");

	// Assert
	const box = panel.getByLabelText("Expression");
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			expect.stringContaining("`over=` takes time or components."),
		),
	);
	expect(panel.getByTestId("expression-underline")).toBeInTheDocument();
	expect(panel.getByRole("region", { name: "Value" })).toHaveTextContent("—");
});

test("a network with no solve says so and offers Save", async () => {
	// Arrange
	const state = arrange({ solved: false, saved: [] });
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "sum(Generator.p_nom_opt)");

	// Assert
	expect(await panel.findByText("No run yet.")).toBeVisible();
	await delay(600);
	expect(state.calculated).toHaveLength(0);
	await userEvent.click(panel.getByRole("button", { name: "Save" }));
	await waitFor(() => expect(state.written).toHaveLength(1));
});

test("a run whose results are gone shows the server's reason", async () => {
	// Arrange
	arrange({
		answer: () =>
			problemResponse(
				409,
				"results-expired",
				"The results of this run are gone.",
			),
	});
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "sum(Generator.p_nom_opt)");

	// Assert
	expect(
		await panel.findByText("The results of this run are gone."),
	).toBeVisible();
});

test("above the live size the value waits for Preview, which works out what is typed", async () => {
	// Arrange
	const state = arrange({ isLive: false });
	const panel = await openAdd();
	await enter(panel, "Name", "Total");

	// Act
	await enter(panel, "Expression", "sum(Generator.p_nom_opt)");
	await delay(600);

	// Assert
	expect(state.calculated).toHaveLength(0);
	await userEvent.click(panel.getByRole("button", { name: "Preview" }));
	expect(await panel.findByText("7")).toBeVisible();
	expect(state.calculated).toHaveLength(1);

	await enter(panel, "Expression", "sum(Generator.p_nom_opt) * 2");
	await delay(600);
	expect(panel.queryByText("7")).toBeNull();
	expect(state.calculated).toHaveLength(1);
	expect(panel.getByRole("button", { name: "Preview" })).toBeEnabled();
});

test("Save writes the list, closes the panel and shows the new row", async () => {
	// Arrange
	const state = arrange();
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "sum(Generator.p_nom_opt)");
	await userEvent.click(panel.getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Saved custom statistic Total."),
	).toBeVisible();
	expect(state.written).toEqual([
		{
			derived_values: [
				FACTOR,
				PRICE,
				{
					name: "Total",
					expression: "sum(Generator.p_nom_opt)",
					unit: "",
					description: "",
				},
			],
			title: "Add custom statistic Total",
		},
	]);
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
	expect(await screen.findByRole("region", { name: "Total" })).toBeVisible();
});

test("a saved statistic's version heads the History of the network page the save returns to", async () => {
	// Arrange
	const state = arrange();
	server.use(
		getListNetworkVersionsMockHandler(async () => {
			if (state.network.version_id !== "v-8") {
				return { items: [version(7, "Earlier edit", { version_id: "v-7" })] };
			}
			await delay(500);
			return {
				items: [
					version(8, "Saved custom statistics", { version_id: "v-8" }),
					version(7, "Earlier edit", { version_id: "v-7" }),
				],
			};
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	expect(
		await within(
			await screen.findByRole("region", { name: "History" }),
		).findByText("Earlier edit"),
	).toBeInTheDocument();
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name/statistics",
			params: { project: "Iberia 2035", name: "iberia-base" },
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Add custom statistic" }),
	);
	const panel = within(
		await screen.findByRole("dialog", { name: "Add custom statistic" }),
	);

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "sum(Generator.p_nom_opt)");
	await userEvent.click(panel.getByRole("button", { name: "Save" }));
	await screen.findByText("Saved custom statistic Total.");
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "Iberia 2035", name: "iberia-base" },
		}),
	);

	// Assert
	const history = within(
		await screen.findByRole("region", { name: "History" }),
	);
	expect(history.getByText("Saved custom statistics")).toBeVisible();
	expect(screen.queryByText("Unknown version")).not.toBeInTheDocument();
});

test("Cancel closes the panel and writes nothing", async () => {
	// Arrange
	const state = arrange();
	const panel = await openEdit("Mean price");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
	expect(state.written).toEqual([]);
});

test("Delete in the panel asks first, then writes the list without the statistic", async () => {
	// Arrange
	const state = arrange();
	const panel = await openEdit("Mean price");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Delete" }));
	const confirm = await screen.findByRole("alertdialog", {
		name: "Delete Mean price?",
	});
	await userEvent.click(
		within(confirm).getByRole("button", { name: "Delete custom statistic" }),
	);

	// Assert
	expect(
		await screen.findByText("Deleted custom statistic Mean price."),
	).toBeVisible();
	expect(state.written).toEqual([
		{
			derived_values: [FACTOR],
			title: "Delete custom statistic Mean price",
		},
	]);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).not.toBeInTheDocument(),
	);
});

test("cancelling the Delete confirmation keeps the panel open with its edits", async () => {
	// Arrange
	const state = arrange();
	const panel = await openEdit("Mean price");
	await enter(panel, "Expression", "1 + 1");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Delete" }));
	const confirm = await screen.findByRole("alertdialog", {
		name: "Delete Mean price?",
	});
	await userEvent.click(
		within(confirm).getByRole("button", { name: "Cancel" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
	);
	const stillOpen = within(
		screen.getByRole("dialog", { name: "Edit custom statistic" }),
	);
	expect(stillOpen.getByLabelText("Expression")).toHaveValue("1 + 1");
	expect(state.written).toEqual([]);
});

test("Add suggests the next free name", async () => {
	// Arrange
	arrange({ saved: [FACTOR, { ...PRICE, name: "New statistic 1" }] });

	// Act
	const panel = await openAdd();

	// Assert
	expect(panel.getByLabelText("Name")).toHaveValue("New statistic 2");
});

test("an Add panel has no Delete", async () => {
	// Arrange
	arrange();

	// Act
	const panel = await openAdd();

	// Assert
	expect(panel.queryByRole("button", { name: "Delete" })).toBeNull();
});

test("Add opens with the name focused, and Escape closes the panel and returns focus to Add", async () => {
	// Arrange
	const state = arrange();
	const section = await openPage();
	const add = section.getByRole("button", { name: "Add custom statistic" });

	// Act
	await userEvent.click(add);
	const panel = within(
		await screen.findByRole("dialog", { name: "Add custom statistic" }),
	);

	// Assert
	await waitFor(() => expect(panel.getByLabelText("Name")).toHaveFocus());
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
	expect(add).toHaveFocus();
	expect(state.written).toEqual([]);
});

test("Edit opens with the expression focused, and Escape returns focus to that Edit button", async () => {
	// Arrange
	arrange();
	const section = await openPage();
	const edit = section.getByRole("button", { name: "Edit Mean price" });

	// Act
	await userEvent.click(edit);
	const panel = within(
		await screen.findByRole("dialog", { name: "Edit custom statistic" }),
	);

	// Assert
	await waitFor(() => expect(panel.getByLabelText("Expression")).toHaveFocus());
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
	expect(edit).toHaveFocus();
});

test("the check still names a problem when there is no run to work the value out on", async () => {
	// Arrange
	arrange({ solved: false, saved: [] });
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const sent = (await request.json()) as NetworkDerivedValues;
			return {
				derived_values: sent.derived_values.map(({ name }) => ({
					name,
					problems: [
						{
							severity: "error",
							message: "Unknown quantity.",
							position: 0,
							end: 4,
						},
					],
				})),
			};
		}),
	);
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "bogus(1)");

	// Assert
	await waitFor(() =>
		expect(panel.getByLabelText("Expression")).toHaveAccessibleDescription(
			expect.stringContaining("Unknown quantity."),
		),
	);
});

function serveCheck(problems: ConstraintCheckProblem[]) {
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const sent = (await request.json()) as NetworkDerivedValues;
			return {
				derived_values: sent.derived_values.map(({ name }) => ({
					name,
					problems,
				})),
			};
		}),
	);
}

const MIXED = "sum(Link.p_max) + sum(Generator.pp)";

test("a check's problems are underlined beside the evaluation's, error apart from warning", async () => {
	// Arrange
	arrange({
		answer: ({ derived_values: [one] }) => ({
			name: one?.name ?? "",
			expression: one?.expression ?? "",
			unit: "",
			description: "",
			value: null,
			problem: {
				severity: "error",
				message: "Cannot add these.",
				position: 0,
				end: 15,
			},
		}),
	});
	serveCheck([
		{
			severity: "warning",
			message: "No Generator has carrier `gas`.",
			position: 32,
			end: 34,
		},
	]);
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", MIXED);

	// Assert
	await waitFor(() =>
		expect(panel.getAllByTestId("expression-underline")).toHaveLength(2),
	);
	expect(
		panel
			.getAllByTestId("expression-underline")
			.map((mark) => [mark.textContent, mark.getAttribute("data-severity")]),
	).toEqual([
		["sum(Link.p_max)", "error"],
		["pp", "warning"],
	]);
});

test("a problem over a whole call underlines the whole call", async () => {
	// Arrange
	arrange({ solved: false, saved: [] });
	serveCheck([
		{
			severity: "error",
			message: "Nothing to sum.",
			position: 0,
			end: 16,
		},
	]);
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "sum(Generator.p)");

	// Assert
	await waitFor(() =>
		expect(panel.getByTestId("expression-underline").textContent).toBe(
			"sum(Generator.p)",
		),
	);
});

test("the caret's problem shows in the live region of the panel", async () => {
	// Arrange
	arrange({ solved: false, saved: [] });
	serveCheck([
		{
			severity: "error",
			message: "There is no quantity `Link.p_max`.",
			position: 9,
			end: 14,
		},
		{
			severity: "warning",
			message: "No Generator has carrier `gas`.",
			position: 32,
			end: 34,
		},
	]);
	const dialog = await openAdd();
	await enter(dialog, "Name", "Total");
	await enter(dialog, "Expression", MIXED);
	await waitFor(() =>
		expect(dialog.getAllByTestId("expression-underline")).toHaveLength(2),
	);
	const reading = () => dialog.getByRole("region", { name: "At the cursor" });

	// Act
	await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");

	// Assert
	expect(
		within(reading()).getByText("No Generator has carrier `gas`."),
	).toBeInTheDocument();
	expect(reading().closest("[aria-live]")).toHaveAttribute(
		"aria-live",
		"polite",
	);
	await userEvent.keyboard("{Home}");
	await userEvent.keyboard("{ArrowRight>10/}");
	expect(
		within(reading()).getByText("There is no quantity `Link.p_max`."),
	).toBeInTheDocument();
});

test("a problem that ends where the text ends is underlined as a blank", async () => {
	// Arrange
	arrange({ solved: false, saved: [] });
	serveCheck([
		{ severity: "error", message: "Expected a value.", position: 8, end: 8 },
	]);
	const panel = await openAdd();

	// Act
	await enter(panel, "Name", "Total");
	await enter(panel, "Expression", "sum(a) +");

	// Assert
	const underline = await panel.findByTestId("expression-underline");
	expect(underline.textContent).toBe(" ");
});
