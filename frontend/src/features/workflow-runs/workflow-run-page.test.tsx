import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunGraph } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraph";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunStepPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunStepPage";
import {
	getGetWorkflowRunGraphMockHandler,
	getGetWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import {
	INFEASIBLE_REASON,
	workflowRun,
	workflowRunGraph,
	workflowRunNode,
	workflowRunNodes,
	workflowRunPass,
	workflowRunStep,
	workflowRunStepPage,
	workflowStepDescription,
} from "#/test/fixtures";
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
import type { Tone } from "#/ui/components/status";

const ID = "3f2a9c0d5e";
const PAGE = `/workflow-runs/${ID}`;
const REFRESH_FAILED =
	"The statuses could not be refreshed. They show the last answer.";
const RUN_REFRESH_FAILED =
	"The status could not be refreshed. It shows the last answer.";

function breadcrumbs() {
	return screen.getByRole("navigation", { name: "breadcrumb" });
}

function answerRun(graph: WorkflowRunGraph = workflowRunGraph(ID)) {
	server.use(
		getGetWorkflowRunMockHandler(workflowRun(ID)),
		getGetWorkflowRunGraphMockHandler(graph),
	);
}

function answerUnreadableRun(reason: string, steps: WorkflowRunStepPage) {
	server.use(
		getGetWorkflowRunMockHandler(workflowRun(ID, { status: "failed" })),
		http.get("*/workflow-runs/:id/graph", () =>
			problemResponse(409, "workflow-run-unreadable", reason),
		),
		getListWorkflowRunStepsMockHandler(steps),
	);
}

async function openRunPage() {
	await renderWithRouter({ initialLocation: PAGE });
	return screen.findByRole("application", { name: "Workflow raise-gas" });
}

function stepDescription(name: string, label: string) {
	return workflowStepDescription(name, { label, group: "Model" });
}

function node(name: string) {
	return screen.getByRole("group", { name });
}

function passesOf(loop: string) {
	return within(node(loop)).getByRole("group", { name: "Passes" });
}

function selectedPassOf(loop: string) {
	return within(passesOf(loop)).getByRole("button", { pressed: true });
}

function toneOf(pill: HTMLElement) {
	return pill.querySelector("[data-tone]")?.getAttribute("data-tone");
}

// Each read answers the next answer, and the last answer once none is left.
function answerInTurn<Body>(answers: Body[]) {
	const reads: Body[] = [];
	const next = () => {
		const answer = answers[Math.min(reads.length, answers.length - 1)] as Body;
		reads.push(answer);
		return answer;
	};
	return { reads, next };
}

function answerNodes(...answers: WorkflowRunNodes[]) {
	const { reads, next } = answerInTurn(answers);
	server.use(getListWorkflowRunNodesMockHandler(next));
	return reads;
}

function answerRunReads(...answers: WorkflowRun[]) {
	const { reads, next } = answerInTurn(answers);
	server.use(getGetWorkflowRunMockHandler(next));
	return reads;
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

// React Flow places each node by a translate in its style, in graph units, and jsdom writes a y of 0 as no y.
function boxOf(element: HTMLElement): Box {
	const [left = Number.NaN, top = 0] = (
		element.style.transform.match(/-?[\d.]+/g) ?? []
	).map(Number);
	return {
		left,
		top,
		right: left + Number.parseFloat(element.style.width),
		bottom: top + Number.parseFloat(element.style.height),
	};
}

function boxNamed(name: string): Box {
	return boxOf(node(name));
}

function isTopToBottom(boxes: Box[]): boolean {
	return boxes.every(
		(box, index) => index === 0 || box.top > (boxes[index - 1]?.bottom ?? 0),
	);
}

function isInside(inner: Box, outer: Box): boolean {
	return (
		inner.left >= outer.left &&
		inner.right <= outer.right &&
		inner.top >= outer.top &&
		inner.bottom <= outer.bottom
	);
}

test("the run page shows the name of the run as its heading", async () => {
	// Arrange
	server.use(
		getGetWorkflowRunMockHandler(
			workflowRun("3f2a9c0d5e", { name: "raise-gas" }),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "raise-gas" }),
	).toBeInTheDocument();
});

test("the workflow of milestone 1 draws in order, with its loop as a group that holds solve and change", async () => {
	// Arrange
	answerRun();

	// Act
	await openRunPage();

	// Assert
	const loop = boxNamed("Loop until (raise-loop)");
	const column = [
		"Load (load)",
		"Check (check-gas)",
		"Loop until (raise-loop)",
		"Save (save)",
	].map(boxNamed);
	const body = ["Solve (solve)", "Finished when", "Change (raise)"].map(
		boxNamed,
	);
	const outside = ["Load (load)", "Check (check-gas)", "Save (save)"].map(
		boxNamed,
	);
	expect(isTopToBottom(column)).toBe(true);
	expect(isTopToBottom(body)).toBe(true);
	expect(body.map((box) => isInside(box, loop))).toEqual([true, true, true]);
	expect(outside.map((box) => isInside(box, loop))).toEqual([
		false,
		false,
		false,
	]);
});

test("a condition draws as a group that holds its two branches side by side, and an empty branch says so", async () => {
	// Arrange
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{
			kind: "condition",
			id: "cheap-enough",
			condition: {
				$compare: {
					left: { $output: "load", attributes: ["objective"] },
					operator: "<",
					right: 1000,
				},
			},
			// biome-ignore lint/suspicious/noThenProperty: the contract names a condition's first branch `then`.
			then: [{ kind: "step", id: "save", step: "workflow.save" }],
			otherwise: [],
		},
	];
	answerRun(graph);

	// Act
	await openRunPage();

	// Assert
	const condition = boxNamed("If (cheap-enough)");
	const then = boxNamed("Then (cheap-enough)");
	const otherwise = boxNamed("Otherwise (cheap-enough)");
	expect(
		within(node("If (cheap-enough)")).getByText("load.objective < 1000"),
	).toBeVisible();
	expect([isInside(then, condition), isInside(otherwise, condition)]).toEqual([
		true,
		true,
	]);
	expect(then.top).toBe(otherwise.top);
	expect(then.right).toBeLessThan(otherwise.left);
	expect(isInside(boxNamed("Save (save)"), then)).toBe(true);
	expect(isInside(boxNamed("No steps"), otherwise)).toBe(true);
});

