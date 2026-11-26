import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getGetWorkflowRunStepPreviewQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowRunGraphMockHandler,
	getGetWorkflowRunMockHandler,
	getGetWorkflowRunStepPreviewMockHandler,
	getListWorkflowRunNodesMockHandler,
	getSaveWorkflowRunStepOutputMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { delay, http } from "msw";
import { expect, test } from "vitest";
import {
	network,
	networkPage,
	project,
	projectPage,
	workflowRun,
	workflowRunGraph,
	workflowRunNode,
	workflowRunNodes,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithQuery,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { StepPreviewPanel } from "./step-preview-panel";

const ID = "3f2a9c0d5e";

const PAGE = `/workflow-runs/${ID}`;

const PREVIEW = {
	step_key: "load",
	value: { is_feasible: true, objective: "NaN" },
	is_cut: false,
	tables: [
		{
			name: "Generator",
			columns: ["name", "p_nom"],
			rows: [
				["gas", 110],
				["solar", 0],
			],
			row_count: 25,
		},
	],
};

function answerRun() {
	server.use(
		getGetWorkflowRunMockHandler(workflowRun(ID)),
		getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)),
		getListWorkflowRunNodesMockHandler(workflowRunNodes()),
	);
}

// The Output region is rendered before a step is opened, so waiting for it proves nothing
// about the preview. Each test waits for the content it reads.
async function openStep(title: string) {
	const rendered = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("application", { name: "Workflow raise-gas" });
	await userEvent.click(await screen.findByRole("button", { name: title }));
	return rendered;
}

function panel() {
	return screen.getByRole("region", { name: "Output" });
}

test("the output panel asks for a step until one is opened", async () => {
	// Arrange
	answerRun();

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("application", { name: "Workflow raise-gas" });
	expect(panel()).toHaveTextContent(
		"Select a step to read the first rows of its output.",
	);
});

test("an opened step shows the first rows of its output and the whole count", async () => {
	// Arrange
	answerRun();
	server.use(getGetWorkflowRunStepPreviewMockHandler(PREVIEW));

	// Act
	await openStep("Load");

	// Assert
	const table = await within(panel()).findByRole("region", {
		name: "Generator",
	});
	expect(table).toHaveTextContent("2 of 25 rows");
	expect(within(table).getByRole("cell", { name: "gas" })).toBeInTheDocument();
	expect(panel()).toHaveTextContent("objective");
});

test("a step whose output holds no network offers no save", async () => {
	// Arrange: a plain output, such as a number, has no table of components.
	answerRun();
	server.use(
		getGetWorkflowRunStepPreviewMockHandler({
			...PREVIEW,
			value: 42,
			tables: [],
		}),
	);

	// Act
	await openStep("Load");

	// Assert
	await waitFor(() => expect(panel()).toHaveTextContent("42"));
	expect(
		screen.queryByRole("button", { name: "Save output…" }),
	).not.toBeInTheDocument();
});

test("a value the server shortened says so", async () => {
	// Arrange
	answerRun();
	server.use(
		getGetWorkflowRunStepPreviewMockHandler({ ...PREVIEW, is_cut: true }),
	);

	// Act
	await openStep("Load");

	// Assert
	await within(panel()).findByRole("region", { name: "Generator" });
	expect(panel()).toHaveTextContent("This value is shortened.");
});

test("a value the server sent whole says nothing about being shortened", async () => {
	// Arrange
	answerRun();
	server.use(getGetWorkflowRunStepPreviewMockHandler(PREVIEW));

	// Act
	await openStep("Load");

	// Assert
	await within(panel()).findByRole("region", { name: "Generator" });
	expect(panel()).not.toHaveTextContent("shortened");
});

test("a step whose outputs the cache deleted says they are gone", async () => {
	// Arrange
	answerRun();
	server.use(
		http.get("*/workflow-runs/:id/preview", () =>
			problemResponse(410, "step-output-expired", "gone"),
		),
	);

	// Act
	await openStep("Load");

	// Assert
	await screen.findByText(/The outputs of this run are gone\./);
	expect(panel()).toHaveTextContent("The outputs of this run are gone.");
});

