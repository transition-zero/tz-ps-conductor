import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getGetImportMockHandler,
	getGetImportResponseMock,
	getImportNetworkMockHandler,
} from "@tz-ps-conductor/sdk/generated/imports/imports.msw";
import type { ComponentTypeSummary } from "@tz-ps-conductor/sdk/generated/model";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import type { Workflow } from "@tz-ps-conductor/sdk/generated/model/workflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import {
	getGetNetworkQueryKey,
	getListAllNetworksQueryOptions,
	getListNetworksQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getDeleteNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
	getUpdateNetworkMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetProjectQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import {
	getDeleteProjectMockHandler,
	getGetProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
	getUpdateProjectMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworkComponentTypesMockHandler,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { getListWorkflowsMockHandler } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowQueryKey } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import {
	getCopyWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { NETWORKS_SORTS } from "@/features/networks/constants";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { WORKFLOW_RENAMES_CHANNEL } from "@/features/workflows/constants";
import { saveMutationKey } from "@/features/workflows/use-save-workflow";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { isActivityRead } from "@/test/activity";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import { refuseLocalStorageWrites } from "@/test/local-storage";
import { overviewReads } from "@/test/overview-reads";
import { queryObserversNotified } from "@/test/query";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { capabilities, server } from "@/test/server";
import { withoutWebLocks } from "@/test/web-locks";

const DAY = 86_400_000;
const empty = { items: [], total: 0, limit: 0, offset: 0 };

const problem = (status: number, detail: string) =>
	HttpResponse.json(
		{ status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

function network(
	name: string,
	daysAgo: number,
	overrides: Partial<Network> = {},
): Network {
	return getGetNetworkResponseMock({
		project: "Aurelia",
		name,
		updated_at: new Date(Date.now() - daysAgo * DAY).toISOString(),
		status: "not_run",
		component_counts: { buses: 5, lines: 6, generators: 6 },
		timesteps: ["t1", "t2"],
		...overrides,
	});
}

let projects: Project[];
let networks: Network[];
let runRequests: number;
let projectReads: number;

beforeEach(() => {
	overviewReads();
	projects = [
		getGetProjectResponseMock({ name: "Taken", network_count: 0 }),
		getGetProjectResponseMock({ name: "Aurelia", network_count: 3 }),
	];
	networks = [
		network("A", 1),
		network("B", 0),
		network("C", 2, { status: "infeasible" }),
	];
	runRequests = 0;
	projectReads = 0;
	server.use(
		getGetProjectMockHandler(({ params }) => {
			projectReads += 1;
			const found = projects.find((p) => p.name === params.project);
			if (!found) throw problem(404, "No such project.");
			return {
				...found,
				network_count: networks.filter((n) => n.project === found.name).length,
			};
		}),
		getListNetworksMockHandler(({ params }) => {
			if (!projects.some((p) => p.name === params.project))
				throw problem(404, "No such project.");
			const items = networks.filter((n) => n.project === params.project);
			return { ...empty, items, total: items.length };
		}),
		getListProjectsMockHandler(() => ({
			...empty,
			items: projects,
			total: projects.length,
		})),
		getListAllNetworksMockHandler(empty),
		getListRunsMockHandler(({ request }) => {
			if (!isActivityRead(request)) runRequests += 1;
			return { ...empty, limit: 1 };
		}),
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
		getListFrameworkComponentTypesMockHandler({ items: [] }),
		getGetCapabilitiesMockHandler(),
	);
});

const rowNames = () =>
	screen
		.getAllByRole("row")
		.slice(1)
		.sort(
			(a, b) =>
				Number(a.getAttribute("aria-rowindex")) -
				Number(b.getAttribute("aria-rowindex")),
		)
		.map((row) => row.getAttribute("row-id")?.replace("Aurelia/", ""));

// AG Grid builds its header cells after the grid's own element, so a query for one
// waits.
const clickHeader = async (name: string) =>
	userEvent.click(
		await within(
			await screen.findByRole("columnheader", { name: new RegExp(`^${name}`) }),
		).findByText(name),
	);

async function openPage(location = "/projects/Aurelia") {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("grid", { name: "Networks" });
	return rendered;
}

test("the project's networks list newest updated first, and Name sorts A to Z, Z to A, then back", async () => {
	// Arrange
	const { router } = await openPage();
	expect(
		screen.getByRole("heading", { level: 1, name: "Aurelia" }),
	).toBeVisible();
	await waitFor(() => expect(rowNames()).toEqual(["B", "A", "C"]));

	// Act
	await clickHeader("Name");

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["A", "B", "C"]));
	expect(router.state.location.search).toEqual({ sort: "name" });

	await clickHeader("Name");
	await waitFor(() => expect(rowNames()).toEqual(["C", "B", "A"]));
	expect(router.state.location.search).toEqual({ sort: "-name" });

	await clickHeader("Name");
	await waitFor(() => expect(rowNames()).toEqual(["B", "A", "C"]));
	expect(router.state.location.search).toEqual({});
});

test("Last solve sorts by its word, A to Z first", async () => {
	// Arrange
	networks = [
		network("never", 0),
		network("bad", 1, { status: "infeasible" }),
		network("good", 2, { status: "succeeded" }),
		network("broke", 3, { status: "failed" }),
	];
	const { router } = await openPage();

	// Act
	await clickHeader("Last solve");

	// Assert
	await waitFor(() =>
		expect(rowNames()).toEqual(["broke", "bad", "never", "good"]),
	);
	expect(router.state.location.search).toEqual({ sort: "last_solve" });
	await clickHeader("Last solve");
	await waitFor(() =>
		expect(rowNames()).toEqual(["good", "never", "bad", "broke"]),
	);
});

test("rows and Updated order by time, whether or not a second has a fraction", async () => {
	// Arrange
	networks = [
		network("whole", 0, { updated_at: "2026-11-18T13:10:00Z" }),
		network("half", 0, { updated_at: "2026-11-18T13:10:00.500000Z" }),
	];
	const { router } = await openPage();
	await waitFor(() => expect(rowNames()).toEqual(["half", "whole"]));

	// Act
	await clickHeader("Updated");

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ sort: "updated_at" }),
	);
	await waitFor(() =>
		expect(
			screen.getByRole("columnheader", { name: /^Updated/ }),
		).toHaveAttribute("aria-sort", "ascending"),
	);
	await waitFor(() => expect(rowNames()).toEqual(["whole", "half"]));
	await clickHeader("Updated");
	await waitFor(() => expect(rowNames()).toEqual(["half", "whole"]));
	expect(router.state.location.search).toEqual({ sort: "-updated_at" });
});

test("a count's first click sorts fewest first", async () => {
	// Arrange
	networks = [
		network("many", 0, { component_counts: { buses: 9 } }),
		network("few", 1, { component_counts: { buses: 2 } }),
	];
	const { router } = await openPage();

	// Act
	await clickHeader("Buses");

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["few", "many"]));
	expect(router.state.location.search).toEqual({ sort: "buses" });
});

test("a sort in the address orders the rows when the page opens", async () => {
	// Act
	await openPage("/projects/Aurelia?sort=-name");

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["C", "B", "A"]));
	await waitFor(() =>
		expect(screen.getByRole("columnheader", { name: /^Name/ })).toHaveAttribute(
			"aria-sort",
			"descending",
		),
	);
});

test("Project is not a column, and every column sorts but the tick's and the menu's", async () => {
	// Act
	await openPage();

	// Assert
	const headers = (await screen.findAllByRole("columnheader")).map((header) =>
		header.textContent?.trim(),
	);
	expect(headers).toEqual([
		"",
		"Name",
		"Buses",
		"Lines",
		"Generators",
		"Snapshots",
		"Last solve",
		"Updated",
		"",
	]);
	expect(
		screen
			.getAllByRole("columnheader")
			.map((header) => header.getAttribute("aria-sort")),
	).toEqual([
		null,
		"none",
		"none",
		"none",
		"none",
		"none",
		"none",
		"none",
		null,
	]);
	for (const header of screen.getAllByRole("columnheader").slice(1, -1))
		expect(NETWORKS_SORTS).toContain(header.getAttribute("col-id"));
});

test("a search matches a name in any case, and the address keeps it for a reload", async () => {
	// Arrange
	networks = [network("High wind 2030", 1), network("Cheap solar", 0)];
	const { router } = await openPage();

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search networks" }),
		"WIND",
	);

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["High wind 2030"]));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ search: "WIND" }),
	);
});

test("a page opened with a search shows only its matches, with the search in the box", async () => {
	// Act
	networks = [network("High wind 2030", 1), network("Cheap solar", 0)];
	await openPage("/projects/Aurelia?search=WIND");

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["High wind 2030"]));
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toHaveValue("WIND");
});

test("a link whose search reads as a number searches for it as written", async () => {
	// Act
	networks = [network("Part 1e2", 1), network("Part 100", 0)];
	await openPage("/projects/Aurelia?search=1e2");

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["Part 1e2"]));
});

test("a search that matches nothing says so under the table's header", async () => {
	// Act
	await openPage("/projects/Aurelia?search=offshore");

	// Assert
	expect(await screen.findByText("No networks found")).toBeVisible();
	expect(screen.getByText("Try a different name.")).toBeVisible();
	expect(
		await screen.findByRole("columnheader", { name: /^Name/ }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toBeVisible();
});

test("Last solve reads the current version's outcome without asking for runs", async () => {
	// Act
	await openPage();

	// Assert
	expect(await screen.findByText("Infeasible")).toBeVisible();
	expect(screen.getAllByText("Not run")).toHaveLength(2);
	expect(runRequests).toBe(0);
});

test("a count reads the network's time axis as its snapshots", async () => {
	// Act
	networks = [
		network("A", 0, { timesteps: ["a", "b", "c", "d", "e", "f", "g"] }),
	];
	await openPage();

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("Aurelia/A", "snapshot_count")),
	).toHaveTextContent(/^7$/);
});