test("a step with no label shows its name", async () => {
	// Arrange
	const graph = workflowRunGraph(ID);
	graph.step_descriptions["workflow.save"] = workflowStepDescription(
		"workflow.save",
		{ group: "Persistence" },
	);
	answerRun(graph);

	// Act
	await openRunPage();

	// Assert
	const save = node("workflow.save (save)");
	expect(within(save).getByText("workflow.save")).toBeVisible();
	expect(screen.queryByText("Save")).not.toBeInTheDocument();
});

test("the description of a step shows while the pointer is on its name", async () => {
	// Arrange
	answerRun();
	await openRunPage();
	const name = within(node("Solve (solve)")).getByText("Solve");
	expect(screen.queryByText("Solves the network.")).not.toBeInTheDocument();

	// Act
	await userEvent.hover(name);

	// Assert
	expect(await screen.findByText("Solves the network.")).toBeVisible();
	await userEvent.unhover(name);
	await waitFor(() =>
		expect(screen.queryByText("Solves the network.")).not.toBeInTheDocument(),
	);
});

test("the node of a step has the step's description as its accessible description", async () => {
	// Arrange
	answerRun();

	// Act
	await openRunPage();

	// Assert
	expect(node("Change (raise)")).toHaveAccessibleDescription(
		"Changes one value of one component.",
	);
});

test("each argument of a step shows on its node, a reference as a modeller writes it", async () => {
	// Arrange
	answerRun();

	// Act
	await openRunPage();

	// Assert
	const change = within(node("Change (raise)"));
	expect(change.getAllByRole("term").map((term) => term.textContent)).toEqual([
		"net",
		"component_type",
		"name",
		"p_nom",
	]);
	expect(
		change.getAllByRole("definition").map((value) => value.textContent),
	).toEqual(["loop input", '"Generator"', '"gas"', "+ step_mw"]);
	expect(within(node("Load (load)")).getByText("base")).toBeVisible();
	expect(
		within(node("Finished when")).getByText("solve.network"),
	).toBeVisible();
	expect(
		within(node("Loop until (raise-loop)")).getByText("max_passes", {
			selector: "dd",
		}),
	).toBeVisible();
});

test("the steps that add, change and remove a constraint show its name, its expression and the change of its bound", async () => {
	// Arrange
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{
			kind: "step",
			id: "add-cap",
			step: "workflow.add_constraint",
			keywords: {
				name: "gas-cap",
				expression: 'sum(Generator[carrier="gas"].p) <= 1800',
			},
		},
		{
			kind: "step",
			id: "lower",
			step: "workflow.update_constraint",
			keywords: { name: "gas-cap", bound: { $scale: { $var: "cut" } } },
		},
		{
			kind: "step",
			id: "uncap",
			step: "workflow.remove_constraint",
			keywords: { name: "gas-cap" },
		},
	];
	graph.step_descriptions = {
		"workflow.add_constraint": stepDescription(
			"workflow.add_constraint",
			"Add constraint",
		),
		"workflow.update_constraint": stepDescription(
			"workflow.update_constraint",
			"Change constraint",
		),
		"workflow.remove_constraint": stepDescription(
			"workflow.remove_constraint",
			"Remove constraint",
		),
	};
	answerRun(graph);

	// Act
	await openRunPage();

	// Assert
	const shown = [
		"Add constraint (add-cap)",
		"Change constraint (lower)",
		"Remove constraint (uncap)",
	].map((name) =>
		within(node(name))
			.getAllByRole("definition")
			.map((value) => value.textContent),
	);
	expect(shown).toEqual([
		['"gas-cap"', '"sum(Generator[carrier=\\"gas\\"].p) <= 1800"'],
		['"gas-cap"', "× cut"],
		['"gas-cap"'],
	]);
});

