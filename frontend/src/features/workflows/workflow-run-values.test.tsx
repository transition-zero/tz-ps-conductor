import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunCreate } from "@tz-ps-conductor/sdk/generated/model/workflowRunCreate";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getCreateWorkflowRunMockHandler,
	getGetWorkflowRunGraphMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import {
	DEMO_NETWORKS,
	pressOpen,
	RAISE_GAS,
	RUN_ID,
	runNodes,
	runPage,
	runSteps,
	storedWorkflow,
	typeIn,
	workflowRun,
} from "@/test/workflows";

const ASKS: WorkflowForm = {
	...RAISE_GAS,
	variables: [
		...RAISE_GAS.variables,
		{ name: "carbon_price", type: "float" },
		{ name: "years", type: "int", default: 2030 },
		{ name: "strict", type: "bool", default: false },
	],
};

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const serve = (form: WorkflowForm) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", form, 7)));

function answerStarts(refuse?: () => Response | undefined) {
	const sent: WorkflowRunCreate[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push(await request.json());
			const refused = refuse?.();
			if (refused !== undefined) throw refused;
			return workflowRun({
				status: "queued",
				started_at: null,
				finished_at: null,
			});
		}),
	);
	return sent;
}

const dialog = () => screen.findByRole("dialog", { name: "Run raise-gas" });

const field = async (name: string) =>
	within(await dialog()).getByLabelText(name);

const submit = async (name = "Run") =>
	userEvent.click(within(await dialog()).getByRole("button", { name }));

beforeEach(() => {
	server.use(getListNetworksMockHandler({ items: DEMO_NETWORKS }));
});

test("asks for the inputs with no value before a run", async () => {
	// Arrange
	serve(ASKS);
	const sent = answerStarts();
	await open();

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));

	// Assert
	expect(await field("base")).toHaveTextContent("Demo / short-of-supply");
	expect(await field("gas_price")).toHaveValue("45");
	expect(await field("carbon_price")).toHaveValue("");
	expect(await field("years")).toHaveValue("2030");
	expect(
		within(await dialog()).getByRole("switch", { name: "strict" }),
	).not.toBeChecked();
	expect(sent).toEqual([]);
});

test("refuses an empty number, and runs once it is given", async () => {
	// Arrange
	serve(ASKS);
	const sent = answerStarts();
	await open();
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));

	// Act
	await submit();
	expect(
		await within(await dialog()).findByText("Enter a number."),
	).toBeVisible();
	await typeIn(await field("carbon_price"), "30");
	await submit();

	// Assert
	await waitFor(() => expect(sent).toEqual([{ values: { carbon_price: 30 } }]));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test.each([
	["a number that is not whole", "2.5"],
	["a fraction a number would round to a whole one", "9007199254740990.5"],
	["a fraction written with an exponent", "9007199254740990.5e0"],
	["a whole number beyond what a number holds exactly", "9007199254740993"],
])("refuses %s for an int", async (_, typed) => {
	// Arrange
	serve(ASKS);
	const sent = answerStarts();
	await open();
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	await typeIn(await field("carbon_price"), "30");
	await userEvent.clear(await field("years"));
	await typeIn(await field("years"), typed);

	// Act
	await submit();

	// Assert
	expect(
		await within(await dialog()).findByText("Enter a whole number."),
	).toBeVisible();
	expect(sent).toEqual([]);
});

test("runs with other inputs, leaving the defaults as they were", async () => {
	// Arrange
	serve(RAISE_GAS);
	const sent = answerStarts();
	await open();
	await pressOpen(
		await screen.findByRole("button", { name: "More ways to run" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Run with other inputs…" }),
	);
	await userEvent.clear(await field("gas_price"));
	await typeIn(await field("gas_price"), "50");

	// Act
	await submit();

	// Assert
	await waitFor(() => expect(sent).toEqual([{ values: { gas_price: 50 } }]));
	expect(screen.getByRole("group", { name: "Inputs" })).toHaveTextContent("45");
	expect(screen.queryByText(/Unsaved/)).toBeNull();
});

test("runs to the step it was asked for", async () => {
	// Arrange
	serve(ASKS);
	const sent = answerStarts();
	await open("?step=solve");
	await pressOpen(
		await screen.findByRole("button", { name: "More ways to run" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: /Run to raise-loop\/1\/solve/,
		}),
	);
	await typeIn(await field("carbon_price"), "30");

	// Act
	await submit();

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			{ values: { carbon_price: 30 }, up_to: "raise-loop/1/solve" },
		]),
	);
});