test("a count opens its type whenever the network's framework declares it, and is a plain number where it does not", async () => {
	// Arrange
	const declared = (tokens: string[]) =>
		tokens.map(
			(url_token): ComponentTypeSummary => ({
				url_token,
				component_type: url_token,
				description: "",
				field_count: 1,
				display: {
					glyph: "generic",
					rank: 1,
					visibility: "always",
					section: { slug: "other", rank: 1 },
					parent: null,
				},
			}),
		);
	server.use(
		getListFrameworkComponentTypesMockHandler(({ params }) => ({
			items: declared(
				params.framework === "pypsa"
					? ["buses", "lines", "generators"]
					: ["nodes", "techs"],
			),
		})),
	);
	networks = [
		network("pypsa", 0, {
			framework: "pypsa",
			component_counts: { buses: 5 },
		}),
		network("calliope", 1, {
			framework: "calliope",
			component_counts: { nodes: 3, techs: 4 },
		}),
	];

	// Act
	await openPage();

	// Assert
	const buses = await screen.findByTestId(
		gridTestId.cell("Aurelia/pypsa", "buses"),
	);
	expect(within(buses).getByRole("link", { name: "5" })).toHaveAttribute(
		"href",
		"/projects/Aurelia/networks/pypsa/components/buses",
	);
	const lines = screen.getByTestId(gridTestId.cell("Aurelia/pypsa", "lines"));
	expect(await within(lines).findByRole("link", { name: "0" })).toHaveAttribute(
		"href",
		"/projects/Aurelia/networks/pypsa/components/lines",
	);
	for (const type of ["buses", "lines", "generators"]) {
		const cell = screen.getByTestId(gridTestId.cell("Aurelia/calliope", type));
		expect(cell).toHaveTextContent(/^0$/);
		expect(within(cell).queryByRole("link")).toBeNull();
	}
});

test("the ⓘ on a row opens Quick look over the project's page, and its Project link closes it", async () => {
	// Arrange
	networks = [
		network("A", 0, { framework: "pypsa", description: "Five buses." }),
	];
	server.use(
		getGetNetworkMockHandler(networks[0]),
		getListNetworkVersionsMockHandler({ items: [] }),
		getListFrameworkComponentTypesMockHandler({ items: [] }),
		getGetNetworkSnapshotWeightingsMockHandler({
			version_id: "v1",
			weightings: { objective: [1, 1] },
		}),
	);
	const { router } = await openPage();
	await userEvent.click(
		await screen.findByRole("button", { name: "Quick look at A" }),
	);
	const drawer = within(
		await screen.findByRole("dialog", { name: "Quick look" }),
	);
	expect(await drawer.findByText("Five buses.")).toBeVisible();

	// Act
	await userEvent.click(await drawer.findByRole("link", { name: /^Project/ }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Quick look" }),
		).not.toBeInTheDocument(),
	);
	expect(router.history.location.pathname).toBe("/projects/Aurelia");
});

test("Quick look over a row whose network is solving reads its newest run as the row does, so the two share one read", async () => {
	// Arrange
	networks = [
		{
			...network("A", 0, { framework: "pypsa" }),
			unfinished_run_status: "running",
		} as Network,
	];
	const limits: (string | null)[] = [];
	server.use(
		getGetNetworkMockHandler(networks[0]),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetNetworkSnapshotWeightingsMockHandler({
			version_id: "v1",
			weightings: { objective: [1, 1] },
		}),
		getListRunsMockHandler(({ request }) => {
			if (!isActivityRead(request))
				limits.push(new URL(request.url).searchParams.get("limit"));
			return { ...empty, limit: 1 };
		}),
	);
	await openPage();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Quick look at A" }),
	);
	const drawer = within(
		await screen.findByRole("dialog", { name: "Quick look" }),
	);
	await drawer.findByText("Last solve");

	// Assert
	await waitFor(() => expect(limits).not.toEqual([]));
	expect(new Set(limits)).toEqual(new Set(["1"]));
});

async function openRenameFromMenu() {
	await userEvent.click(
		screen.getByRole("button", { name: "Actions for Aurelia" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Rename project" });
	return within(dialog).getByRole("textbox", { name: "Name" });
}

async function renameTo(name: string) {
	const input = await openRenameFromMenu();
	await userEvent.clear(input);
	await userEvent.type(input, `${name}{Enter}`);
	return input;
}

test("Rename… in the ⋯ opens Rename project with the name selected, offers Rename only for a new name, and Cancel sends nothing", async () => {
	// Arrange
	let saves = 0;
	server.use(
		getUpdateProjectMockHandler(() => {
			saves += 1;
			return getGetProjectResponseMock();
		}),
	);
	await openPage();

	// Act
	const input = (await openRenameFromMenu()) as HTMLInputElement;

	// Assert
	const dialog = within(screen.getByRole("dialog", { name: "Rename project" }));
	const submit = dialog.getByRole("button", { name: "Rename" });
	await waitFor(() => expect(input).toHaveFocus());
	expect(input).toHaveValue("Aurelia");
	expect([input.selectionStart, input.selectionEnd]).toEqual([0, 7]);
	expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull();
	expect(submit).toBeDisabled();
	await userEvent.clear(input);
	await userEvent.type(input, "   ");
	expect(submit).toBeDisabled();
	await userEvent.type(input, "Aurelia v2");
	expect(submit).toBeEnabled();
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Rename project" })).toBeNull(),
	);
	expect(
		screen.getByRole("button", { name: "Actions for Aurelia" }),
	).toHaveFocus();
	expect(saves).toBe(0);
});

const acceptRenames = (answer?: Promise<unknown>) =>
	server.use(
		getUpdateProjectMockHandler(async ({ request, params }) => {
			await answer;
			const { name } = (await request.json()) as { name: string };
			const renamed = {
				...projects.find((p) => p.name === params.project),
				name,
			} as Project;
			projects = projects.map((p) => (p.name === params.project ? renamed : p));
			networks = networks.map((n) => ({ ...n, project: name }));
			return renamed;
		}),
	);

test("renaming from the ⋯ moves the page to the new name, keeping its search and sort, and asks nothing more of the old", async () => {
	// Arrange
	acceptRenames();
	const { router } = await openPage("/projects/Aurelia?search=a&sort=name");
	const afterRename: string[] = [];
	let answered = false;
	const onEnd = ({ request }: { request: Request }) => {
		if (request.method === "PATCH") answered = true;
	};
	const onStart = ({ request }: { request: Request }) => {
		if (answered) afterRename.push(new URL(request.url).pathname);
	};
	server.events.on("response:mocked", onEnd);
	server.events.on("request:start", onStart);
	onTestFinished(() => server.events.removeAllListeners());

	// Act
	await renameTo("Aurelia v2");

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Aurelia%20v2"),
	);
	expect(router.state.location.search).toEqual({ search: "a", sort: "name" });
	expect(
		await screen.findByRole("heading", { level: 1, name: "Aurelia v2" }),
	).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Rename project" })).toBeNull();
	expect(await screen.findByText("Renamed to Aurelia v2")).toBeVisible();
	await screen.findByRole("grid", { name: "Networks" });
	expect(
		afterRename.filter((path) => /\/projects\/Aurelia(\/|$)/.test(path)),
	).toEqual([]);
});

test("renaming a project takes the drafts of its networks to the new name", async () => {
	// Arrange
	const drafted = (name: string) => ({
		baseVersion: "v1",
		entries: [
			{
				op: "update",
				type: "buses",
				name,
				patch: { v_nom: 400 },
				before: { v_nom: 220 },
			},
		],
		series: {},
	});
	const stored = (project: string, name: string) =>
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey(project, name));
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("Aurelia", "A"),
		drafted("a1"),
	);
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("Aurelia", "B"),
		drafted("b1"),
	);
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("Taken", "C"),
		drafted("t1"),
	);
	acceptRenames();
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			network(String(params.name), 1, {
				project: String(params.project),
				version_id: "v1",
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) => ({
			version_id: String(params.versionId),
			version_number: 1,
			title: "Edit 1",
			created_at: "2026-11-01T09:30:00Z",
			copied_from: null,
			parent_version_id: null,
			status: "not_run",
		})),
	);
	const { router } = await openPage();

	// Act
	await renameTo("Aurelia v2");

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Aurelia%20v2"),
	);
	await act(async () => draftsSettled());
	expect(stored("Aurelia v2", "A")).toMatchObject(drafted("a1"));
	expect(stored("Aurelia v2", "B")).toMatchObject(drafted("b1"));
	expect(stored("Aurelia", "A")).toBeUndefined();
	expect(stored("Aurelia", "B")).toBeUndefined();
	expect(stored("Taken", "C")).toEqual(drafted("t1"));
	expect(stored("Aurelia v2", "C")).toBeUndefined();
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "Aurelia v2", name: "A" },
		}),
	);
	expect(
		await screen.findByRole("button", {
			name: "V1 · Draft · 1 change, open versions",
		}),
	).toBeVisible();
});

test("a project rename tells the person of each network's draft that stayed under the old name", async () => {
	// Arrange
	const drafted = (name: string) => ({
		baseVersion: "v1",
		entries: [
			{
				op: "update",
				type: "buses",
				name,
				patch: { v_nom: 400 },
				before: { v_nom: 220 },
			},
		],
		series: {},
	});
	const unreadable = { baseVersion: "v1", entries: "from a later build" };
	const stored = (project: string, name: string) =>
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey(project, name));
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("Aurelia", "A"),
		drafted("a1"),
	);
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("Aurelia v2", "A"),
		drafted("theirs"),
	);
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("Aurelia", "B"),
		unreadable,
	);
	acceptRenames();
	const { router } = await openPage();

	// Act
	await renameTo("Aurelia v2");

	// Assert
	expect(
		await screen.findByText(
			"A in Aurelia v2 already had a draft in this browser, so the draft made in Aurelia was not moved.",
		),
	).toBeVisible();
	expect(
		await screen.findByText(
			"This browser would not move your draft of B to Aurelia v2.",
		),
	).toBeVisible();
	expect(
		screen.getByText("It stays in this browser under the old name, Aurelia."),
	).toBeVisible();
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Aurelia%20v2"),
	);
	await act(async () => draftsSettled());
	expect(stored("Aurelia", "A")).toEqual(drafted("a1"));
	expect(stored("Aurelia v2", "A")).toEqual(drafted("theirs"));
	expect(stored("Aurelia", "B")).toEqual(unreadable);
	expect(stored("Aurelia v2", "B")).toBeUndefined();
});