test("the calculate step shows the network that it reads and its expression as text", async () => {
	// Arrange
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{ kind: "step", id: "solve", step: "workflow.solve" },
		{
			kind: "step",
			id: "wind-mw",
			step: "workflow.calculate",
			input: { $output: "solve", attributes: ["network"] },
			keywords: { expression: 'sum(Generator[carrier="wind"].p_nom)' },
		},
	];
	graph.step_descriptions = {
		"workflow.calculate": workflowStepDescription("workflow.calculate", {
			label: "Calculate",
			group: "Calculate",
		}),
	};
	answerRun(graph);

	// Act
	await openRunPage();

	// Assert
	const calculate = within(node("Calculate (wind-mw)"));
	expect(
		calculate.getAllByRole("term").map((term) => term.textContent),
	).toEqual(["net", "expression"]);
	expect(
		calculate.getAllByRole("definition").map((value) => value.textContent),
	).toEqual(["solve.network", '"sum(Generator[carrier=\\"wind\\"].p_nom)"']);
});

test("a loop test shows the pass number, the pass before and its arithmetic as text", async () => {
	// Arrange
	const wind = { $output: "wind-mw", attributes: [] };
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{
			kind: "loop_until",
			id: "cut-loop",
			max_passes: 10,
			on_limit: "stop",
			body: [
				{ kind: "step", id: "solve", step: "workflow.solve" },
				{
					kind: "finished_when",
					condition: {
						$any: [
							{
								$compare: {
									left: {
										$divide: [
											{ $abs: { $subtract: [wind, { $previous: wind }] } },
											{ $previous: wind },
										],
									},
									operator: "<",
									right: { $var: "tolerance" },
								},
							},
							{
								$compare: {
									left: { $pass_number: {} },
									operator: ">=",
									right: { $var: "passes" },
								},
							},
						],
					},
					value: { $output: "solve", attributes: ["network"] },
				},
			],
		},
	];
	answerRun(graph);

	// Act
	await openRunPage();

	// Assert
	expect(
		within(node("Finished when")).getByText(
			"abs(wind-mw - previous(wind-mw)) / previous(wind-mw) < tolerance or pass number >= passes",
		),
	).toBeInTheDocument();
});

test("a step that reads a node other than the one above it has an edge from that node", async () => {
	// Arrange
	answerRun();

	// Act
	await openRunPage();

	// Assert
	expect(
		screen.getByRole("img", { name: "Loop input to Change (raise)" }),
	).toBeInTheDocument();
	expect(
		screen.getAllByRole("img", { name: "Solve (solve) to Finished when" }),
	).toHaveLength(1);
});

test("a step in a branch that reads a node outside its condition has an edge from that node", async () => {
	// Arrange
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{ kind: "step", id: "load", step: "workflow.load" },
		{ kind: "step", id: "solve", step: "workflow.solve" },
		{
			kind: "condition",
			id: "solved",
			condition: { $output: "solve", attributes: ["is_feasible"] },
			// biome-ignore lint/suspicious/noThenProperty: the contract names a condition's first branch `then`.
			then: [
				{
					kind: "step",
					id: "save",
					step: "workflow.save",
					input: { $output: "load" },
				},
			],
			otherwise: [],
		},
	];
	answerRun(graph);

	// Act
	await openRunPage();

	// Assert
	expect(
		screen.getByRole("img", { name: "Load (load) to Save (save)" }),
	).toBeInTheDocument();
});