const refusedValue = (name: string, message: string) =>
	HttpResponse.json(
		{
			type: "/problems/invalid-workflow-values",
			title: "Invalid workflow values",
			status: 422,
			detail: "the run values hold 1 problem",
			errors: [{ location: `body.values.${name}`, message }],
		},
		{ status: 422 },
	);

test("puts the server's refusal on its field, and runs once it is corrected", async () => {
	// Arrange
	serve(ASKS);
	const refusals = [refusedValue("gas_price", "Must be at most 40.")];
	const sent = answerStarts(() => refusals.shift());
	await open();
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	await typeIn(await field("carbon_price"), "30");

	// Act
	await submit();
	expect(
		await within(await dialog()).findByText("Must be at most 40."),
	).toBeVisible();
	expect(await field("gas_price")).toHaveAttribute("aria-invalid", "true");
	await userEvent.clear(await field("gas_price"));
	await typeIn(await field("gas_price"), "40");
	await submit();

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			{ values: { carbon_price: 30 } },
			{ values: { carbon_price: 30, gas_price: 40 } },
		]),
	);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("shows the server's refusal in the dialog when no field carries it", async () => {
	// Arrange
	serve(RAISE_GAS);
	answerStarts(() => refusedValue("retired", "No such input."));
	await open();

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));

	// Assert
	expect(
		await within(await dialog()).findByText("the run values hold 1 problem"),
	).toBeVisible();
});

const CARBON: WorkflowForm = {
	...RAISE_GAS,
	variables: [
		...RAISE_GAS.variables,
		{ name: "carbon_price", type: "float", default: 10 },
	],
};

const EARLIER = {
	base: { project: "Demo", name: "short-of-supply", version_id: "v1" },
	gas_price: 50,
	carbon_price: 80,
};

const FROM = { from_run_id: RUN_ID, from_step_key: "raise-loop/1/solve" };

async function refuseRunFrom(
	graph: Response | Record<string, unknown>,
	form: WorkflowForm = CARBON,
) {
	serve(form);
	server.use(
		getListWorkflowRunsMockHandler(runPage(workflowRun())),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [
				{ step_key: "raise-loop/1/solve", status: "succeeded" },
			]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
		getGetWorkflowRunGraphMockHandler(() => {
			if (graph instanceof Response) throw graph;
			return {
				id: RUN_ID,
				name: "raise-gas",
				project: "Demo",
				code: "",
				workflow: form,
				step_descriptions: {},
				values: graph,
			};
		}),
	);
	const refusals = [refusedValue("carbon_price", "Must be at most 60.")];
	const sent = answerStarts(() => refusals.shift());
	await open("?step=solve");
	await screen.findByRole("treeitem", { name: /Solve step solve, Succeeded/ });
	await pressOpen(
		await screen.findByRole("button", { name: "More ways to run" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: /Run from raise-loop\/1\/solve/,
		}),
	);
	await within(await dialog()).findByText("Must be at most 60.");
	return sent;
}

test("starts a refused Run from at the earlier run's values, and sends only a change", async () => {
	// Arrange
	const sent = await refuseRunFrom(EARLIER);
	expect(await field("base")).toHaveTextContent(
		"Demo / short-of-supply (pinned version)",
	);
	expect(await field("gas_price")).toHaveValue("50");
	await userEvent.clear(await field("carbon_price"));
	await typeIn(await field("carbon_price"), "60");

	// Act
	await submit();

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([FROM, { ...FROM, values: { carbon_price: 60 } }]),
	);
});

test("starts a field the server refused on a Run from at its default, and sends it", async () => {
	// Arrange
	const sent = await refuseRunFrom(EARLIER);
	expect(await field("carbon_price")).toHaveValue("10");

	// Act
	await submit();

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([FROM, { ...FROM, values: { carbon_price: 10 } }]),
	);
});