test("a name already taken from the ⋯ keeps Rename project open with the server's word", async () => {
	// Arrange
	server.use(
		getUpdateProjectMockHandler(() => {
			throw problem(409, "A project of that name already exists.");
		}),
	);
	const { router } = await openPage();

	// Act
	const input = await renameTo("Taken");

	// Assert
	expect(
		screen.getByRole("dialog", { name: "Rename project" }),
	).toBeInTheDocument();
	await waitFor(() =>
		expect(input).toHaveAccessibleDescription(
			"A project of that name already exists.",
		),
	);
	expect(input).toHaveValue("Taken");
	expect(router.state.location.pathname).toBe("/projects/Aurelia");
});

const title = () =>
	within(screen.getByRole("heading", { level: 1 })).getByRole("button", {
		name: "Aurelia",
	});

async function retitle(name: string) {
	await userEvent.click(title());
	const input = screen.getByRole("textbox", { name: "Project name" });
	await userEvent.clear(input);
	await userEvent.type(input, `${name}{Enter}`);
	return input;
}

test("clicking the title, typing a new name and pressing Enter moves the page to it", async () => {
	// Arrange
	acceptRenames();
	const { router } = await openPage();

	// Act
	await retitle("Aurelia v2");

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Aurelia%20v2"),
	);
	expect(
		await screen.findByRole("heading", { level: 1, name: "Aurelia v2" }),
	).toBeVisible();
	expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull();
	expect(screen.getByRole("button", { name: "Aurelia v2" })).toHaveFocus();
});

test("a rename follows from an address that leaves a + unescaped", async () => {
	// Arrange
	projects = [getGetProjectResponseMock({ name: "A+B", network_count: 3 })];
	networks = networks.map((n) => ({ ...n, project: "A+B" }));
	acceptRenames();
	const { router } = await openPage("/projects/A+B");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "A+B" }));
	const input = screen.getByRole("textbox", { name: "Project name" });
	await userEvent.clear(input);
	await userEvent.type(input, "C{Enter}");

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/C"),
	);
});

test("a rename refused after leaving and coming back leaves the new edit's editor without its word", async () => {
	// Arrange
	let refuse = () => {};
	const held = new Promise<void>((resolve) => {
		refuse = resolve;
	});
	let started = false;
	server.use(
		getUpdateProjectMockHandler(async () => {
			started = true;
			await held;
			throw problem(409, "A project of that name already exists.");
		}),
	);
	onTestFinished(refuse);
	const { router, queryClient } = await openPage();
	await retitle("Aurelia v2");
	await waitFor(() => expect(started).toBe(true));
	await act(async () =>
		router.navigate({ to: "/projects/$project", params: { project: "Taken" } }),
	);
	await act(async () =>
		router.navigate({
			to: "/projects/$project",
			params: { project: "Aurelia" },
		}),
	);
	await screen.findByRole("grid", { name: "Networks" });
	await userEvent.click(
		within(screen.getByRole("heading", { level: 1 })).getByRole("button"),
	);
	await screen.findByRole("textbox", { name: "Project name" });

	// Act
	refuse();
	await waitFor(() => expect(queryClient.isMutating()).toBe(0));

	// Assert
	const input = screen.getByRole("textbox", { name: "Project name" });
	expect(input).not.toHaveAccessibleDescription(
		"A project of that name already exists.",
	);
	expect(input).toHaveValue("Aurelia");
});

test("a refusal on a renamed project is gone from a newer project that took the freed name", async () => {
	// Arrange
	acceptRenames();
	const { router } = await openPage();
	await retitle("Aurelia v2");
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/Aurelia v2"),
	);
	server.use(
		getUpdateProjectMockHandler(() => {
			throw problem(409, "A project of that name already exists.");
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Aurelia v2" }),
	);
	const input = screen.getByRole("textbox", { name: "Project name" });
	await userEvent.clear(input);
	await userEvent.type(input, "Taken{Enter}");
	expect(
		await screen.findByText("A project of that name already exists."),
	).toBeVisible();
	projects = [
		...projects,
		getGetProjectResponseMock({ name: "Aurelia", network_count: 0 }),
	];

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project",
			params: { project: "Aurelia" },
		}),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "Aurelia" }),
	).toBeVisible();
	expect(
		screen.queryByText("A project of that name already exists."),
	).toBeNull();
});

test("a name already taken leaves the title's editor open with the typed name and the server's word, until a retry saves", async () => {
	// Arrange
	server.use(
		getUpdateProjectMockHandler(() => {
			throw problem(409, "A project of that name already exists.");
		}),
	);
	const { router } = await openPage();

	// Act
	await retitle("Aurelia v2");

	// Assert
	const input = await screen.findByRole("textbox", { name: "Project name" });
	await waitFor(() =>
		expect(input).toHaveAccessibleDescription(
			"A project of that name already exists.",
		),
	);
	expect(input).toHaveValue("Aurelia v2");
	expect(router.state.location.pathname).toBe("/projects/Aurelia");

	// Arrange
	let answer = () => {};
	acceptRenames(
		new Promise<void>((resolve) => {
			answer = resolve;
		}),
	);

	// Act
	await userEvent.type(input, "{Enter}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
	answer();
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Aurelia%20v2"),
	);
	expect(
		await screen.findByRole("heading", { level: 1, name: "Aurelia v2" }),
	).toBeVisible();
	expect(screen.queryByRole("alert")).toBeNull();
});

test("an edit left open on one project's title, refused or not, goes no further when another project opens", async () => {
	// Arrange
	let saves = 0;
	server.use(
		getUpdateProjectMockHandler(() => {
			saves += 1;
			throw problem(409, "A project of that name already exists.");
		}),
	);
	const { router } = await openPage();
	await retitle("Aurelia v2");
	await screen.findByRole("alert");

	// Act
	await act(async () =>
		router.navigate({ to: "/projects/$project", params: { project: "Taken" } }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "Taken" }),
	).toBeVisible();
	expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull();
	expect(screen.queryByRole("alert")).toBeNull();
	await userEvent.keyboard("{Enter}");
	expect(saves).toBe(1);
});

test("a refusal that answers after another project opened leaves that project's title alone", async () => {
	// Arrange
	let saves = 0;
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getUpdateProjectMockHandler(async () => {
			saves += 1;
			await answered;
			throw problem(409, "A project of that name already exists.");
		}),
	);
	const { router, queryClient } = await openPage();
	await retitle("Aurelia v2");
	await act(async () =>
		router.navigate({ to: "/projects/$project", params: { project: "Taken" } }),
	);
	await screen.findByRole("button", { name: "Import a network" });

	// Act
	answer();
	await waitFor(() => expect(queryClient.isMutating()).toBe(0));

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "Taken" }),
	).toBeVisible();
	expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull();
	expect(screen.queryByRole("alert")).toBeNull();
	await userEvent.keyboard("{Enter}");
	expect(saves).toBe(1);
});

test("a rename still saving when another project opens leaves that project's title its own", async () => {
	// Arrange
	server.use(getUpdateProjectMockHandler(() => new Promise(() => {})));
	const { router } = await openPage();
	await retitle("Aurelia v2");

	// Act
	await act(async () =>
		router.navigate({ to: "/projects/$project", params: { project: "Taken" } }),
	);
	await screen.findByRole("button", { name: "Import a network" });

	// Assert
	expect(
		screen.getByRole("heading", { level: 1, name: "Taken" }),
	).toBeVisible();
	await userEvent.click(screen.getByRole("button", { name: "Taken" }));
	expect(
		await screen.findByRole("textbox", { name: "Project name" }),
	).toHaveValue("Taken");
});

test("Escape restores the title and sends nothing, and the title opens from the keyboard", async () => {
	// Arrange
	let saves = 0;
	server.use(
		getUpdateProjectMockHandler(() => {
			saves += 1;
			return getGetProjectResponseMock();
		}),
	);
	await openPage();
	for (let i = 0; i < 20 && document.activeElement !== title(); i++)
		await userEvent.tab();
	expect(title()).toHaveFocus();

	// Act
	await userEvent.keyboard("{Enter}");
	const input = screen.getByRole("textbox", { name: "Project name" });
	await userEvent.clear(input);
	await userEvent.type(input, "Aurelia v2{Escape}");

	// Assert
	expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull();
	expect(title()).toHaveFocus();
	expect(
		screen.getByRole("heading", { level: 1, name: "Aurelia" }),
	).toBeVisible();
	expect(saves).toBe(0);
});

async function confirmDelete() {
	await userEvent.click(
		screen.getByRole("button", { name: "Actions for Aurelia" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete project…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete Aurelia?" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Type Aurelia to confirm" }),
		"Aurelia",
	);
	return dialog.getByRole("button", { name: "Delete" });
}

test("Delete project… goes to the Projects overview and says so", async () => {
	// Arrange
	server.use(
		getDeleteProjectMockHandler(({ params }) => {
			projects = projects.filter((p) => p.name !== params.project);
		}),
	);
	const { router } = await openPage();
	const remove = await confirmDelete();

	// Act
	await userEvent.click(remove);

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
	expect(await screen.findByText("Deleted Aurelia")).toBeVisible();
	expect(screen.queryByText("Page not found")).toBeNull();
});