test("the variables of the run show above the graph, with the values it started with and the framework of a network", async () => {
	// Arrange
	answerRun();

	// Act
	await openRunPage();

	// Assert
	const variables = screen.getByRole("list", { name: "Variables" });
	expect(
		within(variables)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual([
		"base = Demo / short-of-supply (pypsa)",
		"step_mw = 20",
		"max_passes = 10",
	]);
});

test("a missing run shows that the workflow run is not found, naming it", async () => {
	// Arrange
	server.use(
		http.get("*/workflow-runs/:id", () =>
			problemResponse(
				404,
				"workflow-run-not-found",
				"no workflow run '3f2a9c0d5e'",
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await screen.findByText("Workflow run not found")).toBeInTheDocument();
	expect(
		screen.getByText("3f2a9c0d5e", {
			selector: "[data-slot=empty-description]",
		}),
	).toBeInTheDocument();
});

test("the breadcrumbs lead to the project of the run, and name the run", async () => {
	// Arrange
	answerRun();

	// Act
	await openRunPage();

	// Assert
	const trail = breadcrumbs();
	expect(within(trail).getByRole("link", { name: "Demo" })).toHaveAttribute(
		"href",
		"/projects/Demo",
	);
	expect(await within(trail).findByText("raise-gas")).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(within(trail).queryByText("Runs")).not.toBeInTheDocument();
	expect(within(trail).queryByText(ID)).not.toBeInTheDocument();
});

test("the stored code shows beside the graph, read-only, with a Copy button", async () => {
	// Arrange
	answerRun();

	// Act
	await openRunPage();

	// Assert
	const code = screen.getByRole("region", { name: "Code" });
	expect(
		within(code).getByText("# raise_gas.py, generated by tz_ps_workflow"),
	).toBeVisible();
	expect(
		within(code).getByText("from tz_ps_conductor import Network"),
	).toBeVisible();
	expect(within(code).queryByRole("textbox")).not.toBeInTheDocument();
	expect(within(code).getByRole("button", { name: "Copy" })).toBeVisible();
});

test("the code takes focus by keyboard after its Copy button, so that it scrolls by keyboard", async () => {
	// Arrange
	answerRun();
	await openRunPage();
	const code = screen.getByRole("region", { name: "Code" });
	const copy = within(code).getByRole("button", { name: "Copy" });
	act(() => copy.focus());

	// Act
	await userEvent.tab();

	// Assert
	const focused = document.activeElement as HTMLElement;
	expect(code).toContainElement(focused);
	expect(focused).toHaveTextContent("from tz_ps_conductor import Network");
});

test("a run whose code the server cannot read shows the reason, and the status of each step by its key", async () => {
	// Arrange
	const reason =
		"no tz_ps_workflow.steps entry point announces the module 'acme_steps'";
	answerUnreadableRun(
		reason,
		workflowRunStepPage([
			workflowRunStep("load"),
			workflowRunStep("check-gas", {
				status: "failed",
				detail: "the network has no Generator 'gas'",
			}),
		]),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const alert = await screen.findByRole("alert");
	expect(alert).toHaveTextContent(
		"The server cannot read the code of this run",
	);
	expect(alert).toHaveTextContent(reason);
	const steps = screen.getByRole("list", { name: "Steps" });
	expect(
		within(steps)
			.getAllByRole("listitem")
			.map((step) => step.textContent),
	).toEqual([
		"loadSucceeded",
		"check-gasFailedthe network has no Generator 'gas'",
	]);
	expect(screen.queryByRole("application")).not.toBeInTheDocument();
	expect(
		screen.queryByRole("region", { name: "Code" }),
	).not.toBeInTheDocument();
});

test("a failed poll of a running run that the server cannot read shows a note", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	answerUnreadableRun(
		"the code is gone",
		workflowRunStepPage([workflowRunStep("load")]),
	);
	let isServerDown = false;
	server.use(
		http.get("*/workflow-runs/:id", () =>
			isServerDown ? HttpResponse.error() : HttpResponse.json(workflowRun(ID)),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByText("The server cannot read the code of this run");

	// Act
	isServerDown = true;
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(await screen.findByText(RUN_REFRESH_FAILED)).toBeVisible();
});

test("a run that the server cannot read, with more steps than one page holds, says how many it shows", async () => {
	// Arrange
	answerUnreadableRun(
		"the code is gone",
		workflowRunStepPage([workflowRunStep("load")], { total: 1500 }),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await screen.findByText("The first 1 of 1,500 steps.")).toBeVisible();
});

test("a run that the server could read on an earlier visit, and cannot read now, shows the reason and the status of each step", async () => {
	// Arrange
	answerRun();
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("application", { name: "Workflow raise-gas" });
	const reason = "the step package 'acme_steps' failed to import";
	answerUnreadableRun(reason, workflowRunStepPage([workflowRunStep("load")]));
	await act(() =>
		router.navigate({ to: "/projects/$project", params: { project: "Demo" } }),
	);

	// Act
	await act(() =>
		router.navigate({ to: "/workflow-runs/$id", params: { id: ID } }),
	);

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(reason);
	expect(
		within(screen.getByRole("list", { name: "Steps" }))
			.getAllByRole("listitem")
			.map((step) => step.textContent),
	).toEqual(["loadSucceeded"]);
	expect(screen.queryByRole("application")).not.toBeInTheDocument();
});

test("a run that fails to answer its graph for another reason shows the error page", async () => {
	// Arrange
	server.use(
		getGetWorkflowRunMockHandler(workflowRun(ID)),
		http.get("*/workflow-runs/:id/graph", () =>
			problemResponse(500, "internal-error", "The server failed."),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
	expect(screen.queryByRole("list", { name: "Steps" })).not.toBeInTheDocument();
});

test.each<[NodeStatus, string, Tone]>([
	["not_started", "Not started", "muted"],
	["running", "Running", "active"],
	["succeeded", "Succeeded", "success"],
	["infeasible", "Infeasible", "warning"],
	["not_converged", "Not converged", "warning"],
	["failed", "Failed", "danger"],
	["cancelled", "Cancelled", "neutral"],
	["stopped", "Stopped", "halted"],
	["reused", "Reused", "info"],
	["skipped", "Skipped", "muted"],
])(
	"a node that is %s shows %s on it, in the %s tone",
	async (status, word, tone) => {
		// Arrange
		answerRun();
		answerNodes(
			workflowRunNodes({ nodes: [workflowRunNode("check-gas", { status })] }),
		);

		// Act
		await openRunPage();

		// Assert
		const pill = within(node("Check (check-gas)")).getByText(word);
		expect(toneOf(pill)).toBe(tone);
	},
);

test("a condition shows its status, and a step in the path that did not run shows skipped", async () => {
	// Arrange
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{
			kind: "condition",
			id: "cheap-enough",
			condition: true,
			// biome-ignore lint/suspicious/noThenProperty: the contract names a condition's first branch `then`.
			then: [{ kind: "step", id: "load", step: "workflow.load" }],
			otherwise: [{ kind: "step", id: "save", step: "workflow.save" }],
		},
	];
	answerRun(graph);
	answerNodes(
		workflowRunNodes({
			status: "succeeded",
			nodes: [
				workflowRunNode("cheap-enough"),
				workflowRunNode("load"),
				workflowRunNode("save", { status: "skipped" }),
			],
			passes: [],
		}),
	);

	// Act
	await openRunPage();

	// Assert
	expect(
		within(node("If (cheap-enough)")).getByText("Succeeded"),
	).toBeVisible();
	expect(within(node("Save (save)")).getByText("Skipped")).toBeVisible();
});

test("a failed node shows its reason", async () => {
	// Arrange
	answerRun();
	answerNodes(
		workflowRunNodes({
			status: "failed",
			nodes: [
				workflowRunNode("load"),
				workflowRunNode("check-gas", {
					status: "failed",
					detail: "the network has no Generator 'gas'",
				}),
			],
			passes: [],
		}),
	);

	// Act
	await openRunPage();

	// Assert
	const check = within(node("Check (check-gas)"));
	expect(check.getByText("Failed")).toBeVisible();
	expect(check.getByText("the network has no Generator 'gas'")).toBeVisible();
	expect(within(node("Load (load)")).queryByText("reason")).toBeNull();
});

test("a failed step shows its reason after its arguments, apart from an argument named reason", async () => {
	// Arrange
	const errors = vi.spyOn(console, "error");
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			keywords: { reason: "by hand" },
		},
	];
	answerRun(graph);
	answerNodes(
		workflowRunNodes({
			status: "failed",
			nodes: [
				workflowRunNode("load", {
					status: "failed",
					detail: "the network has no Generator 'gas'",
				}),
			],
			passes: [],
		}),
	);

	// Act
	await openRunPage();

	// Assert
	expect(
		within(node("Load (load)"))
			.getAllByRole("definition")
			.map((value) => value.textContent),
	).toEqual(['"by hand"', "the network has no Generator 'gas'"]);
	expect(errors.mock.calls.flat().join(" ")).not.toContain("same key");
});

test("a run that failed says why, above the graph", async () => {
	// Arrange
	server.use(
		getGetWorkflowRunMockHandler(workflowRun(ID, { status: "failed" })),
		getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)),
	);
	answerNodes(
		workflowRunNodes({
			status: "failed",
			nodes: [
				workflowRunNode("load"),
				workflowRunNode("raise", {
					step_key: "raise-loop/1/raise",
					passes: [1],
					status: "failed",
					detail: "no component 'gas' of type 'generator'",
				}),
			],
		}),
	);

	// Act
	await openRunPage();

	// Assert
	const failure = await screen.findByRole("alert");
	expect(failure).toHaveTextContent("raise failed");
	expect(failure).toHaveTextContent("no component 'gas' of type 'generator'");
});

test("while a run is in progress, the running pass is selected, and the body's nodes show its statuses", async () => {
	// Arrange
	answerRun();
	answerNodes(workflowRunNodes());

	// Act
	await openRunPage();

	// Assert
	expect(
		within(passesOf("Loop until (raise-loop)"))
			.getAllByRole("button")
			.map((pass) => pass.getAttribute("aria-label")),
	).toEqual(["Pass 1: Infeasible", "Pass 2: Running"]);
	expect(
		within(passesOf("Loop until (raise-loop)"))
			.getAllByRole("button")
			.map(toneOf),
	).toEqual(["warning", "active"]);
	expect(selectedPassOf("Loop until (raise-loop)")).toHaveAccessibleName(
		"Pass 2: Running",
	);
	expect(
		within(node("Loop until (raise-loop)")).getByText("Running"),
	).toBeVisible();
	expect(within(node("Solve (solve)")).getByText("Running")).toBeVisible();
	expect(within(node("Change (raise)")).getByText("Not started")).toBeVisible();
	expect(screen.queryByText(INFEASIBLE_REASON)).not.toBeInTheDocument();
});

test("a pass the modeller selects sets the statuses of the body's nodes, with their reasons", async () => {
	// Arrange
	answerRun();
	answerNodes(workflowRunNodes());
	await openRunPage();

	// Act
	await userEvent.click(
		within(passesOf("Loop until (raise-loop)")).getByRole("button", {
			name: "Pass 1: Infeasible",
		}),
	);

	// Assert
	expect(selectedPassOf("Loop until (raise-loop)")).toHaveAccessibleName(
		"Pass 1: Infeasible",
	);
	const solve = within(node("Solve (solve)"));
	expect(solve.getByText("Infeasible")).toBeVisible();
	expect(solve.getByText(INFEASIBLE_REASON)).toBeVisible();
	expect(within(node("Change (raise)")).getByText("Succeeded")).toBeVisible();
});

test("once the run ends, the last pass is selected", async () => {
	// Arrange
	answerRun();
	answerNodes(
		workflowRunNodes({
			status: "succeeded",
			nodes: [
				workflowRunNode("raise-loop"),
				workflowRunNode("solve", {
					step_key: "raise-loop/1/solve",
					passes: [1],
					status: "infeasible",
					detail: INFEASIBLE_REASON,
				}),
				workflowRunNode("solve", {
					step_key: "raise-loop/2/solve",
					passes: [2],
				}),
				workflowRunNode("raise", {
					step_key: "raise-loop/2/raise",
					passes: [2],
					status: "skipped",
				}),
			],
			passes: [
				workflowRunPass("raise-loop", [1], {
					status: "infeasible",
					detail: INFEASIBLE_REASON,
				}),
				workflowRunPass("raise-loop", [2]),
			],
		}),
	);

	// Act
	await openRunPage();

	// Assert
	expect(selectedPassOf("Loop until (raise-loop)")).toHaveAccessibleName(
		"Pass 2: Succeeded",
	);
	expect(within(node("Solve (solve)")).getByText("Succeeded")).toBeVisible();
	expect(within(node("Change (raise)")).getByText("Skipped")).toBeVisible();
});

test("a loop inside a loop has a strip for the passes inside the selected pass of the outer loop", async () => {
	// Arrange
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{
			kind: "loop_until",
			id: "outer",
			max_passes: 3,
			on_limit: "stop",
			body: [
				{
					kind: "loop_until",
					id: "inner",
					max_passes: 3,
					on_limit: "continue",
					body: [{ kind: "step", id: "solve", step: "workflow.solve" }],
				},
			],
		},
	];
	answerRun(graph);
	answerNodes({
		status: "running",
		nodes: [
			workflowRunNode("outer", { status: "running" }),
			workflowRunNode("inner", { step_key: "outer/1/inner", passes: [1] }),
			workflowRunNode("solve", {
				step_key: "outer/1/inner/1/solve",
				passes: [1, 1],
				status: "infeasible",
				detail: INFEASIBLE_REASON,
			}),
			workflowRunNode("solve", {
				step_key: "outer/1/inner/2/solve",
				passes: [1, 2],
			}),
			workflowRunNode("inner", {
				step_key: "outer/2/inner",
				passes: [2],
				status: "running",
			}),
			workflowRunNode("solve", {
				step_key: "outer/2/inner/1/solve",
				passes: [2, 1],
				status: "running",
			}),
		],
		passes: [
			workflowRunPass("outer", [1]),
			workflowRunPass("outer/1/inner", [1, 1], {
				status: "infeasible",
				detail: INFEASIBLE_REASON,
			}),
			workflowRunPass("outer/1/inner", [1, 2]),
			workflowRunPass("outer", [2], { status: "running" }),
			workflowRunPass("outer/2/inner", [2, 1], { status: "running" }),
		],
	});
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("application", { name: "Workflow raise-gas" });
	const innerPasses = () =>
		within(passesOf("Loop until (inner)"))
			.getAllByRole("button")
			.map((pass) => pass.getAttribute("aria-label"));
	expect(innerPasses()).toEqual(["Pass 1: Running"]);

	// Act
	await userEvent.click(
		within(passesOf("Loop until (outer)")).getByRole("button", {
			name: "Pass 1: Succeeded",
		}),
	);

	// Assert
	expect(innerPasses()).toEqual(["Pass 1: Infeasible", "Pass 2: Succeeded"]);
	expect(selectedPassOf("Loop until (inner)")).toHaveAccessibleName(
		"Pass 2: Succeeded",
	);
	expect(within(node("Solve (solve)")).getByText("Succeeded")).toBeVisible();
});

test("the poll of the statuses stops when the run ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	answerRunReads(workflowRun(ID));
	server.use(getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)));
	const ended = workflowRunNodes({
		status: "succeeded",
		nodes: [workflowRunNode("save")],
		passes: [],
	});
	const reads = answerNodes(workflowRunNodes(), workflowRunNodes(), ended);
	await openRunPage();
	expect(within(node("Save (save)")).getByText("Not started")).toBeVisible();

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(reads).toHaveLength(3));
	await act(() => vi.advanceTimersByTimeAsync(15_000));

	// Assert
	expect(reads).toHaveLength(3);
	expect(
		await within(node("Save (save)")).findByText("Succeeded"),
	).toBeVisible();
});

