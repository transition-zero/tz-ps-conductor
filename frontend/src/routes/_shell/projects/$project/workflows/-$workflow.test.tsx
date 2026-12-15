import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getGetNetworkResponseMock,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { getListWorkflowsMockHandler } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { delay, HttpResponse } from "msw";
import type { GroupProps, PanelProps } from "react-resizable-panels";
import { beforeEach, expect, test, vi } from "vitest";
import { useWorkflowDockWidth } from "@/features/workflows/use-workflow-dock-width";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { refuseLocalStorageWrites } from "@/test/local-storage";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { capabilities, server } from "@/test/server";
import { holdElsewhere } from "@/test/web-locks";
import {
	EMPTY_WORKFLOW,
	storedWorkflow as storedWorkflowOf,
} from "@/test/workflows";

const panels = vi.hoisted(() => ({
	onLayoutChanged: undefined as GroupProps["onLayoutChanged"],
	defaultSize: undefined as PanelProps["defaultSize"],
}));

vi.mock("react-resizable-panels", () => ({
	Group: ({ children, onLayoutChanged }: GroupProps) => {
		panels.onLayoutChanged = onLayoutChanged;
		return <div>{children}</div>;
	},
	Panel: ({ children, id, panelRef, defaultSize }: PanelProps) => {
		if (id === "dock") panels.defaultSize = defaultSize;
		if (panelRef && "current" in panelRef)
			panelRef.current = {
				collapse: () => {},
				expand: () => {},
				getSize: () => ({
					asPercentage: 0,
					inPixels: id === "dock" ? 400 : 600,
				}),
				isCollapsed: () => false,
				resize: () => {},
			};
		return <div>{children}</div>;
	},
	Separator: () => <hr />,
}));

const empty = { items: [], total: 0, limit: 0, offset: 0 };