test("sends the default for an earlier run's value cleared on a refused Run from", async () => {
	// Arrange
	const sent = await refuseRunFrom(EARLIER);
	await userEvent.clear(await field("gas_price"));

	// Act
	await submit();

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			FROM,
			{ ...FROM, values: { gas_price: 45, carbon_price: 10 } },
		]),
	);
});

const withInput = (variable: WorkflowForm["variables"][number]) => ({
	...CARBON,
	variables: [...CARBON.variables, variable],
});

test("shows an earlier run's 1 for an input now a bool as on, and leaves it to the server", async () => {
	// Arrange
	const sent = await refuseRunFrom(
		{ ...EARLIER, strict: 1 },
		withInput({ name: "strict", type: "bool", default: false }),
	);
	expect(
		within(await dialog()).getByRole("switch", { name: "strict" }),
	).toBeChecked();

	// Act
	await submit();

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([FROM, { ...FROM, values: { carbon_price: 10 } }]),
	);
});

test("starts an input the earlier run's value no longer fits at its default, and sends it", async () => {
	// Arrange
	const sent = await refuseRunFrom(
		{ ...EARLIER, label: 20 },
		withInput({ name: "label", type: "str", default: "low" }),
	);
	expect(await field("label")).toHaveValue("low");
	await userEvent.clear(await field("label"));
	await typeIn(await field("label"), "20");

	// Act
	await submit();

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			FROM,
			{ ...FROM, values: { carbon_price: 10, label: "20" } },
		]),
	);
});

test.each([
	[
		"a whole number beyond what a number holds exactly",
		"count",
		"int",
		"9007199254740993",
		3,
	],
	["a string with a line break", "label", "str", "North\nWest", "low"],
])(
	"starts an input whose earlier value is %s at its default, and sends it",
	async (_, name, type, earlier, fallback) => {
		// Arrange
		const sent = await refuseRunFrom(
			{ ...EARLIER, [name]: earlier },
			withInput({
				name,
				type,
				default: fallback,
			} as WorkflowForm["variables"][number]),
		);
		expect(await field(name)).toHaveValue(String(fallback));

		// Act
		await submit();

		// Assert
		await waitFor(() =>
			expect(sent).toEqual([
				FROM,
				{ ...FROM, values: { carbon_price: 10, [name]: fallback } },
			]),
		);
	},
);

test("offers the input's default network beside the earlier run's on a refused Run from", async () => {
	// Arrange
	await refuseRunFrom(EARLIER, {
		...CARBON,
		variables: CARBON.variables.map((variable) =>
			variable.name === "base"
				? { ...variable, default: { project: "Elsewhere", name: "far" } }
				: variable,
		),
	});

	// Act
	await pressOpen(await field("base"));

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((each) => each.textContent),
	).toEqual([
		"Demo / short-of-supply (pinned version)",
		"Elsewhere / far",
		"Demo / short-of-supply",
		"Demo / other",
	]);
});

test("sends every field on a refused Run from whose earlier values cannot be read", async () => {
	// Arrange
	const sent = await refuseRunFrom(new HttpResponse(null, { status: 500 }));
	expect(await field("gas_price")).toHaveValue("45");
	await userEvent.clear(await field("carbon_price"));
	await typeIn(await field("carbon_price"), "60");

	// Act
	await submit();

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			FROM,
			{
				...FROM,
				values: {
					base: { project: "Demo", name: "short-of-supply" },
					gas_price: 45,
					carbon_price: 60,
				},
			},
		]),
	);
});

test("sends a network chosen over a default pinned to a version", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		variables: [
			{
				name: "base",
				type: "NetworkRef",
				framework: "pypsa",
				default: { project: "Demo", name: "short-of-supply", version_id: "v1" },
			},
		],
	});
	const refusals = [refusedValue("base", "That version is gone.")];
	const sent = answerStarts(() => refusals.shift());
	await open();
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	await within(await dialog()).findByText("That version is gone.");

	// Act
	await pressOpen(await field("base"));
	await userEvent.click(
		await screen.findByRole("option", { name: "Demo / short-of-supply" }),
	);
	await submit();

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			{},
			{ values: { base: { project: "Demo", name: "short-of-supply" } } },
		]),
	);
});