test("a failed poll of the statuses shows a note until a read succeeds", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	answerRunReads(workflowRun(ID));
	server.use(getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)));
	let isServerDown = false;
	server.use(
		http.get("*/workflow-runs/:id/nodes", () =>
			isServerDown
				? HttpResponse.error()
				: HttpResponse.json(workflowRunNodes()),
		),
	);
	await openRunPage();

	// Act
	isServerDown = true;
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(await screen.findByText(REFRESH_FAILED)).toBeVisible();
	isServerDown = false;
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() =>
		expect(screen.queryByText(REFRESH_FAILED)).not.toBeInTheDocument(),
	);
});

test("the poll of the statuses stops after an answer that the next poll cannot change", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	answerRunReads(workflowRun(ID));
	server.use(getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)));
	let reads = 0;
	server.use(
		http.get("*/workflow-runs/:id/nodes", () => {
			reads += 1;
			return reads === 1
				? HttpResponse.json(workflowRunNodes())
				: problemResponse(409, "workflow-run-unreadable", "No Python 3.14.");
		}),
	);
	await openRunPage();

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(reads).toBe(2));
	await act(() => vi.advanceTimersByTimeAsync(15_000));

	// Assert
	expect(reads).toBe(2);
	expect(screen.getByText(REFRESH_FAILED)).toBeVisible();
});