test("a delete that lands after the person has left leaves them where they went", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(getDeleteProjectMockHandler(() => held));
	const { router } = await openPage();
	await userEvent.click(await confirmDelete());
	await act(async () => router.navigate({ to: "/" }));

	// Act
	release();

	// Assert
	expect(await screen.findByText("Deleted Aurelia")).toBeVisible();
	expect(router.state.location.pathname).toBe("/");
});

test("a delete that lands while another project opens leaves the person going there", async () => {
	// Arrange
	let releaseDelete = () => {};
	const deleteHeld = new Promise<void>((resolve) => {
		releaseDelete = resolve;
	});
	let releaseTaken = () => {};
	const takenHeld = new Promise<void>((resolve) => {
		releaseTaken = resolve;
	});
	server.use(
		getDeleteProjectMockHandler(() => deleteHeld),
		getGetProjectMockHandler(async ({ params }) => {
			if (params.project === "Taken") await takenHeld;
			const found = projects.find((p) => p.name === params.project);
			if (!found) throw problem(404, "No such project.");
			return found;
		}),
	);
	const { router } = await openPage();
	await userEvent.click(await confirmDelete());
	const going = router.navigate({
		to: "/projects/$project",
		params: { project: "Taken" },
	});
	await waitFor(() => expect(router.state.status).toBe("pending"));

	// Act
	releaseDelete();
	await screen.findByText("Deleted Aurelia");
	releaseTaken();
	await act(async () => going);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/Taken"),
	);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(router.state.location.pathname).toBe("/projects/Taken");
});

test("a project whose own read answers 404 shows Not found", async () => {
	// Arrange
	const { queryClient } = await openPage();
	server.use(
		getGetProjectMockHandler(() => {
			throw problem(404, "No such project.");
		}),
	);

	// Act
	await act(async () =>
		queryClient.refetchQueries({ queryKey: getGetProjectQueryKey("Aurelia") }),
	);

	// Assert
	expect(await screen.findByText("Page not found")).toBeVisible();
});

test("a project read that fails shows the page's error inside the shell, and Try again reads it again", async () => {
	// Arrange
	let failing = true;
	server.use(
		getGetProjectMockHandler(() => {
			if (failing) throw problem(500, "The warehouse is down.");
			return getGetProjectResponseMock({ name: "Aurelia" });
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Aurelia" });
	const alert = await screen.findByRole("alert");

	// Assert
	expect(
		within(alert).getByRole("heading", {
			name: "This page could not be loaded",
		}),
	).toBeVisible();
	expect(alert).toHaveTextContent("The warehouse is down.");
	expect(within(alert).getByRole("link", { name: "Go to Home" })).toBeVisible();
	expect(screen.getByRole("banner")).toBeVisible();

	// Act
	failing = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Aurelia", level: 1 }),
	).toBeVisible();
	expect(screen.queryByRole("alert")).toBeNull();
});

test("while the project is read, nothing offers to make a network in it", async () => {
	// Arrange
	const { router, queryClient } = await renderWithRouter({
		initialLocation: "/projects/Taken",
	});
	await screen.findByRole("button", { name: "New network" });
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	networks = [];
	server.use(
		getGetProjectMockHandler(async () => {
			await held;
			return getGetProjectResponseMock({ name: "Aurelia", network_count: 0 });
		}),
	);

	// Act
	const navigated = router.navigate({
		to: "/projects/$project",
		params: { project: "Aurelia" },
	});

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "Aurelia" }),
	).toBeVisible();
	await waitFor(() =>
		expect(
			queryClient.getQueryState(getListNetworksQueryOptions("Aurelia").queryKey)
				?.status,
		).toBe("success"),
	);
	expect(screen.queryByRole("button", { name: "New network" })).toBeNull();
	expect(screen.queryByRole("button", { name: /Import a network/ })).toBeNull();
	expect(screen.queryByRole("button", { name: /Blank network/ })).toBeNull();
	release();
	await act(async () => navigated);
	expect(
		await screen.findByRole("button", { name: "New network" }),
	).toBeVisible();
	expect(
		screen.getByRole("button", { name: /Import a network/ }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: /Blank network/ })).toBeVisible();
});

test("under a base path, renaming moves the page to the new name under it", async () => {
	// Arrange
	vi.stubEnv("BASE_URL", "/projects/");
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	server.use(
		getUpdateProjectMockHandler(async ({ request, params }) => {
			const { name } = (await request.json()) as { name: string };
			const renamed = getGetProjectResponseMock({ name, network_count: 3 });
			projects = projects.map((p) => (p.name === params.project ? renamed : p));
			networks = networks.map((n) => ({ ...n, project: name }));
			return renamed;
		}),
	);
	const { router } = await openPage("/projects/projects/Aurelia");

	// Act
	await renameTo("Aurelia v2");

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe(
			"/projects/projects/Aurelia%20v2",
		),
	);
	expect(
		await screen.findByRole("heading", { level: 1, name: "Aurelia v2" }),
	).toBeVisible();
});

test("a search that matches nothing is announced without leaving the box", async () => {
	// Arrange
	await openPage();

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search networks" }),
		"offshore",
	);

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("status")).toHaveTextContent("No networks found"),
	);
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toHaveFocus();
});

test("an unknown project shows Not found", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/projects/nope" });

	// Assert
	expect(await screen.findByText("Page not found")).toBeVisible();
});

test("a failed read of the networks shows the server's detail alone in place of the table, and keeps the search", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(() => {
			throw problem(500, "The warehouse is locked.");
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Aurelia" });

	// Assert
	expect(await screen.findByText("The warehouse is locked.")).toBeVisible();
	expect(screen.queryByRole("grid", { name: "Networks" })).toBeNull();
	expect(screen.queryByText("Could not load networks")).toBeNull();
	expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toBeVisible();
});

test("an empty project offers Import and Blank bare, with no search", async () => {
	// Arrange
	networks = [];

	// Act
	await renderWithRouter({ initialLocation: "/projects/Aurelia" });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Import a network" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "Blank network" })).toBeVisible();
	expect(screen.queryByText("Build your first network")).toBeNull();
	expect(
		screen.queryByRole("searchbox", { name: "Search networks" }),
	).toBeNull();
	expect(screen.queryByRole("grid", { name: "Networks" })).toBeNull();
});

test("Import from an empty project opens with this project chosen", async () => {
	// Arrange
	networks = [];
	await renderWithRouter({ initialLocation: "/projects/Aurelia" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Import a network" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	const file = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (!file) throw new Error("No file input");
	await userEvent.upload(file, new File(["netcdf"], "scigrid-de.nc"));
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
			"Aurelia",
		),
	);
});

test("New network opens a blank network with this project chosen", async () => {
	// Arrange
	await openPage();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "New network" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
			"Aurelia",
		),
	);
});

const available = {
	is_available: true,
	reason: "configured",
	detail: "",
} as const;

function anImport(overrides: Partial<NetworkImport>): NetworkImport {
	return getGetImportResponseMock({
		id: "imp-1",
		project: "Aurelia",
		name: "scigrid-de",
		framework: "pypsa",
		file_name: "scigrid-de.nc",
		format: "pypsa-netcdf",
		submitted_at: "2026-11-25T09:00:00Z",
		status: "queued",
		phase: null,
		started_at: null,
		finished_at: null,
		error: null,
		failure_reason: null,
		load_failure_reason: null,
		network: null,
		problems: [],
		warnings: [],
		dropped_warnings: 0,
		...overrides,
	});
}

async function chooseFile(dialog: ReturnType<typeof within>) {
	const file = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (!file) throw new Error("No file input");
	await userEvent.upload(file, new File(["netcdf"], "scigrid-de.nc"));
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toBeEnabled(),
	);
}

test("a network imported into an empty project goes with it when the project is deleted", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	networks = [];
	let current = anImport({});
	let deleted: string | undefined;
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: available,
			run_measures: available,
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: available,
			network_files: {
				...available,
				formats: [
					{
						format: "pypsa-netcdf",
						framework: "PyPSA",
						title: "PyPSA NetCDF",
						file_extension: ".nc",
						can_import: true,
						can_export: true,
					},
				],
			},
		}),
		getImportNetworkMockHandler(() => current),
		getGetImportMockHandler(() => current),
		getDeleteProjectMockHandler(({ request }) => {
			const { pathname, search } = new URL(request.url);
			deleted = `${pathname.slice(pathname.indexOf("/projects/"))}${search}`;
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Aurelia" });
	await userEvent.click(
		await screen.findByRole("button", { name: "Import a network" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await chooseFile(dialog);
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Continue in background" }),
	);
	networks = [network("scigrid-de", 0)];
	current = anImport({ status: "succeeded", network: networks[0] });
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	expect(await screen.findByText("Imported scigrid-de")).toBeVisible();

	// Act
	await userEvent.click(await confirmDelete());

	// Assert
	await waitFor(() => expect(deleted).toBe("/projects/Aurelia?cascade=true"));
});

test("Import from New network's menu opens with this project chosen", async () => {
	// Arrange
	await openPage();
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to create a network" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import a network…" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await chooseFile(dialog);
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"Aurelia",
	);
});

test("a search still being typed stays with its project when another opens", async () => {
	// Arrange
	networks = [...networks, network("Other", 0, { project: "Taken" })];
	const { router } = await openPage();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	fireEvent.change(screen.getByRole("searchbox", { name: "Search networks" }), {
		target: { value: "wind" },
	});
	expect(router.state.location.search).toEqual({});

	// Act
	const going = router.navigate({
		to: "/projects/$project",
		params: { project: "Taken" },
	});
	await act(async () => vi.advanceTimersByTimeAsync(100));
	await act(async () => going);
	await act(async () => vi.advanceTimersByTimeAsync(400));

	// Assert
	expect(router.state.location.pathname).toBe("/projects/Taken");
	expect(router.state.location.search).toEqual({});
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toHaveValue("");
});

test("a search whose wait ends while another project opens stays with its own project", async () => {
	// Arrange
	let releaseTaken = () => {};
	const takenHeld = new Promise<void>((resolve) => {
		releaseTaken = resolve;
	});
	server.use(
		getGetProjectMockHandler(async ({ params }) => {
			if (params.project === "Taken") await takenHeld;
			const found = projects.find((p) => p.name === params.project);
			if (!found) throw problem(404, "No such project.");
			return found;
		}),
	);
	const { router } = await openPage();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	fireEvent.change(screen.getByRole("searchbox", { name: "Search networks" }), {
		target: { value: "wind" },
	});
	const going = router.navigate({
		to: "/projects/$project",
		params: { project: "Taken" },
	});
	await act(async () => vi.advanceTimersByTimeAsync(100));
	expect(router.state.status).toBe("pending");

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(400));
	vi.useRealTimers();
	releaseTaken();
	await act(async () => going);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/Taken"),
	);
	expect(router.state.location.search).toEqual({});
});

