import type { QueryClient } from "@tanstack/react-query";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import { getListAllNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { useProjectsView } from "@/features/projects/use-projects-view";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { clipEvery } from "@/test/clipping";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import { refuseLocalStorageWrites } from "@/test/local-storage";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { withoutWebLocks } from "@/test/web-locks";

const projects: Project[] = [
	getGetProjectResponseMock({ name: "alpha", network_count: 0 }),
	getGetProjectResponseMock({ name: "beta", network_count: 0 }),
];

test("Space on a name cell ticks the row", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
		getListProjectsMockHandler({
			items: projects,
			total: projects.length,
			limit: projects.length,
			offset: 0,
		}),
		getListAllNetworksMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
	);
	useProjectsView.setState({ view: "table" });
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: "/projects" });
	const name = await screen.findByTestId(gridTestId.cell("alpha", "name"));
	act(() => name.focus());

	// Act
	await user.keyboard(" ");

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.selectionColumnCheckbox("alpha")),
		).toBeChecked(),
	);
	expect(
		within(screen.getByRole("toolbar")).getByText("1 selected"),
	).toBeVisible();
}, 15000);

const LONG_NAME = "northern-europe-decarbonisation-pathway-2050";

function serveTable(project: Partial<Project>) {
	const listed = [getGetProjectResponseMock({ network_count: 0, ...project })];
	server.use(
		getListRunsMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
		getListProjectsMockHandler({
			items: listed,
			total: 1,
			limit: 1,
			offset: 0,
		}),
		getListAllNetworksMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
	);
	useProjectsView.setState({ view: "table" });
}

test("a hover over a name the column clips shows the name in full", async () => {
	// Arrange
	serveTable({ name: LONG_NAME });
	clipEvery(HTMLAnchorElement);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await user.hover(await screen.findByRole("link", { name: LONG_NAME }));

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent(LONG_NAME),
	);
}, 15000);

test("a drag of the Name header's edge makes the column wider", async () => {
	// Arrange
	serveTable({ name: "alpha" });
	await renderWithRouter({ initialLocation: "/projects" });
	const header = await screen.findByTestId(gridTestId.headerCell("name"));
	const edge = screen.getByTestId(gridTestId.headerResizeHandle("name"));
	const before = Number.parseInt(header.style.width, 10);

	// Act
	fireEvent.mouseDown(edge, { clientX: before });
	fireEvent.mouseMove(document, { clientX: before + 50 });
	fireEvent.mouseUp(document, { clientX: before + 50 });

	// Assert
	await waitFor(() =>
		expect(Number.parseInt(header.style.width, 10)).toBe(before + 50),
	);
}, 15000);

test("a drag on the actions column's edge does not widen it", async () => {
	// Arrange
	serveTable({ name: "alpha" });
	await renderWithRouter({ initialLocation: "/projects" });
	const header = await screen.findByTestId(gridTestId.headerCell("actions"));
	const edge = screen.getByTestId(gridTestId.headerResizeHandle("actions"));
	const before = header.style.width;

	// Act
	fireEvent.mouseDown(edge, { clientX: 0 });
	fireEvent.mouseMove(document, { clientX: 60 });
	fireEvent.mouseUp(document, { clientX: 60 });

	// Assert
	expect(header.style.width).toBe(before);
}, 15000);

const LONG_DESCRIPTION =
	"The northern Europe power system, out to 2050, with every interconnector";

test("a hover over a description the column clips shows it in full", async () => {
	// Arrange
	serveTable({ name: "alpha", description: LONG_DESCRIPTION });
	clipEvery(HTMLSpanElement);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await user.hover(await screen.findByText(LONG_DESCRIPTION));

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent(LONG_DESCRIPTION),
	);
}, 15000);

async function deleteBoth(
	refused: string[],
	arrange?: (queryClient: QueryClient) => void,
	missing: string[] = [],
) {
	const track = startUserpilot();
	server.use(
		getListRunsMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
		getListProjectsMockHandler({
			items: projects,
			total: projects.length,
			limit: projects.length,
			offset: 0,
		}),
		getListAllNetworksMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
		http.delete("*/projects/:project", ({ params }) =>
			missing.includes(String(params.project))
				? HttpResponse.json(
						{ status: 404, detail: "No such project." },
						{
							status: 404,
							headers: { "content-type": "application/problem+json" },
						},
					)
				: refused.includes(String(params.project))
					? HttpResponse.json(
							{ status: 500, detail: "No." },
							{
								status: 500,
								headers: { "content-type": "application/problem+json" },
							},
						)
					: new HttpResponse(null, { status: 204 }),
		),
	);
	useProjectsView.setState({ view: "table" });
	const user = userEvent.setup();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects",
	});
	arrange?.(queryClient);
	for (const name of ["alpha", "beta"]) {
		await user.click(
			await screen.findByTestId(gridTestId.selectionColumnCheckbox(name)),
		);
	}
	await user.click(
		within(screen.getByRole("toolbar")).getByRole("button", {
			name: "Delete…",
		}),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete 2 projects" }),
	);
	await user.click(dialog.getByRole("button", { name: "Delete" }));
	return { track, queryClient };
}

test("deleting several projects sends projects_deleted with the number that went", async () => {
	// Arrange
	// Act
	const { track } = await deleteBoth(["beta"]);

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("projects_deleted", { count: 1 }),
	);
	expect(track).toHaveBeenCalledTimes(1);
}, 15000);

test("several projects all refused send no projects_deleted", async () => {
	// Arrange
	// Act
	const { track } = await deleteBoth(["alpha", "beta"]);

	// Assert
	await screen.findByText(/Could not delete beta/);
	expect(track).not.toHaveBeenCalled();
}, 15000);

const anyDraft = { baseVersion: "v1", entries: [], series: {} };