test("a step with no preview names its status in words, not in the wire value", async () => {
	// Arrange
	server.use(
		getGetWorkflowRunMockHandler(workflowRun(ID)),
		getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)),
		getListWorkflowRunNodesMockHandler(
			workflowRunNodes({
				nodes: [workflowRunNode("load", { status: "not_started" })],
			}),
		),
		http.get("*/workflow-runs/:id/preview", () =>
			problemResponse(404, "step-preview-not-found", "absent"),
		),
	);

	// Act
	await openStep("Load");

	// Assert
	await screen.findByText(/This step is not started\./);
	expect(panel()).toHaveTextContent("This step is not started.");
	expect(panel()).not.toHaveTextContent("not_started");
});

test("a step that answered nothing says why", async () => {
	// Arrange
	answerRun();
	server.use(
		http.get("*/workflow-runs/:id/preview", () =>
			problemResponse(404, "step-preview-not-found", "absent"),
		),
	);

	// Act
	await openStep("Load");

	// Assert
	await screen.findByText(/This step answered nothing/);
	expect(panel()).toHaveTextContent("This step answered nothing");
});

test("a preview that failed before its step ended is read again once the step succeeds", async () => {
	// Arrange
	answerRun();
	let reads = 0;
	server.use(
		http.get("*/workflow-runs/:id/preview", () => {
			reads += 1;
			return reads === 1
				? problemResponse(404, "step-preview-not-found", "absent")
				: Response.json(PREVIEW);
		}),
	);

	// Act
	await openStep("Load");

	// Assert
	await within(panel()).findByRole("region", { name: "Generator" });
	expect(reads).toBe(2);
});

test("a preview that failed before an infeasible step ended is read again", async () => {
	// Arrange
	let reads = 0;
	server.use(
		getGetWorkflowRunMockHandler(workflowRun(ID)),
		getGetWorkflowRunGraphMockHandler(workflowRunGraph(ID)),
		getListWorkflowRunNodesMockHandler(
			workflowRunNodes({
				nodes: [workflowRunNode("load", { status: "infeasible" })],
			}),
		),
		http.get("*/workflow-runs/:id/preview", () => {
			reads += 1;
			return reads === 1
				? problemResponse(404, "step-preview-not-found", "absent")
				: Response.json(PREVIEW);
		}),
	);

	// Act
	await openStep("Load");

	// Assert
	await within(panel()).findByRole("region", { name: "Generator" });
	expect(reads).toBe(2);
});

test("a second failed read of the preview stops the reads", async () => {
	// Arrange
	answerRun();
	let reads = 0;
	server.use(
		// The answer waits, so React renders the pending state of the refetch, which is
		// what an unguarded effect reads as a fresh failure.
		http.get("*/workflow-runs/:id/preview", async () => {
			reads += 1;
			await delay(20);
			return problemResponse(404, "step-preview-not-found", "absent");
		}),
	);

	// Act
	await openStep("Load");

	// Assert
	await screen.findByText(/This step answered nothing/);
	await waitFor(() => expect(reads).toBe(2));
	await new Promise((settle) => setTimeout(settle, 500));
	expect(reads).toBe(2);
});

test("a failed refresh of the preview keeps the output and the save dialog it holds", async () => {
	// Arrange
	answerRun();
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(PREVIEW),
		getListProjectsMockHandler(projectPage([project("Demo")])),
		getListNetworksMockHandler(networkPage([])),
	);
	const { queryClient } = await openStep("Load");
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);
	await screen.findByRole("dialog");

	// Act
	let failedReads = 0;
	server.use(
		http.get("*/workflow-runs/:id/preview", async () => {
			failedReads += 1;
			await delay(20);
			return problemResponse(410, "step-output-expired", "gone");
		}),
	);
	await act(() =>
		queryClient.refetchQueries({
			queryKey: getGetWorkflowRunStepPreviewQueryKey(ID, { step: "load" }),
		}),
	);
	// The error reaches the panel after the request, through a scheduled notification.
	await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
	await new Promise((settle) => setTimeout(settle, 200));

	// Assert
	expect(failedReads).toBe(1);
	expect(screen.getByRole("dialog")).toBeInTheDocument();
	// The open dialog hides the rest of the page from the accessibility tree.
	const output = screen.getByRole("region", { name: "Output", hidden: true });
	expect(
		within(output).getByRole("region", { name: "Generator", hidden: true }),
	).toBeInTheDocument();
});