test("a stopped run shows Stopped in its header, in its own tone", async () => {
	// Arrange
	answerRunReads(workflowRun(ID, { status: "stopped" }));
	server.use(getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)));
	answerNodes(workflowRunNodes({ status: "stopped", nodes: [], passes: [] }));

	// Act
	await openRunPage();

	// Assert
	expect(toneOf(screen.getByText("Stopped"))).toBe("halted");
});

// The proving workflow of the loop over a list, cut to two steps in its body.
function tenYearsGraph(): WorkflowRunGraph {
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{ kind: "step", id: "years-of-base", step: "workflow.list_years" },
		{
			kind: "for_each",
			id: "years",
			start: { $output: "load", attributes: [] },
			items: { $output: "years-of-base", attributes: [] },
			body: [
				{
					kind: "step",
					id: "cut-year",
					step: "workflow.slice_year",
					keywords: { year: { $loop_item: {} } },
				},
				{ kind: "step", id: "solve", step: "workflow.solve" },
			],
		},
	];
	graph.step_descriptions = {
		...graph.step_descriptions,
		"workflow.list_years": stepDescription("workflow.list_years", "List years"),
		"workflow.slice_year": stepDescription("workflow.slice_year", "Slice year"),
	};
	return graph;
}

function yearsNodes(
	passes: { status: NodeStatus; item: number }[],
): WorkflowRunNodes {
	return workflowRunNodes({
		status: "succeeded",
		nodes: [
			workflowRunNode("load"),
			workflowRunNode("years-of-base"),
			workflowRunNode("years"),
			...passes.flatMap(({ status }, index) =>
				["cut-year", "solve"].map((stepId) =>
					workflowRunNode(stepId, {
						step_key: `years/${index + 1}/${stepId}`,
						passes: [index + 1],
						status,
					}),
				),
			),
		],
		passes: passes.map(({ status, item }, index) =>
			workflowRunPass("years", [index + 1], { status, item }),
		),
	});
}