test("deleting several projects forgets the cached reads, drafts of each that went", async () => {
	// Arrange
	const stale = [
		"/projects/alpha/networks/base",
		"/projects/beta/networks/base",
	];
	for (const project of ["alpha", "beta"])
		storeInIndexedDb(
			"conductor",
			DRAFT_STORE,
			draftKey(project, "base"),
			anyDraft,
		);

	// Act
	const { queryClient } = await deleteBoth(["beta"], (queryClient) => {
		for (const key of stale) queryClient.setQueryData([key], "old");
	});

	// Assert
	await screen.findByText(/Could not delete beta/);
	expect(queryClient.getQueryData([stale[0]])).toBeUndefined();
	expect(queryClient.getQueryData([stale[1]])).toBe("old");
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("alpha", "base")),
	).toBeUndefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("beta", "base")),
	).toBeDefined();
}, 15000);

test("a project already gone counts as deleted, with no error, and its drafts go, but only the one the server deleted is sent", async () => {
	// Arrange
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("alpha", "base"),
		anyDraft,
	);

	// Act
	const { track } = await deleteBoth([], undefined, ["alpha"]);

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("projects_deleted", { count: 1 }),
	);
	expect(screen.queryByText(/Could not delete/)).toBeNull();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("alpha", "base")),
	).toBeUndefined();
}, 15000);

test("deleting several projects drops the unsaved workflows of each that went", async () => {
	// Arrange
	const form = { name: "raise-gas", variables: [], steps: [] };
	for (const project of ["alpha", "beta", "gamma"])
		await useWorkflowDrafts.getState().create(project, "raise-gas", form);

	// Act
	await deleteBoth(["beta"]);

	// Assert
	await screen.findByText(/Could not delete beta/);
	await waitFor(() =>
		expect(Object.keys(useWorkflowDrafts.getState().drafts)).toEqual([
			"beta",
			"gamma",
		]),
	);
}, 15000);

test("deleting several projects whose unsaved workflows cannot be dropped says so once, without Web Locks", async () => {
	// Arrange
	withoutWebLocks();
	const form = { name: "raise-gas", variables: [], steps: [] };
	for (const project of ["alpha", "beta"])
		await useWorkflowDrafts.getState().create(project, "raise-gas", form);
	refuseLocalStorageWrites("conductor:workflow-drafts");
	const stale = [
		"/projects/alpha/networks/base",
		"/projects/beta/networks/base",
	];

	// Act
	const { queryClient, track } = await deleteBoth([], (queryClient) => {
		for (const key of stale) queryClient.setQueryData([key], "old");
	});

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("projects_deleted", { count: 2 }),
	);
	await waitFor(() =>
		expect(
			screen.getAllByText(
				"Could not remove these projects' unsaved workflows in this browser.",
			),
		).toHaveLength(1),
	);
	for (const key of stale)
		expect(queryClient.getQueryData([key])).toBeUndefined();
}, 15000);

test("deleting a project whose unsaved workflows cannot be dropped still deletes it", async () => {
	// Arrange
	const dropProject = useWorkflowDrafts.getState().dropProject;
	useWorkflowDrafts.setState({
		dropProject: (project) =>
			project === "alpha"
				? Promise.reject(new Error("The lock was lost."))
				: dropProject(project),
	});

	// Act
	const { track } = await deleteBoth([]);

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("projects_deleted", { count: 2 }),
	);
	expect(
		await screen.findAllByText(
			"Could not remove this project's unsaved workflows in this browser.",
		),
	).toHaveLength(1);
}, 15000);

test("overlapping deletes each report the unsaved workflows they could not drop", async () => {
	// Arrange
	const listed = ["alpha", "beta", "gamma", "delta"].map((name) =>
		getGetProjectResponseMock({ name, network_count: 0 }),
	);
	let answerGamma = () => {};
	const gammaHeld = new Promise<void>((resolve) => {
		answerGamma = resolve;
	});
	server.use(
		getListRunsMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
		getListProjectsMockHandler({
			items: listed,
			total: listed.length,
			limit: listed.length,
			offset: 0,
		}),
		getListAllNetworksMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
		http.delete("*/projects/:project", async ({ params }) => {
			if (params.project === "gamma") await gammaHeld;
			return new HttpResponse(null, { status: 204 });
		}),
	);
	const dropped: string[] = [];
	useWorkflowDrafts.setState({
		dropProject: async (project) => {
			dropped.push(project);
			if (project !== "gamma") throw new Error("The lock was lost.");
		},
	});
	const track = startUserpilot();
	useProjectsView.setState({ view: "table" });
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: "/projects" });
	const deleteTicked = async (names: string[], title: string) => {
		for (const name of names)
			await user.click(
				await screen.findByTestId(gridTestId.selectionColumnCheckbox(name)),
			);
		await user.click(
			within(screen.getByRole("toolbar")).getByRole("button", {
				name: "Delete…",
			}),
		);
		const dialog = within(await screen.findByRole("dialog", { name: title }));
		await user.click(dialog.getByRole("button", { name: "Delete" }));
	};
	await deleteTicked(["alpha", "gamma"], "Delete 2 projects");
	await waitFor(() => expect(dropped).toEqual(["alpha"]));

	// Act
	await deleteTicked(["beta", "delta"], "Delete 2 projects");
	await waitFor(() => expect(dropped).toEqual(["alpha", "beta", "delta"]));
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("projects_deleted", { count: 2 }),
	);
	answerGamma();

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(2));
	expect(
		screen.getAllByText(
			"Could not remove this project's unsaved workflows in this browser.",
		),
	).toHaveLength(1);
	expect(
		screen.getAllByText(
			"Could not remove these projects' unsaved workflows in this browser.",
		),
	).toHaveLength(1);
}, 15000);