test("the save dialog suggests the next free name of the chosen project", async () => {
	// Arrange
	answerRun();
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(PREVIEW),
		getListProjectsMockHandler(projectPage([project("Demo")])),
		getListNetworksMockHandler(networkPage([network("Demo", "New network 1")])),
	);
	await openStep("Load");
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);
	const dialog = await screen.findByRole("dialog");

	// Act
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name: "Demo" }));

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("New network 2"),
	);
});

test("a name held in one project is free in another, and Save is enabled again", async () => {
	// Arrange
	answerRun();
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(PREVIEW),
		getListProjectsMockHandler(
			projectPage([project("Demo"), project("Spare")]),
		),
		http.get("*/projects/:project/networks", ({ params }) =>
			Response.json(
				params.project === "Demo"
					? networkPage([network("Demo", "taken")])
					: networkPage([]),
			),
		),
	);
	await openStep("Load");
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);
	const dialog = await screen.findByRole("dialog");
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name: "Demo" }));
	await userEvent.clear(within(dialog).getByLabelText("Name"));
	await userEvent.type(within(dialog).getByLabelText("Name"), "taken");
	await screen.findByText("A network named taken already exists.");

	// Act
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name: "Spare" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByText("A network named taken already exists."),
		).not.toBeInTheDocument(),
	);
	expect(
		within(dialog).getByRole("button", { name: "Save network" }),
	).toBeEnabled();
});

test("a step of another run gets a retry of its own", async () => {
	// Arrange
	const reads: string[] = [];
	server.use(
		http.get("*/workflow-runs/:id/preview", async ({ params }) => {
			reads.push(String(params.id));
			await delay(20);
			return problemResponse(404, "step-preview-not-found", "absent");
		}),
	);
	const nodes = workflowRunNodes({ nodes: [workflowRunNode("load")] });
	const { rerender } = renderWithQuery(
		<StepPreviewPanel runId="run-one" stepKey="load" nodes={nodes} />,
	);
	await waitFor(() => expect(reads).toEqual(["run-one", "run-one"]));

	// Act
	rerender(<StepPreviewPanel runId="run-two" stepKey="load" nodes={nodes} />);

	// Assert
	await waitFor(() =>
		expect(reads).toEqual(["run-one", "run-one", "run-two", "run-two"]),
	);
});

test("the panel saves the output as a new network", async () => {
	// Arrange
	answerRun();
	let sent: unknown;
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(PREVIEW),
		getListProjectsMockHandler(projectPage([project("Demo")])),
		getListNetworksMockHandler(networkPage([])),
		getSaveWorkflowRunStepOutputMockHandler(async ({ request }) => {
			sent = await request.json();
			return { project: "Demo", name: "data-centre-160", version_id: "v-1" };
		}),
	);
	await openStep("Load");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);
	const dialog = await screen.findByRole("dialog");
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name: "Demo" }));
	await userEvent.clear(within(dialog).getByLabelText("Name"));
	await userEvent.type(
		within(dialog).getByLabelText("Name"),
		"data-centre-160",
	);
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Save network" }),
	);

	// Assert
	await screen.findByText("Saved data-centre-160.");
	expect(sent).toEqual({
		step_key: "load",
		as_new_network: { project: "Demo", name: "data-centre-160" },
	});
});