test("a loop over a list draws as a group with its start and its items, and holds its body below the loop input", async () => {
	// Arrange
	answerRun(tenYearsGraph());

	// Act
	await openRunPage();

	// Assert
	const loop = within(node("For each (years)"));
	expect(loop.getAllByRole("term").map((term) => term.textContent)).toEqual([
		"start",
		"items",
	]);
	expect(
		loop.getAllByRole("definition").map((value) => value.textContent),
	).toEqual(["load", "years-of-base"]);
	const body = ["Loop input", "Slice year (cut-year)", "Solve (solve)"].map(
		boxNamed,
	);
	expect(isTopToBottom(body)).toBe(true);
	expect(
		body.map((box) => isInside(box, boxNamed("For each (years)"))),
	).toEqual([true, true, true]);
	expect(
		within(node("Slice year (cut-year)")).getByText("loop item"),
	).toBeVisible();
	expect(
		screen.getByRole("img", { name: "Load (load) to For each (years)" }),
	).toBeInTheDocument();
});

function gridPriceSweepGraph(): WorkflowRunGraph {
	const graph = workflowRunGraph(ID);
	graph.workflow.steps = [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{
			kind: "branches",
			id: "sweep",
			over: { price: [80, 120] },
			max_parallel: 4,
			body: [
				{
					kind: "step",
					id: "set-price",
					step: "workflow.update_component",
					keywords: { marginal_cost: { $branch_value: "price" } },
				},
				{ kind: "step", id: "solve", step: "workflow.solve" },
			],
		},
	];
	graph.step_descriptions = {
		...graph.step_descriptions,
		"workflow.update_component": stepDescription(
			"workflow.update_component",
			"Update component",
		),
	};
	return graph;
}

function sweepNodes(statuses: NodeStatus[]): WorkflowRunNodes {
	return workflowRunNodes({
		status: "partially_succeeded",
		nodes: [
			workflowRunNode("load"),
			workflowRunNode("sweep", { status: "partially_succeeded" }),
			...statuses.flatMap((status, index) =>
				["set-price", "solve"].map((stepId) =>
					workflowRunNode(stepId, {
						step_key: `sweep/${index + 1}/${stepId}`,
						passes: [index + 1],
						status,
					}),
				),
			),
		],
		passes: statuses.map((status, index) => ({
			loop_key: "sweep",
			passes: [index + 1],
			status,
			detail: null,
			item: { price: index === 0 ? 80 : 120 },
		})),
	});
}

test("a branches step draws as a group with its branch values, and holds its body below the branch start", async () => {
	// Arrange
	answerRun(gridPriceSweepGraph());

	// Act
	await openRunPage();

	// Assert
	const sweep = within(node("Branches (sweep)"));
	expect(sweep.getAllByRole("term").map((term) => term.textContent)).toEqual([
		"price",
		"max_parallel",
	]);
	const body = [
		"Branch start",
		"Update component (set-price)",
		"Solve (solve)",
	].map(boxNamed);
	expect(isTopToBottom(body)).toBe(true);
	expect(
		body.map((box) => isInside(box, boxNamed("Branches (sweep)"))),
	).toEqual([true, true, true]);
});