test("a header click while another project opens leaves that project's order alone", async () => {
	// Arrange
	let releaseTaken = () => {};
	const takenHeld = new Promise<void>((resolve) => {
		releaseTaken = resolve;
	});
	server.use(
		getGetProjectMockHandler(async ({ params }) => {
			if (params.project === "Taken") await takenHeld;
			const found = projects.find((p) => p.name === params.project);
			if (!found) throw problem(404, "No such project.");
			return found;
		}),
	);
	onTestFinished(releaseTaken);
	const { router } = await openPage();
	const going = router.navigate({
		to: "/projects/$project",
		params: { project: "Taken" },
	});
	await waitFor(() => expect(router.state.status).toBe("pending"));

	// Act
	await clickHeader("Name");
	releaseTaken();
	await act(async () => going);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/Taken"),
	);
	expect(router.state.location.search).toEqual({});
});

test("a search whose wait ends while one of its networks opens leaves the person going there", async () => {
	// Arrange
	let releaseNetwork = () => {};
	const networkHeld = new Promise<void>((resolve) => {
		releaseNetwork = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async () => {
			await networkHeld;
			return network("A", 1);
		}),
	);
	const { router } = await openPage();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	fireEvent.change(screen.getByRole("searchbox", { name: "Search networks" }), {
		target: { value: "wind" },
	});
	const going = router.navigate({
		to: "/projects/$project/networks/$name",
		params: { project: "Aurelia", name: "A" },
	});
	await act(async () => vi.advanceTimersByTimeAsync(100));
	expect(router.state.status).toBe("pending");

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(400));
	vi.useRealTimers();
	releaseNetwork();
	await act(async () => going);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toMatch(
			/^\/projects\/Aurelia\/networks\/A/,
		),
	);
	expect(router.state.location.search).toEqual({});
});

async function tickRow(name: string) {
	const id = gridTestId.selectionColumnCheckbox(`Aurelia/${name}`);
	await waitFor(() => expect(screen.getAllByTestId(id)).toHaveLength(1));
	await userEvent.click(screen.getByTestId(id));
}

const bar = () => screen.queryByRole("toolbar", { name: "Selected" });

test("ticking two shows 2 selected, Clear selection clears both, and a search clears the ticks", async () => {
	// Arrange
	await openPage();
	await tickRow("A");
	await tickRow("B");
	expect(bar()).toHaveTextContent("2 selected");
	expect(
		within(bar() as HTMLElement)
			.getAllByRole("button")
			.map((b) => b.title || b.textContent),
	).toEqual(["Delete…", "Clear selection"]);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Clear selection" }),
	);

	// Assert
	expect(bar()).toBeNull();
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Aurelia/A")),
	).not.toBeChecked();
	await tickRow("A");
	await tickRow("C");
	expect(bar()).toHaveTextContent("2 selected");
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search networks" }),
		"a",
	);
	await waitFor(() => expect(rowNames()).toEqual(["A"]));
	expect(bar()).toBeNull();
});

test("a search that leaves the same rows showing still clears the ticks", async () => {
	// Arrange
	networks = [network("Wind A", 0), network("Wind B", 1)];
	const { router } = await openPage();
	await tickRow("Wind A");
	await tickRow("Wind B");
	expect(bar()).toHaveTextContent("2 selected");

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search networks" }),
		"wind",
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ search: "wind" }),
	);
	expect(rowNames()).toEqual(["Wind A", "Wind B"]);
	await waitFor(() => expect(bar()).toBeNull());
});

test("typing in the search clears the ticks before the search lands", async () => {
	// Arrange
	const { router } = await openPage();
	await tickRow("A");
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	onTestFinished(() => {
		vi.useRealTimers();
	});

	// Act
	fireEvent.change(screen.getByRole("searchbox", { name: "Search networks" }), {
		target: { value: "A" },
	});
	await act(async () => vi.advanceTimersByTimeAsync(100));

	// Assert
	expect(bar()).toBeNull();
	expect(router.state.location.search).toEqual({});
	await act(async () => vi.advanceTimersByTimeAsync(50));
	vi.useRealTimers();
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ search: "A" }),
	);
});

test("a header click clears the ticks", async () => {
	// Arrange
	await openPage();
	await tickRow("A");

	// Act
	await clickHeader("Name");

	// Assert
	await waitFor(() => expect(bar()).toBeNull());
});

test("Delete… names the networks, focuses Cancel, and Escape closes it with the ticks kept", async () => {
	// Arrange
	await openPage();
	await tickRow("B");
	await tickRow("A");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 networks",
	});
	expect(
		within(dialog)
			.getAllByRole("listitem")
			.map((item) => item.firstChild?.textContent),
	).toEqual(["B", "A"]);
	expect(dialog).toHaveAccessibleDescription(
		"Each is deleted with every version. Their runs are kept. This cannot be undone.",
	);
	await waitFor(() =>
		expect(
			within(dialog).getByRole("button", { name: "Cancel" }),
		).toHaveFocus(),
	);
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(bar()).toHaveTextContent("2 selected");
});

test("deleting 5 where the 2nd and 4th answer 500 removes all 5 at once, then brings back the 2nd and 4th with a toast", async () => {
	// Arrange
	networks = ["n1", "n2", "n3", "n4", "n5", "keep"].map((name, i) =>
		network(name, i),
	);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const started: string[] = [];
	const deleted: string[] = [];
	server.use(
		getDeleteNetworkMockHandler(async ({ params }) => {
			started.push(params.name);
			await held;
			if (params.name === "n2" || params.name === "n4")
				throw problem(500, `${params.name} is busy.`);
			deleted.push(params.name);
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	const { queryClient } = await openPage();
	await queryClient.prefetchQuery(getListAllNetworksQueryOptions());
	for (const name of ["n1", "n2", "n3", "n4", "n5"]) await tickRow(name);
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 5 networks",
	});
	const reads = projectReads;

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["keep"]));
	expect(bar()).toBeNull();
	await waitFor(() =>
		expect(started.sort()).toEqual(["n1", "n2", "n3", "n4", "n5"]),
	);
	release();
	await waitFor(() => expect(rowNames()).toEqual(["n2", "n4", "keep"]));
	expect(deleted.sort()).toEqual(["n1", "n3", "n5"]);
	expect(screen.getByText("Could not delete n2: n2 is busy.")).toBeVisible();
	expect(screen.getByText("Could not delete n4: n4 is busy.")).toBeVisible();
	expect(screen.getAllByText(/^Could not delete/)).toHaveLength(2);
	expect(screen.getByText("Deleted 3 networks")).toBeVisible();
	await waitFor(() => expect(projectReads).toBeGreaterThan(reads));
	expect(
		queryClient.getQueryState(getListAllNetworksQueryOptions().queryKey)
			?.isInvalidated,
	).toBe(true);
});

test("a network deleted with others opens as Not found, not from what was cached", async () => {
	// Arrange
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			if (params.name === "B") throw problem(409, "B is busy.");
			networks = networks.filter((n) => n.name !== params.name);
		}),
		getGetNetworkMockHandler(({ params }) => {
			const found = networks.find((n) => n.name === params.name);
			if (!found) throw problem(404, "No such network.");
			return found;
		}),
	);
	const { router, queryClient } = await openPage();
	for (const [name, cached] of networks.map((n) => [n.name, n] as const))
		queryClient.setQueryData(getGetNetworkQueryKey("Aurelia", name), cached);
	await tickRow("A");
	await tickRow("B");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 networks",
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await screen.findByText("Could not delete B: B is busy.");
	await waitFor(() => expect(rowNames()).toEqual(["B", "C"]));
	expect(
		queryClient.getQueryData(getGetNetworkQueryKey("Aurelia", "A")),
	).toBeUndefined();
	await router.navigate({
		to: "/projects/$project/networks/$name",
		params: { project: "Aurelia", name: "A" },
	});

	// Assert
	expect(await screen.findByText("Page not found")).toBeVisible();
	expect(
		queryClient.getQueryData(getGetNetworkQueryKey("Aurelia", "B")),
	).toBeDefined();
});

test("a double click on Delete deletes each network once", async () => {
	// Arrange
	const deletes: string[] = [];
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			deletes.push(params.name as string);
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	await openPage();
	await tickRow("A");
	await tickRow("B");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 networks",
	});

	// Act
	await userEvent.dblClick(
		within(dialog).getByRole("button", { name: "Delete" }),
	);

	// Assert
	expect(await screen.findByText("Deleted 2 networks")).toBeVisible();
	await waitFor(() => expect(rowNames()).toEqual(["C"]));
	expect(deletes.sort()).toEqual(["A", "B"]);
});