test("a save refreshes the projects listing, which carries the network count", async () => {
	// Arrange
	answerRun();
	let projectReads = 0;
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(PREVIEW),
		http.get("*/projects", () => {
			projectReads += 1;
			return Response.json(projectPage([project("Demo")]));
		}),
		getListNetworksMockHandler(networkPage([])),
		getSaveWorkflowRunStepOutputMockHandler({
			project: "Demo",
			name: "data-centre-160",
			version_id: "v-1",
		}),
	);
	await openStep("Load");
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);
	const dialog = await screen.findByRole("dialog");
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name: "Demo" }));
	await userEvent.clear(within(dialog).getByLabelText("Name"));
	await userEvent.type(
		within(dialog).getByLabelText("Name"),
		"data-centre-160",
	);
	const before = projectReads;

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Save network" }),
	);

	// Assert
	await screen.findByText("Saved data-centre-160.");
	await waitFor(() => expect(projectReads).toBeGreaterThan(before));
});

test("a name typed with spaces at either end is saved trimmed", async () => {
	// Arrange
	answerRun();
	let sent: unknown;
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(PREVIEW),
		getListProjectsMockHandler(projectPage([project("Demo")])),
		getListNetworksMockHandler(networkPage([])),
		getSaveWorkflowRunStepOutputMockHandler(async ({ request }) => {
			sent = await request.json();
			return { project: "Demo", name: "data-centre-160", version_id: "v-1" };
		}),
	);
	await openStep("Load");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);
	const dialog = await screen.findByRole("dialog");
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name: "Demo" }));
	await userEvent.clear(within(dialog).getByLabelText("Name"));
	await userEvent.type(
		within(dialog).getByLabelText("Name"),
		"  data-centre-160  ",
	);
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Save network" }),
	);

	// Assert
	await screen.findByText("Saved data-centre-160.");
	expect(sent).toEqual({
		step_key: "load",
		as_new_network: { project: "Demo", name: "data-centre-160" },
	});
});

test("the save dialog stays open while it submits, and Escape does not close it", async () => {
	// Arrange
	answerRun();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(PREVIEW),
		getListProjectsMockHandler(projectPage([project("Demo")])),
		getListNetworksMockHandler(networkPage([])),
		getSaveWorkflowRunStepOutputMockHandler(async () => {
			await held;
			return { project: "Demo", name: "data-centre-160", version_id: "v-1" };
		}),
	);
	await openStep("Load");
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);
	const dialog = await screen.findByRole("dialog");
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name: "Demo" }));
	await userEvent.clear(within(dialog).getByLabelText("Name"));
	await userEvent.type(
		within(dialog).getByLabelText("Name"),
		"data-centre-160",
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Save network" }),
	);
	await screen.findByRole("button", { name: "Saving…" });
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.getByRole("dialog")).toBeInTheDocument();
	release();
	await screen.findByText("Saved data-centre-160.");
});

test("the save dialog shows no error before the modeller types a name", async () => {
	// Arrange
	answerRun();
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(PREVIEW),
		getListProjectsMockHandler(projectPage([project("Demo")])),
		getListNetworksMockHandler(networkPage([])),
	);
	await openStep("Load");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);
	const dialog = await screen.findByRole("dialog");

	// Assert
	expect(dialog).not.toHaveTextContent("Enter a name");
});

test("the save dialog opens empty after a save, not on the name it just wrote", async () => {
	// Arrange
	answerRun();
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(PREVIEW),
		getListProjectsMockHandler(projectPage([project("Demo")])),
		getListNetworksMockHandler(networkPage([])),
		getSaveWorkflowRunStepOutputMockHandler({
			project: "Demo",
			name: "data-centre-160",
			version_id: "v-1",
		}),
	);
	await openStep("Load");
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);
	const first = await screen.findByRole("dialog");
	await userEvent.click(within(first).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name: "Demo" }));
	await userEvent.clear(within(first).getByLabelText("Name"));
	await userEvent.type(within(first).getByLabelText("Name"), "data-centre-160");
	await userEvent.click(
		within(first).getByRole("button", { name: "Save network" }),
	);
	await screen.findByText("Saved data-centre-160.");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save output…" }),
	);

	// Assert
	const second = await screen.findByRole("dialog");
	expect(within(second).getByLabelText("Name")).toHaveValue("");
});