test("the strip of a branches step shows one branch for each set of values, in the colour of its status", async () => {
	// Arrange
	answerRun(gridPriceSweepGraph());
	answerNodes(sweepNodes(["succeeded", "failed"]));

	// Act
	await openRunPage();

	// Assert
	const dots = within(passesOf("Branches (sweep)")).getAllByRole("button");
	expect(dots.map(toneOf)).toEqual(["success", "danger"]);
});

test("the strip of a loop over a list shows one pass for each item, each with its item, in the colour of its status", async () => {
	// Arrange
	answerRun(tenYearsGraph());
	answerNodes(
		yearsNodes([
			{ status: "reused", item: 2025 },
			{ status: "reused", item: 2026 },
			{ status: "succeeded", item: 2027 },
		]),
	);

	// Act
	await openRunPage();

	// Assert
	const dots = within(passesOf("For each (years)")).getAllByRole("button");
	expect(dots.map((dot) => dot.getAttribute("aria-label"))).toEqual([
		"Pass 1 (2025): Reused",
		"Pass 2 (2026): Reused",
		"Pass 3 (2027): Succeeded",
	]);
	expect(dots.map(toneOf)).toEqual(["info", "info", "success"]);
	expect(selectedPassOf("For each (years)")).toHaveAccessibleName(
		"Pass 3 (2027): Succeeded",
	);
});

test("a reused pass that the modeller selects shows each node of its body as reused", async () => {
	// Arrange
	answerRun(tenYearsGraph());
	answerNodes(
		yearsNodes([
			{ status: "reused", item: 2025 },
			{ status: "succeeded", item: 2026 },
		]),
	);
	await openRunPage();

	// Act
	await userEvent.click(
		within(passesOf("For each (years)")).getByRole("button", {
			name: "Pass 1 (2025): Reused",
		}),
	);

	// Assert
	expect(
		within(node("Slice year (cut-year)")).getByText("Reused"),
	).toBeVisible();
	expect(within(node("Solve (solve)")).getByText("Reused")).toBeVisible();
});

test("before a loop over a list starts, its strip shows no pass, and its body shows not started", async () => {
	// Arrange
	answerRun(tenYearsGraph());
	answerNodes(
		workflowRunNodes({
			status: "running",
			nodes: [
				workflowRunNode("load"),
				workflowRunNode("years-of-base", { status: "running" }),
				workflowRunNode("years", { status: "not_started" }),
				...["cut-year", "solve"].map((stepId) =>
					workflowRunNode(stepId, {
						step_key: `years/1/${stepId}`,
						passes: [1],
						status: "not_started",
					}),
				),
			],
			passes: [],
		}),
	);

	// Act
	await openRunPage();

	// Assert
	expect(within(passesOf("For each (years)")).queryAllByRole("button")).toEqual(
		[],
	);
	expect(
		within(node("Slice year (cut-year)")).getByText("Not started"),
	).toBeVisible();
	expect(within(node("Solve (solve)")).getByText("Not started")).toBeVisible();
});

test("the header shows the status of the run and its time, which counts while the run is in flight", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.setSystemTime(new Date("2026-11-20T09:00:43Z"));
	const running = workflowRun(ID);
	const succeeded = workflowRun(ID, {
		status: "succeeded",
		finished_at: "2026-11-20T09:01:13Z",
	});
	const reads = answerRunReads(running, succeeded);
	server.use(getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)));
	answerNodes(workflowRunNodes({ nodes: [], passes: [] }));
	await openRunPage();
	expect(screen.getByText("Running")).toBeVisible();
	expect(screen.getByText(/^4[23]s$/)).toBeVisible();
	await act(() => vi.advanceTimersByTimeAsync(3_000));
	expect(screen.getByText(/^4[56]s$/)).toBeVisible();

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(reads.length).toBeGreaterThanOrEqual(2));
	const readsAtEnd = reads.length;
	await act(() => vi.advanceTimersByTimeAsync(15_000));

	// Assert
	expect(await screen.findByText("Succeeded")).toBeVisible();
	expect(screen.getByText("1m 12s")).toBeVisible();
	expect(reads).toHaveLength(readsAtEnd);
});

function answerRunKeptUntil(expires_at: string | null) {
	server.use(
		getGetWorkflowRunMockHandler(
			workflowRun(ID, {
				status: expires_at === null ? "running" : "succeeded",
				finished_at: expires_at === null ? null : "2026-11-20T09:05:00Z",
				expires_at,
			}),
		),
		getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)),
	);
}

test("an ended run says the day it is kept until", async () => {
	// Arrange
	answerRunKeptUntil("2026-12-20T09:05:00Z");

	// Act
	await openRunPage();

	// Assert
	const shown = await screen.findByText("20 Dec 2026");
	expect(shown.closest("span")).toHaveTextContent("kept until 20 Dec 2026");
});

test("a run that has not ended says nothing about being kept", async () => {
	// Arrange
	answerRunKeptUntil(null);

	// Act
	await openRunPage();

	// Assert
	expect(screen.queryByText(/kept until/)).not.toBeInTheDocument();
});