test("Delete… waits until the delete before it has finished", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getDeleteNetworkMockHandler(async ({ params }) => {
			await held;
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	await openPage();
	await tickRow("A");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 1 network",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await waitFor(() => expect(rowNames()).toEqual(["B", "C"]));

	// Act
	await tickRow("B");

	// Assert
	expect(screen.getByRole("button", { name: "Delete…" })).toBeDisabled();
	release();
	expect(await screen.findByText("Deleted 1 network")).toBeVisible();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Delete…" })).toBeEnabled(),
	);
});

test("the dialog for one network is titled for one, with the same sentence", async () => {
	// Arrange
	await openPage();
	await tickRow("A");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Delete 1 network" }),
	).toHaveAccessibleDescription(
		"Each is deleted with every version. Their runs are kept. This cannot be undone.",
	);
});

test("a delete still running when another project opens leaves that project alone", async () => {
	// Arrange
	networks = [...networks, network("A", 3, { project: "Taken" })];
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getDeleteNetworkMockHandler(async ({ params }) => {
			await held;
			networks = networks.filter(
				(n) => !(n.project === params.project && n.name === params.name),
			);
		}),
	);
	const { router, queryClient } = await openPage();
	queryClient.setQueryData(
		getGetNetworkQueryKey("Taken", "A"),
		networks.find((n) => n.project === "Taken"),
	);
	await queryClient.prefetchQuery(getListNetworksQueryOptions("Taken"));
	await tickRow("A");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 1 network",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await waitFor(() => expect(rowNames()).toEqual(["B", "C"]));

	// Act
	await router.navigate({
		to: "/projects/$project",
		params: { project: "Taken" },
	});
	await screen.findByRole("heading", { level: 1, name: "Taken" });
	const box = gridTestId.selectionColumnCheckbox("Taken/A");
	await waitFor(() => expect(screen.getAllByTestId(box)).toHaveLength(1));
	await userEvent.click(screen.getByTestId(box));

	// Assert
	expect(screen.getByRole("button", { name: "Delete…" })).toBeEnabled();
	release();
	expect(await screen.findByText("Deleted 1 network")).toBeVisible();
	expect(
		queryClient.getQueryData(getGetNetworkQueryKey("Taken", "A")),
	).toBeDefined();
});

test("Escape that cancels a title edit keeps the ticks", async () => {
	// Arrange
	await openPage();
	await tickRow("A");
	await tickRow("B");
	await userEvent.click(title());
	const input = screen.getByRole("textbox", { name: "Project name" });

	// Act
	await userEvent.type(input, "x{Escape}");

	// Assert
	expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull();
	expect(bar()).toHaveTextContent("2 selected");
});

test("a sort undone by Back clears the ticks", async () => {
	// Arrange
	const { router } = await openPage();
	await clickHeader("Name");
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ sort: "name" }),
	);
	await tickRow("A");

	// Act
	router.history.back();

	// Assert
	await waitFor(() => expect(router.state.location.search).toEqual({}));
	await waitFor(() => expect(bar()).toBeNull());
});

test("deleting every match of a search leaves focus in the search box", async () => {
	// Arrange
	networks = [
		network("High wind 2030", 0),
		network("Cheap solar", 1),
		network("Wind low", 2),
	];
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	await openPage("/projects/Aurelia?search=wind");
	await waitFor(() =>
		expect(rowNames()).toEqual(["High wind 2030", "Wind low"]),
	);
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 networks",
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Delete 2 networks" }),
		).toBeNull(),
	);
	await waitFor(() =>
		expect(
			screen.getByRole("searchbox", { name: "Search networks" }),
		).toHaveFocus(),
	);
	await waitFor(() => expect(rowNames()).toEqual([]));
});

test("deleting every network where one is refused shows the toast and brings that one back", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getDeleteNetworkMockHandler(async ({ params }) => {
			await held;
			if (params.name === "B") throw problem(500, "B is busy.");
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	await openPage();
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 3 networks",
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await screen.findByRole("button", { name: "Import a network" }),
	).toBeVisible();
	release();
	expect(
		await screen.findByText("Could not delete B: B is busy."),
	).toBeVisible();
	expect(
		await screen.findByRole("grid", { name: "Networks" }),
	).toBeInTheDocument();
	await waitFor(() => expect(rowNames()).toEqual(["B"]));
});

test("a read that lands while every network is being deleted does not bring them back", async () => {
	// Arrange
	server.use(getDeleteNetworkMockHandler(() => new Promise(() => {})));
	const { queryClient } = await openPage();
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 3 networks",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await screen.findByRole("button", { name: "Import a network" });

	// Act
	await act(async () => {
		await queryClient.refetchQueries();
		await queryObserversNotified();
	});

	// Assert
	expect(screen.queryByRole("grid", { name: "Networks" })).toBeNull();
	expect(
		screen.getByRole("button", { name: "Import a network" }),
	).toBeVisible();
});

test("a refused network comes back even when the read after the delete fails", async () => {
	// Arrange
	let listFails = false;
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			listFails = true;
			if (params.name === "B") throw problem(500, "B is busy.");
			networks = networks.filter((n) => n.name !== params.name);
		}),
		getListNetworksMockHandler(() => {
			if (listFails) throw problem(503, "Down.");
			return { ...empty, items: networks, total: networks.length };
		}),
	);
	await openPage();
	await tickRow("A");
	await tickRow("B");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 networks",
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await screen.findByText("Could not delete B: B is busy."),
	).toBeVisible();
	await waitFor(() => expect(rowNames()).toEqual(["B", "C"]));
});

test("a refused network comes back without dropping a network that arrived during the delete", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let listFails = false;
	server.use(
		getDeleteNetworkMockHandler(async () => {
			await held;
			listFails = true;
			throw problem(500, "A is busy.");
		}),
		getListNetworksMockHandler(() => {
			if (listFails) throw problem(503, "Down.");
			return { ...empty, items: networks, total: networks.length };
		}),
	);
	const { queryClient } = await openPage();
	await tickRow("A");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Delete 1 network" }),
		).getByRole("button", { name: "Delete" }),
	);
	await waitFor(() => expect(rowNames()).toEqual(["B", "C"]));
	networks = [...networks, network("New", 0)];
	await act(async () =>
		queryClient.refetchQueries(getListNetworksQueryOptions("Aurelia")),
	);
	await waitFor(() => expect(rowNames()).toContain("New"));
	expect(rowNames()).not.toContain("A");

	// Act
	release();

	// Assert
	expect(
		await screen.findByText("Could not delete A: A is busy."),
	).toBeVisible();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
	expect(rowNames().sort()).toEqual(["A", "B", "C", "New"]);
});

test("a network a read returns during its delete stays hidden, and gone when the refresh after fails", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let listFails = false;
	server.use(
		getDeleteNetworkMockHandler(async ({ params }) => {
			await held;
			listFails = true;
			if (params.name === "B") throw problem(500, "B is busy.");
		}),
		getListNetworksMockHandler(() => {
			if (listFails) throw problem(503, "Down.");
			return { ...empty, items: networks, total: networks.length };
		}),
	);
	const { queryClient } = await openPage();
	await tickRow("A");
	await tickRow("B");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Delete 2 networks" }),
		).getByRole("button", { name: "Delete" }),
	);
	await waitFor(() => expect(rowNames()).toEqual(["C"]));
	await act(async () =>
		queryClient.refetchQueries(getListNetworksQueryOptions("Aurelia")),
	);
	expect(rowNames()).toEqual(["C"]);

	// Act
	release();

	// Assert
	expect(
		await screen.findByText("Could not delete B: B is busy."),
	).toBeVisible();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
	expect(rowNames().sort()).toEqual(["B", "C"]);
});

test("while the networks load, placeholder rows stand in for the table", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListNetworksMockHandler(async () => {
			await held;
			return { ...empty, items: networks, total: networks.length };
		}),
	);

	// Act
	const rendered = renderWithRouter({ initialLocation: "/projects/Aurelia" });
	onTestFinished(async () => {
		release();
		await rendered;
	});

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "Aurelia" }),
	).toBeVisible();
	await waitFor(() =>
		expect(document.querySelectorAll("[data-slot=skeleton]")).toHaveLength(6),
	);
	expect(screen.queryByRole("grid", { name: "Networks" })).toBeNull();
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toBeVisible();
	release();
	await rendered;
	expect(
		await screen.findByRole("grid", { name: "Networks" }),
	).toBeInTheDocument();
});

test("renaming a network from its row's ⋯ moves its draft to the new name", async () => {
	// Arrange
	const draft = {
		baseVersion: "v1",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "g1",
				patch: { p_nom: 20 },
				before: { p_nom: 10 },
			},
		],
		series: {},
	};
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("Aurelia", "A"), draft);
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			const { name } = (await request.json()) as { name: string };
			networks = networks.map((each) =>
				each.name === "A" ? { ...each, name } : each,
			);
			return network(name, 0);
		}),
	);
	await openPage();
	await userEvent.click(
		await screen.findByRole("button", { name: "Actions for A" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	const input = dialog.getByLabelText("Name");
	await userEvent.clear(input);

	// Act
	await userEvent.type(input, "A 2030{Enter}");

	// Assert
	expect(await screen.findByText("Renamed to A 2030")).toBeVisible();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("Aurelia", "A 2030")),
	).toMatchObject({ baseVersion: "v1", entries: draft.entries });
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("Aurelia", "A")),
	).toBeUndefined();
});

const workflowVersion = (name: string, created_at: string) => ({
	version_id: `${name}-v1`,
	version_number: 1,
	title: "",
	description: "",
	author: null,
	code_hash: "hash",
	created_at,
	parent_version_id: null,
	restored_from: null,
	copied_from: null,
});

const storedWorkflow = (
	name: string,
	created_at: string,
	latest_run: Workflow["latest_run"] = null,
): Workflow => ({
	name,
	version: workflowVersion(name, created_at),
	latest_run,
});