test("offers the networks of the variable's framework, whatever its case", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		variables: RAISE_GAS.variables.map((variable) =>
			variable.name === "base"
				? { ...variable, framework: " PyPSA " }
				: variable,
		),
	});
	await open();
	await pressOpen(
		await screen.findByRole("button", { name: "More ways to run" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Run with other inputs…" }),
	);

	// Act
	await pressOpen(await field("base"));

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((each) => each.textContent),
	).toEqual(["Demo / short-of-supply", "Demo / other"]);
});

test("names the button for a save first", async () => {
	// Arrange
	serve(ASKS);
	await open();
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	expect(
		within(await dialog()).getByRole("button", { name: "Run" }),
	).toBeVisible();
	await userEvent.click(
		within(await dialog()).getByRole("button", { name: "Cancel" }),
	);

	// Act
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => ({
				...form,
				variables: form.variables.map((variable) =>
					variable.name === "gas_price"
						? { ...variable, default: 50 }
						: variable,
				),
			}),
			{ base: { form: ASKS, baseVersionId: "raise-gas-v7" } },
		),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));

	// Assert
	expect(
		within(await dialog()).getByRole("button", { name: "Save and run" }),
	).toBeVisible();
});

test("never asks before a Run from", async () => {
	// Arrange
	serve(ASKS);
	server.use(
		getListWorkflowRunsMockHandler(runPage(workflowRun())),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [
				{ step_key: "raise-loop/1/solve", status: "succeeded" },
			]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const sent = answerStarts();
	await open("?step=solve");
	await screen.findByRole("treeitem", { name: /Solve step solve, Succeeded/ });
	await pressOpen(
		await screen.findByRole("button", { name: "More ways to run" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: /Run from raise-loop\/1\/solve/,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			{ from_run_id: RUN_ID, from_step_key: "raise-loop/1/solve" },
		]),
	);
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("closes the values dialog when the editor is left, so it stays closed on return", async () => {
	// Arrange
	serve(ASKS);
	const { router } = await open();
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	await dialog();

	// Act
	await act(async () => {
		await router.navigate({
			to: "/projects/$project",
			params: { project: "Demo" },
		});
	});
	await act(async () => {
		await router.navigate({
			to: "/projects/$project/workflows/$workflow",
			params: { project: "Demo", workflow: "raise-gas" },
		});
	});

	// Assert
	await screen.findByRole("button", { name: "Run" });
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("does not open the values dialog for a refused Run from once the editor is left", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	serve(CARBON);
	server.use(
		getListWorkflowRunsMockHandler(runPage(workflowRun())),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [
				{ step_key: "raise-loop/1/solve", status: "succeeded" },
			]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
		getGetWorkflowRunGraphMockHandler(async () => {
			await held;
			return {
				id: RUN_ID,
				name: "raise-gas",
				project: "Demo",
				code: "",
				workflow: CARBON,
				step_descriptions: {},
				values: EARLIER,
			};
		}),
	);
	answerStarts(() => refusedValue("carbon_price", "Must be at most 60."));
	const { router } = await open("?step=solve");
	await screen.findByRole("treeitem", { name: /Solve step solve, Succeeded/ });
	await pressOpen(
		await screen.findByRole("button", { name: "More ways to run" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: /Run from raise-loop\/1\/solve/,
		}),
	);

	// Act
	await act(async () => {
		await router.navigate({
			to: "/projects/$project",
			params: { project: "Demo" },
		});
	});
	await act(async () => {
		release();
		await held;
	});
	await act(async () => {
		await router.navigate({
			to: "/projects/$project/workflows/$workflow",
			params: { project: "Demo", workflow: "raise-gas" },
		});
	});

	// Assert
	await screen.findByRole("button", { name: "Run" });
	expect(screen.queryByRole("dialog", { name: "Run raise-gas" })).toBeNull();
	expect(await screen.findByText("Could not start the run")).toBeVisible();
});