const problem = (status: number, detail: string) =>
	HttpResponse.json(
		{ status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

const version = (name: string) => ({
	version_id: `${name}-v1`,
	version_number: 1,
	title: "",
	description: "",
	author: null,
	code_hash: "hash",
	created_at: "2026-12-01T10:00:00Z",
	parent_version_id: null,
	restored_from: null,
	copied_from: null,
});

const storedWorkflow = (name: string) =>
	storedWorkflowOf(name, EMPTY_WORKFLOW(name));

const listed = (name: string) => ({
	name,
	version: version(name),
	latest_run: null,
});

const draftWorkflow = (project: string, name: string) =>
	useWorkflowDrafts
		.getState()
		.create(project, name, { name, variables: [], steps: [] });

let workflowReads = 0;

beforeEach(() => {
	workflowReads = 0;
	server.use(
		getListRunsMockHandler(empty),
		getListProjectsMockHandler(empty),
		getListAllNetworksMockHandler(empty),
		getListNetworksMockHandler(empty),
		getGetProjectMockHandler(({ params }) =>
			getGetProjectResponseMock({ name: String(params.project) }),
		),
		getListWorkflowsMockHandler({ items: [] }),
		getGetWorkflowMockHandler(() => {
			workflowReads += 1;
			throw problem(404, "No such workflow.");
		}),
	);
});

const open = (name: string, search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/${name}${search}`,
	});

const serveStored = (name: string) =>
	server.use(
		getGetWorkflowMockHandler(() => {
			workflowReads += 1;
			return storedWorkflow(name);
		}),
	);

test("opens a new draft with Unsaved on the bar and no workspace tabs", async () => {
	// Arrange
	await draftWorkflow("Demo", "sweep-carbon-price");

	// Act
	await open("sweep-carbon-price", "?draft=true");

	// Assert
	expect(await screen.findByText("Unsaved")).toBeVisible();
	expect(
		screen.getByRole("button", {
			name: "Workflow sweep-carbon-price, switch network or workflow",
		}),
	).toBeVisible();
	expect(screen.queryByRole("navigation", { name: "Workspace" })).toBeNull();
	expect(workflowReads).toBe(0);
});

test("says so when the browser cannot discard the draft from the bar", async () => {
	// Arrange
	await draftWorkflow("Demo", "sweep");
	const { router } = await open("sweep", "?draft=true");
	await screen.findByText("Unsaved");
	refuseLocalStorageWrites("conductor:workflow-drafts");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));

	// Assert
	expect(
		await screen.findByText("Could not discard the workflow in this browser."),
	).toBeVisible();
	expect(router.state.location.pathname).toBe("/projects/Demo/workflows/sweep");
	expect(screen.getByText("Unsaved")).toBeVisible();
});

test("answers not found with Back to Demo when another tab discards the open draft", async () => {
	// Arrange
	await draftWorkflow("Demo", "sweep");
	await open("sweep", "?draft=true&tab=code");
	await screen.findByText("Unsaved");

	// Act
	act(() => useWorkflowDrafts.setState({ drafts: {} }));

	// Assert
	expect(await screen.findByText("No workflow named sweep")).toBeVisible();
	expect(screen.getByRole("link", { name: "Back to Demo" })).toHaveAttribute(
		"href",
		"/projects/Demo",
	);
	expect(document.querySelector("[data-slot=skeleton]")).toBeNull();
});

test("opens a draft while the capabilities read has not answered", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(async () => {
			await delay("infinite");
			return capabilities();
		}),
	);
	await draftWorkflow("Demo", "sweep-carbon-price");

	// Act
	await open("sweep-carbon-price", "?draft=true");

	// Assert
	expect(await screen.findByText("Unsaved")).toBeVisible();
});

test("leaves the user where they went when a discard waits for another tab's lock", async () => {
	// Arrange
	await draftWorkflow("Demo", "sweep");
	await draftWorkflow("Demo", "other");
	const { router } = await open("sweep", "?draft=true");
	await screen.findByText("Unsaved");
	const release = holdElsewhere("conductor:workflow-drafts");
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await waitFor(async () =>
		expect((await navigator.locks.query()).pending).toHaveLength(1),
	);
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "other" },
		search: { draft: true },
	});

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(
			Object.keys(useWorkflowDrafts.getState().drafts["Demo"] ?? {}),
		).toEqual(["other"]),
	);
	expect(router.state.location.pathname).toBe("/projects/Demo/workflows/other");
});

test("stays on the stored workflow the user switched to while a same-named draft's discard waits", async () => {
	// Arrange
	serveStored("sweep");
	await draftWorkflow("Demo", "sweep");
	const { router } = await open("sweep", "?draft=true");
	await screen.findByText("Unsaved");
	const release = holdElsewhere("conductor:workflow-drafts");
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await waitFor(async () =>
		expect((await navigator.locks.query()).pending).toHaveLength(1),
	);
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "sweep" },
	});

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(useWorkflowDrafts.getState().drafts["Demo"] ?? {}).toEqual({}),
	);
	expect(router.state.location.pathname).toBe("/projects/Demo/workflows/sweep");
});

test("opens a stored workflow", async () => {
	// Arrange
	serveStored("raise-gas");

	// Act
	await open("raise-gas");

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Workflow raise-gas, switch network or workflow",
		}),
	).toBeVisible();
	expect(screen.queryByText("Unsaved")).toBeNull();
});

test("opens the stored workflow when no local draft is newer", async () => {
	// Arrange
	await draftWorkflow("Other", "raise-gas");
	serveStored("raise-gas");

	// Act
	await open("raise-gas");

	// Assert
	await screen.findByRole("tab", { name: "Output" });
	expect(workflowReads).toBe(1);
	expect(screen.queryByText("Unsaved")).toBeNull();
});

test("opens a draft from its plain URL when no stored workflow has the name", async () => {
	// Arrange
	await draftWorkflow("Demo", "sweep-carbon-price");

	// Act
	await open("sweep-carbon-price");

	// Assert
	expect(await screen.findByText("Unsaved")).toBeVisible();
	expect(workflowReads).toBe(1);
});

test("opens the stored workflow, not an unsaved draft of its name, from its plain URL", async () => {
	// Arrange
	await draftWorkflow("Demo", "raise-gas");
	serveStored("raise-gas");

	// Act
	await open("raise-gas");

	// Assert
	await screen.findByRole("tab", { name: "Output" });
	expect(workflowReads).toBe(1);
	expect(screen.queryByText("Unsaved")).toBeNull();
});

test("answers not found for a workflow deleted since it was last opened", async () => {
	// Arrange
	serveStored("raise-gas");
	const { router } = await open("raise-gas");
	await screen.findByRole("tab", { name: "Output" });
	await router.navigate({
		to: "/projects/$project",
		params: { project: "Demo" },
	});
	server.use(
		getGetWorkflowMockHandler(() => {
			throw problem(404, "No such workflow.");
		}),
	);

	// Act
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "raise-gas" },
	});

	// Assert
	expect(await screen.findByText("No workflow named raise-gas")).toBeVisible();
});

test("answers not found for a workflow deleted while another was open", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(({ params }) => {
			workflowReads += 1;
			return storedWorkflow(String(params.name));
		}),
	);
	const { router } = await open("raise-gas");
	await screen.findByRole("tab", { name: "Output" });
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "retire-coal" },
	});
	await screen.findByRole("button", {
		name: "Workflow retire-coal, switch network or workflow",
	});
	server.use(
		getGetWorkflowMockHandler(({ params }) => {
			if (params.name === "raise-gas") throw problem(404, "No such workflow.");
			return storedWorkflow(String(params.name));
		}),
	);

	// Act
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "raise-gas" },
	});

	// Assert
	expect(await screen.findByText("No workflow named raise-gas")).toBeVisible();
});

test("answers not found for a workflow deleted while another failed to read", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(({ params }) => {
			if (params.name === "retire-coal")
				throw problem(503, "The store is down.");
			return storedWorkflow(String(params.name));
		}),
	);
	const { router } = await open("raise-gas");
	await screen.findByRole("tab", { name: "Output" });
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "retire-coal" },
	});
	await screen.findByText("Could not load the workflow");
	server.use(
		getGetWorkflowMockHandler(() => {
			throw problem(404, "No such workflow.");
		}),
	);

	// Act
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "raise-gas" },
	});

	// Assert
	expect(await screen.findByText("No workflow named raise-gas")).toBeVisible();
});

test("keeps the draft that opened for a deleted workflow while the dock tab changes", async () => {
	// Arrange
	serveStored("raise-gas");
	const { router } = await open("raise-gas");
	await screen.findByRole("tab", { name: "Output" });
	await router.navigate({
		to: "/projects/$project",
		params: { project: "Demo" },
	});
	server.use(
		getGetWorkflowMockHandler(() => {
			throw problem(404, "No such workflow.");
		}),
	);
	await draftWorkflow("Demo", "raise-gas");
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "raise-gas" },
		search: { tab: "output" },
	});
	expect(await screen.findByText("Unsaved")).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("tab", { name: "Step" }));

	// Assert
	expect(await screen.findByText("Select a step.")).toBeVisible();
	expect(screen.getByText("Unsaved")).toBeVisible();
	expect(router.state.location.search).toEqual({ draft: true, tab: "step" });
});

test("reads the stored workflow again when the URL leaves its draft", async () => {
	// Arrange
	serveStored("raise-gas");
	const { router } = await open("raise-gas");
	await screen.findByRole("tab", { name: "Output" });
	await draftWorkflow("Demo", "raise-gas");
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "raise-gas" },
		search: { draft: true },
	});
	expect(await screen.findByText("Unsaved")).toBeVisible();
	const before = workflowReads;

	// Act
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "raise-gas" },
	});

	// Assert
	await waitFor(() => expect(screen.queryByText("Unsaved")).toBeNull());
	expect(workflowReads).toBe(before + 1);
});

test("reads the stored workflow once while only the dock tab changes", async () => {
	// Arrange
	serveStored("raise-gas");
	await open("raise-gas");
	await screen.findByRole("tab", { name: "Output" });

	// Act
	await userEvent.click(screen.getByRole("tab", { name: "Step" }));

	// Assert
	expect(await screen.findByText("Select a step.")).toBeVisible();
	expect(workflowReads).toBe(1);
});

test.each(["", "?draft=true"])(
	"invents no draft named constructor%s",
	async (search) => {
		// Arrange
		await draftWorkflow("Demo", "raise-gas");

		// Act
		await open("constructor", search);

		// Assert
		expect(
			await screen.findByText("No workflow named constructor"),
		).toBeVisible();
	},
);

test("answers not found for an unknown name with Back to Demo", async () => {
	// Act
	await open("raise-gass");

	// Assert
	expect(await screen.findByText("No workflow named raise-gass")).toBeVisible();
	expect(screen.getByText("It may have been renamed.")).toBeVisible();
	expect(screen.getByRole("link", { name: "Back to Demo" })).toHaveAttribute(
		"href",
		"/projects/Demo",
	);
});

test("answers not found for a name no workflow can have", async () => {
	// Act
	await open("raise%20gas");

	// Assert
	expect(await screen.findByText("No workflow named raise gas")).toBeVisible();
	expect(workflowReads).toBe(0);
});

test("shows the failed read with Try again", async () => {
	// Arrange
	let failing = true;
	server.use(
		getGetWorkflowMockHandler(() => {
			if (failing) throw problem(500, "The store is down.");
			return storedWorkflow("raise-gas");
		}),
	);
	await open("raise-gas");
	const retry = await screen.findByRole("button", { name: "Try again" });
	failing = false;

	// Act
	await userEvent.click(retry);

	// Assert
	expect(await screen.findByRole("tab", { name: "Output" })).toBeVisible();
});

test("reads a workflow afresh on Try again after a failed read on returning to it", async () => {
	// Arrange
	let failing = false;
	let raiseGasReads = 0;
	server.use(
		getGetWorkflowMockHandler(({ params }) => {
			if (params.name !== "raise-gas")
				return storedWorkflow(String(params.name));
			raiseGasReads += 1;
			if (failing) throw problem(503, "The store is down.");
			return storedWorkflow("raise-gas");
		}),
	);
	const { router } = await open("raise-gas");
	await screen.findByRole("tab", { name: "Output" });
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "retire-coal" },
	});
	await screen.findByRole("button", {
		name: "Workflow retire-coal, switch network or workflow",
	});
	failing = true;
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "raise-gas" },
	});
	await screen.findByText("Could not load the workflow");
	const before = raiseGasReads;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() => expect(raiseGasReads).toBe(before + 1));
	await waitFor(() => expect(router.state.status).toBe("idle"));
	expect(screen.getByText("Could not load the workflow")).toBeVisible();
	expect(screen.queryByRole("tab", { name: "Output" })).toBeNull();
	failing = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(await screen.findByRole("tab", { name: "Output" })).toBeVisible();
});

test("reads a workflow afresh on Try again after a failed read on entering it again", async () => {
	// Arrange
	let failing = false;
	server.use(
		getGetWorkflowMockHandler(() => {
			workflowReads += 1;
			if (failing) throw problem(503, "The store is down.");
			return storedWorkflow("raise-gas");
		}),
	);
	const { router } = await open("raise-gas");
	await screen.findByRole("tab", { name: "Output" });
	await router.navigate({
		to: "/projects/$project",
		params: { project: "Demo" },
	});
	failing = true;
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "raise-gas" },
	});
	await screen.findByText("Could not load the workflow");
	const before = workflowReads;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() => expect(workflowReads).toBe(before + 1));
	await waitFor(() => expect(router.state.status).toBe("idle"));
	expect(screen.getByText("Could not load the workflow")).toBeVisible();
});

test("shows the unavailable state", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler({
			...capabilities(),
			workflow_runs: {
				is_available: false,
				reason: "workflow-engine-not-installed",
				detail: "Install the engine.",
			},
		}),
	);

	// Act
	await open("raise-gas");

	// Assert
	expect(
		await screen.findByText("Workflows are not available here"),
	).toBeVisible();
	expect(screen.getByText("Install the engine.")).toBeVisible();
	expect(workflowReads).toBe(0);
});

test("switches dock tabs and keeps the tab in the URL", async () => {
	// Arrange
	await draftWorkflow("Demo", "raise-gas");
	const { router } = await open("raise-gas", "?draft=true");
	expect(
		await screen.findByText("Select a step to see what it gave in the run."),
	).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("tab", { name: "Step" }));

	// Assert
	expect(await screen.findByText("Select a step.")).toBeVisible();
	expect(router.state.location.search).toEqual({ draft: true, tab: "step" });
	await userEvent.click(screen.getByRole("tab", { name: "Runs" }));
	expect(await screen.findByText("No runs yet")).toBeVisible();
	expect(router.state.location.search).toEqual({ draft: true, tab: "runs" });
});

test("keeps the dock width", async () => {
	// Arrange
	useWorkflowDockWidth.setState({ width: 520 });
	await draftWorkflow("Demo", "raise-gas");

	// Act
	await open("raise-gas", "?draft=true");

	// Assert
	await screen.findByRole("tab", { name: "Output" });
	expect(panels.defaultSize).toBe(520);
	act(() =>
		panels.onLayoutChanged?.(
			{ dock: 50, designer: 50 },
			{
				isUserInteraction: true,
			},
		),
	);
	await waitFor(() => expect(useWorkflowDockWidth.getState().width).toBe(400));
});

test("lists a stored workflow and an unsaved draft of its name as two entries in the crumb switcher", async () => {
	// Arrange
	server.use(
		getListWorkflowsMockHandler({
			items: [
				{ name: "raise-gas", version: version("raise-gas"), latest_run: null },
				{
					name: "retire-coal",
					version: version("retire-coal"),
					latest_run: null,
				},
			],
		}),
	);
	await draftWorkflow("Demo", "raise-gas");
	serveStored("raise-gas");
	await open("raise-gas");

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Workflow raise-gas, switch network or workflow",
		}),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "retire-coal" }),
	).toBeVisible();
	expect(screen.getByRole("menuitem", { name: "raise-gas" })).toHaveAttribute(
		"href",
		"/projects/Demo/workflows/raise-gas",
	);
	expect(
		screen.getByRole("menuitem", { name: /^raise-gas\s*Unsaved$/ }),
	).toHaveAttribute("href", "/projects/Demo/workflows/raise-gas?draft=true");
	expect(screen.getByRole("menuitem", { name: "New workflow" })).toBeVisible();
});

test("lists the drafts in the crumb switcher when the workflows cannot be read", async () => {
	// Arrange
	server.use(
		getListWorkflowsMockHandler(() => {
			throw problem(500, "The store is down.");
		}),
	);
	await draftWorkflow("Demo", "raise-gas");
	await open("raise-gas", "?draft=true");

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Workflow raise-gas, switch network or workflow",
		}),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: /^raise-gas\s*Unsaved$/ }),
	).toBeVisible();
	expect(screen.getByText("Could not load the workflows")).toBeVisible();
});

test("says the workflows could not be read beside a search no draft matches", async () => {
	// Arrange
	server.use(
		getListWorkflowsMockHandler(() => {
			throw problem(500, "The store is down.");
		}),
	);
	await draftWorkflow("Demo", "raise-gas");
	await open("raise-gas", "?draft=true");
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Workflow raise-gas, switch network or workflow",
		}),
	);

	// Act
	await userEvent.type(
		await screen.findByRole("searchbox", {
			name: "Search networks and workflows",
		}),
		"sweep",
	);

	// Assert
	expect(
		await screen.findByText("No networks or workflows match “sweep”"),
	).toBeVisible();
	expect(screen.getByText("Could not load the workflows")).toBeVisible();
});

test("the crumb switcher keeps the networks beside a failed workflows read", async () => {
	// Arrange
	server.use(
		getListWorkflowsMockHandler(() => {
			throw problem(500, "The store is down.");
		}),
		getListNetworksMockHandler({
			items: [getGetNetworkResponseMock({ project: "Demo", name: "zonal" })],
		}),
	);
	serveStored("raise-gas");
	await open("raise-gas");

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Workflow raise-gas, switch network or workflow",
		}),
	);

	// Assert
	expect(await screen.findByText("Could not load the workflows")).toBeVisible();
	expect(screen.getByRole("menuitem", { name: "zonal" })).toBeVisible();
	expect(screen.queryByText(/match/)).toBeNull();
});

test("the workflow crumb lists the networks with the workflows", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler({
			items: [getGetNetworkResponseMock({ project: "Demo", name: "zonal" })],
		}),
		getListWorkflowsMockHandler({
			items: [listed("raise-gas"), listed("retire-coal")],
		}),
	);
	serveStored("raise-gas");
	await open("raise-gas");
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Workflow raise-gas, switch network or workflow",
		}),
	);
	const menu = within(await screen.findByRole("menu"));
	await menu.findByRole("menuitem", { name: "retire-coal" });

	// Assert
	expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(
		[
			"zonal",
			"raise-gas",
			"retire-coal",
			"All networks and workflows in this project",
			"New workflow",
		],
	);

	expect(menu.getByRole("menuitem", { name: "zonal" })).toHaveAttribute(
		"href",
		"/projects/Demo/networks/zonal",
	);
});

test("offers no New workflow in the crumb switcher where workflows are unavailable", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler({
			...capabilities(),
			workflow_runs: {
				is_available: false,
				reason: "workflow-engine-not-installed",
				detail: "Install the engine.",
			},
		}),
	);
	await open("raise-gas");

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Workflow raise-gas, switch network or workflow",
		}),
	);

	// Assert
	expect(await screen.findByRole("menu")).toBeVisible();
	expect(screen.queryByRole("menuitem", { name: "New workflow" })).toBeNull();
});