const workflowRun = (
	status: WorkflowRunStatus,
	started_at: string | null = "2026-12-01T10:00:00Z",
	finished_at: string | null = "2026-12-01T10:02:01Z",
) => ({
	id: `run-${status}`,
	name: null,
	project: "Aurelia",
	workflow_version_id: null,
	status,
	note: null,
	is_cancel_requested: false,
	submitted_at: "2026-12-01T10:00:00Z",
	started_at,
	finished_at,
});

const serveWorkflows = (items: Workflow[]) =>
	server.use(getListWorkflowsMockHandler({ items }));

const draftWorkflow = (name: string) =>
	useWorkflowDrafts
		.getState()
		.create("Aurelia", name, { name, variables: [], steps: [] });

const workflowsGrid = () =>
	within(screen.getByRole("grid", { name: "Workflows" }));

const workflowRowNames = () =>
	workflowsGrid()
		.getAllByRole("row")
		.slice(1)
		.sort(
			(a, b) =>
				Number(a.getAttribute("aria-rowindex")) -
				Number(b.getAttribute("aria-rowindex")),
		)
		.map((row) => within(row).getAllByRole("gridcell")[0]?.textContent);

beforeEach(() => server.use(getGetCapabilitiesMockHandler(capabilities())));

test("lists stored workflows with their last run and update time", async () => {
	// Arrange
	serveWorkflows([
		storedWorkflow(
			"raise-gas",
			"2026-12-01T10:00:00Z",
			workflowRun("succeeded"),
		),
		storedWorkflow(
			"retire-coal",
			"2026-12-02T10:00:00Z",
			workflowRun("failed"),
		),
		storedWorkflow("storage-sizing", "2026-12-03T10:00:00Z"),
	]);

	// Act
	await openPage();

	// Assert
	await screen.findByRole("grid", { name: "Workflows" });
	const row = (name: string) =>
		within(
			workflowsGrid().getByText(name).closest("[role=row]") as HTMLElement,
		);
	expect(row("raise-gas").getByText(/Succeeded/)).toBeVisible();
	expect(row("retire-coal").getByText(/Failed/)).toBeVisible();
	expect(row("storage-sizing").getByText("Never run")).toBeVisible();
});

test("reads the workflows again while a run is live, and stops when it has settled", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	let reads = 0;
	server.use(
		getListWorkflowsMockHandler(() => {
			reads += 1;
			return {
				items: [
					storedWorkflow(
						"raise-gas",
						"2026-12-01T10:00:00Z",
						workflowRun(reads === 1 ? "running" : "succeeded", null, null),
					),
				],
			};
		}),
	);
	await openPage();
	const row = () =>
		within(
			workflowsGrid()
				.getByText("raise-gas")
				.closest("[role=row]") as HTMLElement,
		);
	await screen.findByRole("grid", { name: "Workflows" });
	expect(row().getByText(/Running/)).toBeVisible();

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

	// Assert
	await waitFor(() => expect(row().getByText(/Succeeded/)).toBeVisible());
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 2));
	expect(reads).toBe(2);
});

test("hides workflows only a run names", async () => {
	// Arrange
	serveWorkflows([
		storedWorkflow("kept", "2026-12-01T10:00:00Z"),
		{
			name: "from-python",
			version: null,
			latest_run: workflowRun("succeeded"),
		},
	]);

	// Act
	await openPage();

	// Assert
	await screen.findByRole("grid", { name: "Workflows" });
	expect(workflowRowNames()).toEqual(["kept"]);
});

