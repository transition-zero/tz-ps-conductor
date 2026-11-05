import { http } from "msw";
import { expect, test } from "vitest";
import { turnBetaModeOff, turnBetaModeOn } from "#/features/beta/beta-mode";
import type { WorkflowRunGraph } from "#/sdk/generated/model/workflowRunGraph";
import type { WorkflowRunStepPage } from "#/sdk/generated/model/workflowRunStepPage";
import {
	getGetWorkflowRunGraphMockHandler,
	getGetWorkflowRunMockHandler,
	getListWorkflowRunStepsMockHandler,
} from "#/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	workflowRun,
	workflowRunGraph,
	workflowRunStep,
	workflowRunStepPage,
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

const ID = "3f2a9c0d5e";
const PAGE = `/workflow-runs/${ID}`;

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

function node(name: string) {
	return screen.getByRole("group", { name });
}

interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

// React Flow places each node by a translate in its style, in graph units.
function boxOf(element: HTMLElement): Box {
	const [left = Number.NaN, top = Number.NaN] = (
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

test("the run page is not found, and reads no run, while beta mode is off", async () => {
	// Arrange
	const asked: string[] = [];
	server.use(
		getGetWorkflowRunMockHandler(({ request }) => {
			asked.push(request.url);
			return workflowRun(ID);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await screen.findByText("Page not found")).toBeInTheDocument();
	expect(asked).toEqual([]);
});

test("while beta mode is off, the run page has the breadcrumbs of any page that is not found", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByText("Page not found");
	expect(breadcrumbs()).toHaveTextContent(/^Projects$/);
});

test("the run page is not found once beta mode turns off", async () => {
	// Arrange
	turnBetaModeOn();
	server.use(
		getGetWorkflowRunMockHandler(
			workflowRun("3f2a9c0d5e", { name: "raise-gas" }),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { level: 1, name: "raise-gas" });

	// Act
	act(() => turnBetaModeOff());

	// Assert
	expect(await screen.findByText("Page not found")).toBeInTheDocument();
	expect(
		screen.queryByRole("heading", { level: 1, name: "raise-gas" }),
	).not.toBeInTheDocument();
	expect(breadcrumbs()).toHaveTextContent(/^Projects$/);
});

test("the workflow of milestone 1 draws in order, with its loop as a group that holds solve and change", async () => {
	// Arrange
	turnBetaModeOn();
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
	turnBetaModeOn();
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
	turnBetaModeOn();
	const graph = workflowRunGraph(ID);
	graph.step_descriptions["workflow.save"] = {
		version: 1,
		label: null,
		group: "Storage",
		description: null,
	};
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
	turnBetaModeOn();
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
	turnBetaModeOn();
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
	turnBetaModeOn();
	answerRun();

	// Act
	await openRunPage();

	// Assert
	const change = within(node("Change (raise)"));
	expect(change.getAllByRole("term").map((term) => term.textContent)).toEqual([
		"input",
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

test("a step that reads a node other than the one above it has an edge from that node", async () => {
	// Arrange
	turnBetaModeOn();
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
	turnBetaModeOn();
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

test("the variables of the run show above the graph, with the values it started with", async () => {
	// Arrange
	turnBetaModeOn();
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
		"base = Demo / short-of-supply",
		"step_mw = 20",
		"max_passes = 10",
	]);
});

test("a missing run shows that the workflow run is not found, naming it", async () => {
	// Arrange
	turnBetaModeOn();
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
	turnBetaModeOn();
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
	turnBetaModeOn();
	answerRun();

	// Act
	await openRunPage();

	// Assert
	const code = screen.getByRole("region", { name: "Code" });
	expect(
		within(code).getByText("# raise_gas.py, generated by tz_ps_workflow"),
	).toBeVisible();
	expect(
		within(code).getByText("from tz_ps_composer import Network"),
	).toBeVisible();
	expect(within(code).queryByRole("textbox")).not.toBeInTheDocument();
	expect(within(code).getByRole("button", { name: "Copy" })).toBeVisible();
});

test("the code takes focus by keyboard after its Copy button, so that it scrolls by keyboard", async () => {
	// Arrange
	turnBetaModeOn();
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
	expect(focused).toHaveTextContent("from tz_ps_composer import Network");
});

test("a run whose code the server cannot read shows the reason, and the status of each step by its key", async () => {
	// Arrange
	turnBetaModeOn();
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

test("a run that the server cannot read, with more steps than one page holds, says how many it shows", async () => {
	// Arrange
	turnBetaModeOn();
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
	turnBetaModeOn();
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
	turnBetaModeOn();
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