test("lists an unsaved draft first, marked Unsaved", async () => {
	// Arrange
	serveWorkflows([storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")]);
	await draftWorkflow("sweep-carbon-price");

	// Act
	await openPage();

	// Assert
	await screen.findByRole("grid", { name: "Workflows" });
	expect(workflowRowNames()).toEqual([
		"sweep-carbon-priceUnsaved",
		"raise-gas",
	]);
	expect(workflowsGrid().getByText("Not saved yet")).toBeVisible();
});

const nameLink = (name: string, unsaved: boolean) => {
	const row = workflowsGrid()
		.getAllByRole("row")
		.find(
			(each) =>
				within(each).queryByRole("link", { name }) !== null &&
				(within(each).queryByText("Unsaved") !== null) === unsaved,
		) as HTMLElement;
	return within(row).getByRole("link", { name });
};

const serveWorkflow = (name: string) =>
	server.use(
		getGetWorkflowMockHandler({
			project: "Aurelia",
			name,
			version: workflowVersion(name, "2026-12-01T10:00:00Z"),
			version_count: 1,
			code: "",
			workflow: null,
			unreadable_reason: null,
		}),
	);

test("marks an unsaved draft whose name a stored workflow has as Name taken", async () => {
	// Arrange
	serveWorkflows([storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")]);
	await draftWorkflow("raise-gas");

	// Act
	await openPage();

	// Assert
	await screen.findByRole("grid", { name: "Workflows" });
	expect(workflowRowNames()).toEqual([
		"raise-gasUnsavedName taken",
		"raise-gas",
	]);
});

test("opens the unsaved draft from its row though a stored workflow has its name", async () => {
	// Arrange
	serveWorkflows([storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")]);
	serveWorkflow("raise-gas");
	await draftWorkflow("raise-gas");
	const { router } = await openPage();
	await screen.findByRole("grid", { name: "Workflows" });

	// Act
	await userEvent.click(nameLink("raise-gas", true));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Aurelia/workflows/raise-gas",
		),
	);
	expect(router.state.location.search).toEqual({ draft: true });
	expect(await screen.findByRole("tab", { name: "Output" })).toBeVisible();
	expect(screen.getByText("Unsaved")).toBeVisible();
});

test("says so when the browser cannot discard an unsaved draft from its row", async () => {
	// Arrange
	serveWorkflows([]);
	await draftWorkflow("sweep");
	await openPage();
	await screen.findByRole("grid", { name: "Workflows" });
	refuseLocalStorageWrites("conductor:workflow-drafts");
	await userEvent.click(
		workflowsGrid().getByRole("button", { name: "Actions for sweep" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Discard" }),
	);

	// Assert
	expect(
		await screen.findByText("Could not discard the workflow in this browser."),
	).toBeVisible();
	expect(workflowRowNames()).toEqual(["sweepUnsaved"]);
});

test("says so when a browser without Web Locks cannot discard an unsaved draft from its row", async () => {
	// Arrange
	withoutWebLocks();
	serveWorkflows([]);
	await draftWorkflow("sweep");
	await openPage();
	await screen.findByRole("grid", { name: "Workflows" });
	refuseLocalStorageWrites("conductor:workflow-drafts");
	await userEvent.click(
		workflowsGrid().getByRole("button", { name: "Actions for sweep" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Discard" }),
	);

	// Assert
	expect(
		await screen.findByText("Could not discard the workflow in this browser."),
	).toBeVisible();
	expect(workflowRowNames()).toEqual(["sweepUnsaved"]);
});

test("opens the stored workflow from its row though an unsaved draft has its name", async () => {
	// Arrange
	serveWorkflows([storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")]);
	serveWorkflow("raise-gas");
	await draftWorkflow("raise-gas");
	const { router } = await openPage();
	await screen.findByRole("grid", { name: "Workflows" });

	// Act
	await userEvent.click(nameLink("raise-gas", false));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Aurelia/workflows/raise-gas",
		),
	);
	expect(router.state.location.search).toEqual({});
	expect(await screen.findByRole("tab", { name: "Output" })).toBeVisible();
	expect(screen.queryByText("Unsaved")).toBeNull();
});

test("a workflow search of a number or a boolean is read as typed", async () => {
	// Arrange
	serveWorkflows([
		storedWorkflow("raise-123", "2026-12-01T10:00:00Z"),
		storedWorkflow("retire-coal", "2026-12-02T10:00:00Z"),
	]);

	// Act
	const { router } = await openPage("/projects/Aurelia?wsearch=123");

	// Assert
	await screen.findByRole("grid", { name: "Workflows" });
	expect(
		screen.getByRole("searchbox", { name: "Search workflows" }),
	).toHaveValue("123");
	await waitFor(() => expect(workflowRowNames()).toEqual(["raise-123"]));
	await router.navigate({ href: "/projects/Aurelia?wsearch=true" });
	expect(router.state.location.search).toEqual({ wsearch: "true" });
});

test("sorts by name and keeps the sort in the URL", async () => {
	// Arrange
	serveWorkflows([
		storedWorkflow("b-flow", "2026-12-03T10:00:00Z"),
		storedWorkflow("a-flow", "2026-12-02T10:00:00Z"),
		storedWorkflow("c-flow", "2026-12-01T10:00:00Z"),
	]);
	const { router } = await openPage();
	await screen.findByRole("grid", { name: "Workflows" });
	await waitFor(() =>
		expect(workflowRowNames()).toEqual(["b-flow", "a-flow", "c-flow"]),
	);

	// Act
	await userEvent.click(
		await within(
			await workflowsGrid().findByRole("columnheader", { name: /^Name/ }),
		).findByText("Name"),
	);

	// Assert
	await waitFor(() =>
		expect(workflowRowNames()).toEqual(["a-flow", "b-flow", "c-flow"]),
	);
	expect(router.state.location.search).toEqual({ wsort: "name" });
});

test("filters by the search box", async () => {
	// Arrange
	serveWorkflows([
		storedWorkflow("raise-gas", "2026-12-01T10:00:00Z"),
		storedWorkflow("retire-coal", "2026-12-02T10:00:00Z"),
	]);
	const { router } = await openPage();
	await screen.findByRole("grid", { name: "Workflows" });

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search workflows" }),
		"COAL",
	);

	// Assert
	await waitFor(() => expect(workflowRowNames()).toEqual(["retire-coal"]));
	expect(router.state.location.search).toEqual({ wsearch: "COAL" });
});

test("shows No workflows yet with New workflow when there are none", async () => {
	// Act
	await openPage();

	// Assert
	expect(await screen.findByText("No workflows yet")).toBeVisible();
	expect(screen.getByRole("button", { name: "New workflow" })).toBeVisible();
});

test("shows the failed read with Try again", async () => {
	// Arrange
	let attempts = 0;
	server.use(
		getListWorkflowsMockHandler(() => {
			attempts += 1;
			if (attempts === 1) throw problem(500, "The store is down.");
			return { items: [storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")] };
		}),
	);
	await openPage();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(await screen.findByRole("grid", { name: "Workflows" })).toBeVisible();
});

test("keeps the unsaved workflows above the failed read", async () => {
	// Arrange
	server.use(
		getListWorkflowsMockHandler(() => {
			throw problem(500, "The store is down.");
		}),
	);
	await draftWorkflow("raise-gas");

	// Act
	await openPage();

	// Assert
	expect(
		await screen.findByRole("button", { name: "Try again" }),
	).toBeVisible();
	expect(await screen.findByRole("grid", { name: "Workflows" })).toBeVisible();
	await waitFor(() => expect(workflowRowNames()).toEqual(["raise-gasUnsaved"]));
	expect(
		screen
			.getByRole("grid", { name: "Workflows" })
			.compareDocumentPosition(
				screen.getByText("Could not load the workflows"),
			),
	).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("says No workflows found over the failed read when a search hides every unsaved workflow", async () => {
	// Arrange
	server.use(
		getListWorkflowsMockHandler(() => {
			throw problem(500, "The store is down.");
		}),
	);
	await draftWorkflow("raise-gas");
	await openPage();
	await screen.findByRole("grid", { name: "Workflows" });

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search workflows" }),
		"coal",
	);

	// Assert
	expect(
		await screen.findByText("No workflows found. Try a different name."),
	).toBeVisible();
	expect(screen.getByText("Could not load the workflows")).toBeVisible();
});

test("a workflow search still being typed stays with its project when another opens", async () => {
	// Arrange
	serveWorkflows([storedWorkflow("retire-coal", "2026-12-01T10:00:00Z")]);
	const { router } = await openPage();
	await screen.findByRole("grid", { name: "Workflows" });
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	fireEvent.change(
		screen.getByRole("searchbox", { name: "Search workflows" }),
		{ target: { value: "coal" } },
	);
	expect(router.state.location.search).toEqual({});

	// Act
	const going = router.navigate({
		to: "/projects/$project",
		params: { project: "Taken" },
	});
	await act(async () => vi.advanceTimersByTimeAsync(100));
	await act(async () => going);
	await act(async () => vi.advanceTimersByTimeAsync(400));

	// Assert
	expect(router.state.location.pathname).toBe("/projects/Taken");
	expect(router.state.location.search).toEqual({});
	expect(
		screen.getByRole("searchbox", { name: "Search workflows" }),
	).toHaveValue("");
});

test("shows the unavailable state with the capability's detail", async () => {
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
	await openPage();

	// Assert
	expect(
		await screen.findByText("Workflows are not available here"),
	).toBeVisible();
	expect(screen.getByText("Install the engine.")).toBeVisible();
	expect(screen.queryByRole("button", { name: "New workflow" })).toBeNull();
});

test("shows the section when the project has no networks", async () => {
	// Arrange
	networks = [];
	serveWorkflows([storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Aurelia" });

	// Assert
	expect(await screen.findByRole("grid", { name: "Workflows" })).toBeVisible();
	expect(screen.getByRole("heading", { name: "Workflows" })).toBeVisible();
});

test("renames a workflow from its row", async () => {
	// Arrange
	let listed = [storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")];
	const form: WorkflowForm = { name: "raise-gas", variables: [], steps: [] };
	const sent: string[] = [];
	server.use(
		getListWorkflowsMockHandler(() => ({ items: listed })),
		getGetWorkflowMockHandler({
			project: "Aurelia",
			name: "raise-gas",
			version: workflowVersion("raise-gas", "2026-12-01T10:00:00Z"),
			version_count: 1,
			code: "",
			workflow: form,
			unreadable_reason: null,
		}),
		getSaveWorkflowMockHandler(async ({ params, request }) => {
			const body = await request.json();
			sent.push(`${params.name} as ${body.workflow.name}`);
			listed = [storedWorkflow(body.workflow.name, "2026-12-02T10:00:00Z")];
			return {
				project: "Aurelia",
				name: body.workflow.name,
				version: {
					...workflowVersion(body.workflow.name, "2026-12-02T10:00:00Z"),
					version_number: 2,
				},
				version_count: 2,
				code: "",
				workflow: body.workflow,
				unreadable_reason: null,
			};
		}),
	);
	const { router } = await openPage();
	await screen.findByRole("grid", { name: "Workflows" });
	await userEvent.click(
		workflowsGrid().getByRole("button", { name: "Actions for raise-gas" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Rename workflow" });
	const field = within(dialog).getByRole("textbox", { name: "Name" });

	// Act
	await userEvent.clear(field);
	await userEvent.type(field, "raise-gas-price");
	await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));

	// Assert
	expect(await screen.findByText("Workflow renamed")).toBeVisible();
	expect(sent).toEqual(["raise-gas as raise-gas-price"]);
	await waitFor(() => expect(workflowRowNames()).toEqual(["raise-gas-price"]));
	expect(router.state.location.pathname).toBe("/projects/Aurelia");
});

test("offers no Rename on a row while a save of its workflow is sent", async () => {
	// Arrange
	serveWorkflows([storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")]);
	const { queryClient } = await openPage();
	await screen.findByRole("grid", { name: "Workflows" });
	void queryClient
		.getMutationCache()
		.build(queryClient, {
			mutationKey: saveMutationKey("Aurelia", "raise-gas"),
			mutationFn: () => new Promise<never>(() => {}),
		})
		.execute(undefined);

	// Act
	await userEvent.click(
		workflowsGrid().getByRole("button", { name: "Actions for raise-gas" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("offers no Rename on an unsaved row while its first save is sent", async () => {
	// Arrange
	serveWorkflows([]);
	await draftWorkflow("sweep");
	const { queryClient } = await openPage();
	await screen.findByRole("grid", { name: "Workflows" });
	void queryClient
		.getMutationCache()
		.build(queryClient, {
			mutationKey: saveMutationKey("Aurelia", "sweep"),
			mutationFn: () => new Promise<never>(() => {}),
		})
		.execute(undefined);

	// Act
	await userEvent.click(
		workflowsGrid().getByRole("button", { name: "Actions for sweep" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("offers Open, Rename and Discard on an unsaved row", async () => {
	// Arrange
	serveWorkflows([]);
	await draftWorkflow("sweep");
	await openPage();
	await screen.findByRole("grid", { name: "Workflows" });

	// Act
	await userEvent.click(
		workflowsGrid().getByRole("button", { name: "Actions for sweep" }),
	);

	// Assert
	const items = await screen.findAllByRole("menuitem");
	expect(items.map((item) => item.textContent)).toEqual([
		"Open",
		"Rename…",
		"Discard",
	]);
});

test("makes a copy from a row", async () => {
	// Arrange
	const form: WorkflowForm = { name: "raise-gas", variables: [], steps: [] };
	const head = {
		project: "Aurelia",
		name: "raise-gas",
		version: workflowVersion("raise-gas", "2026-12-01T10:00:00Z"),
		version_count: 1,
		code: "",
		workflow: form,
		unreadable_reason: null,
	};
	const sent: (string | null)[] = [];
	serveWorkflows([storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")]);
	server.use(
		getGetWorkflowMockHandler(({ params }) =>
			params.name === "raise-gas"
				? head
				: {
						...head,
						name: params.name,
						version: workflowVersion(params.name, "2026-12-02T10:00:00Z"),
						workflow: { ...form, name: params.name },
					},
		),
		getCopyWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			sent.push(request.headers.get("If-Match"));
			return {
				...head,
				name: body.name,
				version: workflowVersion(body.name, "2026-12-02T10:00:00Z"),
				workflow: { ...form, name: body.name },
			};
		}),
	);
	const { router } = await openPage();
	await screen.findByRole("grid", { name: "Workflows" });
	await userEvent.click(
		workflowsGrid().getByRole("button", { name: "Actions for raise-gas" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Make a copy…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Make a copy of raise-gas",
	});
	await waitFor(() =>
		expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue(
			"raise-gas-copy",
		),
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Make a copy" }),
	);

	// Assert
	expect(await screen.findByText("Copy saved")).toBeVisible();
	expect(sent).toEqual(['"raise-gas-v1"']);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Aurelia/workflows/raise-gas-copy",
		),
	);
});

test("lists a workflow renamed in another window under its new name", async () => {
	// Arrange
	let listed = [storedWorkflow("raise-gas", "2026-12-01T10:00:00Z")];
	server.use(getListWorkflowsMockHandler(() => ({ items: listed })));
	const { queryClient } = await openPage();
	await waitFor(() => expect(workflowRowNames()).toEqual(["raise-gas"]));
	queryClient.setQueryData(getGetWorkflowQueryKey("Aurelia", "raise-gas"), {});
	const otherWindow = new BroadcastChannel(WORKFLOW_RENAMES_CHANNEL);
	onTestFinished(() => otherWindow.close());

	// Act
	listed = [storedWorkflow("raise-gas-price", "2026-12-02T10:00:00Z")];
	otherWindow.postMessage({
		project: "Aurelia",
		from: "raise-gas",
		to: "raise-gas-price",
		isDraft: false,
	});

	// Assert
	await waitFor(() => expect(workflowRowNames()).toEqual(["raise-gas-price"]));
	expect(
		queryClient.getQueryData(getGetWorkflowQueryKey("Aurelia", "raise-gas")),
	).toBeUndefined();
});
