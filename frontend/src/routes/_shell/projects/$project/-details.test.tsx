import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getGetNetworkResponseMock,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetProjectQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import {
	getDeleteProjectMockHandler,
	getGetProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
	getUpdateProjectMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import axe from "axe-core";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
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
import { server } from "@/test/server";
import { withoutWebLocks } from "@/test/web-locks";

const DAY = 86_400_000;
const empty = { items: [], total: 0, limit: 0, offset: 0 };

const problem = (status: number, detail: string) =>
	HttpResponse.json(
		{ status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

const network = (
	name: string,
	daysAgo: number,
	overrides: Partial<Network> = {},
): Network =>
	getGetNetworkResponseMock({
		project: "Aurelia",
		name,
		updated_at: new Date(Date.now() - daysAgo * DAY).toISOString(),
		status: "succeeded",
		...overrides,
	});

let project: Project;
let networks: Network[];
let saved: unknown[];

beforeEach(() => {
	project = getGetProjectResponseMock({
		name: "Aurelia",
		description: "",
		created_at: "2026-10-08T09:00:00Z",
		last_updated_at: new Date(Date.now() - 3 * DAY).toISOString(),
	});
	networks = [network("A", 1)];
	saved = [];
	server.use(
		getGetProjectMockHandler(({ params }) => {
			if (params.project !== project.name)
				throw problem(404, "No such project.");
			return { ...project, network_count: networks.length };
		}),
		getUpdateProjectMockHandler(async ({ request }) => {
			const body = (await request.json()) as Partial<Project>;
			saved.push(body);
			project = { ...project, ...body };
			return project;
		}),
		getListNetworksMockHandler(() => ({
			...empty,
			items: networks,
			total: networks.length,
		})),
		getListProjectsMockHandler(() => ({ ...empty, items: [project] })),
		getListAllNetworksMockHandler(empty),
		getListRunsMockHandler(empty),
		getGetCapabilitiesMockHandler(),
	);
});

const info = () =>
	screen.getByRole("button", { name: "Project details", hidden: true });

async function openDetails() {
	const rendered = await renderWithRouter({
		initialLocation: "/projects/Aurelia",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Project details" }),
	);
	const drawer = await screen.findByRole("dialog", { name: "Project details" });
	return { ...rendered, drawer, details: within(drawer) };
}

const fact = (drawer: HTMLElement, label: string) =>
	within(drawer).getByText(label).closest("div");

test("the details count every network and give the last-updated one's solve", async () => {
	// Arrange
	networks = [
		...Array.from({ length: 7 }, (_, i) => network(`N${i}`, i + 2)),
		network("Latest", 1, { status: "failed" }),
	];

	// Act
	const { drawer, details } = await openDetails();

	// Assert
	expect(info()).toHaveAttribute("aria-expanded", "true");
	expect(details.getByRole("button", { name: "Aurelia" })).toBeVisible();
	expect(fact(drawer, "Networks")).toHaveTextContent(/^Networks8$/);
	await waitFor(() =>
		expect(fact(drawer, "Last solve")).toHaveTextContent(
			/^Last solveFailed · 1d ago$/,
		),
	);
	expect(fact(drawer, "Last updated")).toHaveTextContent(
		/^Last updated3d ago$/,
	);
	expect(fact(drawer, "Created")).toHaveTextContent(/^Created8 Oct 2026$/);
});

test("a project whose networks never solved reads Not run", async () => {
	// Arrange
	networks = [network("A", 1, { status: "not_run" })];

	// Act
	const { drawer } = await openDetails();

	// Assert
	await waitFor(() =>
		expect(fact(drawer, "Last solve")).toHaveTextContent(/^Last solveNot run$/),
	);
});

test("Add a description takes two lines with Shift+Enter, and Enter saves both", async () => {
	// Arrange
	const { details } = await openDetails();

	// Act
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);
	await userEvent.keyboard("First line{Shift>}{Enter}{/Shift}Second line");
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(saved).toEqual([{ description: "First line\nSecond line" }]),
	);
	expect(
		await details.findByRole("button", {
			name: /First line\s+Second line/,
		}),
	).toBeVisible();
	expect(details.queryByRole("textbox", { name: "Description" })).toBeNull();
});

test("a refused description keeps the draft open with the problem's detail", async () => {
	// Arrange
	server.use(
		getUpdateProjectMockHandler(() => {
			throw problem(422, "The description is too long.");
		}),
	);
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);

	// Act
	await userEvent.keyboard("Too much{Enter}");

	// Assert
	const editor = await details.findByRole("textbox", { name: "Description" });
	expect(editor).toHaveValue("Too much");
	expect(editor).toHaveAccessibleDescription("The description is too long.");
});

test("Escape while describing restores the description and keeps the details open", async () => {
	// Arrange
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);

	// Act
	await userEvent.keyboard("Draft{Escape}");

	// Assert
	expect(details.queryByRole("textbox", { name: "Description" })).toBeNull();
	expect(screen.getByRole("dialog", { name: "Project details" })).toBeVisible();
	expect(saved).toEqual([]);
});

test("Escape closes the details and gives focus back to the ⓘ, and axe finds nothing", async () => {
	// Arrange
	const { drawer } = await openDetails();
	const { violations } = await axe.run(drawer);
	expect(violations).toEqual([]);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Project details" }),
		).toBeNull(),
	);
	expect(info()).toHaveFocus();
	expect(info()).toHaveAttribute("aria-expanded", "false");
});

test("Rename… in the details closes them and opens Rename project", async () => {
	// Arrange
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Actions for Aurelia" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Project details" }),
		).toBeNull(),
	);
	const dialog = await screen.findByRole("dialog", { name: "Rename project" });
	const input = within(dialog).getByRole("textbox", { name: "Name" });
	await waitFor(() => expect(input).toHaveFocus());
	expect(input).toHaveValue("Aurelia");
	expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull();
});

async function renameInDetails(
	details: ReturnType<typeof within>,
	name: string,
) {
	await userEvent.click(details.getByRole("button", { name: "Aurelia" }));
	const input = details.getByRole("textbox", { name: "Project name" });
	await userEvent.clear(input);
	await userEvent.type(input, `${name}{Enter}`);
}

test("the name in the details renames the project in place, and the page follows it with the details still open", async () => {
	// Arrange
	const { router, details } = await openDetails();

	// Act
	await renameInDetails(details, "Aurelia v2");

	// Assert
	await waitFor(() => expect(saved).toEqual([{ name: "Aurelia v2" }]));
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Aurelia%20v2"),
	);
	expect(
		await screen.findByRole("heading", {
			level: 1,
			name: "Aurelia v2",
			hidden: true,
		}),
	).toBeInTheDocument();
	expect(screen.getByRole("dialog", { name: "Project details" })).toBeVisible();
});

test("renaming the project moves its unsaved workflows to the new name", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Aurelia", "raise-gas", {
		name: "raise-gas",
		variables: [],
		steps: [],
	});
	const { router, details } = await openDetails();

	// Act
	await renameInDetails(details, "Aurelia v2");

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Aurelia%20v2"),
	);
	const { drafts } = useWorkflowDrafts.getState();
	expect(Object.keys(drafts["Aurelia v2"] ?? {})).toEqual(["raise-gas"]);
	expect(drafts.Aurelia).toBeUndefined();
});

test("deleting the project drops its unsaved workflows", async () => {
	// Arrange
	const { create } = useWorkflowDrafts.getState();
	const form = { name: "raise-gas", variables: [], steps: [] };
	await create("Aurelia", "raise-gas", form);
	await create("Other", "raise-gas", form);
	server.use(getDeleteProjectMockHandler());
	const { router, details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Actions for Aurelia" }),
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

	const leaving: string[][] = [];
	const unsubscribe = router.subscribe("onBeforeNavigate", ({ toLocation }) => {
		if (toLocation.pathname === "/projects")
			leaving.push(Object.keys(useWorkflowDrafts.getState().drafts));
	});

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
	unsubscribe();
	expect(leaving).toEqual([["Other"]]);
	expect(Object.keys(useWorkflowDrafts.getState().drafts)).toEqual(["Other"]);
});

test("a rename the browser cannot move the unsaved workflows for still follows the new name", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Aurelia", "raise-gas", {
		name: "raise-gas",
		variables: [],
		steps: [],
	});
	const { router, details } = await openDetails();
	refuseLocalStorageWrites("conductor:workflow-drafts");

	// Act
	await renameInDetails(details, "Aurelia v2");

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Aurelia%20v2"),
	);
	expect(
		await screen.findByText(
			"Could not move this project's unsaved workflows in this browser.",
		),
	).toBeVisible();
});

test("a delete the browser cannot remove the unsaved workflows for still leaves the project", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Aurelia", "raise-gas", {
		name: "raise-gas",
		variables: [],
		steps: [],
	});
	server.use(getDeleteProjectMockHandler());
	const { router, details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Actions for Aurelia" }),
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
	refuseLocalStorageWrites("conductor:workflow-drafts");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
	expect(await screen.findByText("Deleted Aurelia")).toBeVisible();
	expect(
		screen.getByText(
			"Could not remove this project's unsaved workflows in this browser.",
		),
	).toBeVisible();
});

test("a delete without Web Locks the browser cannot remove the unsaved workflows for still leaves the project", async () => {
	// Arrange
	withoutWebLocks();
	await useWorkflowDrafts.getState().create("Aurelia", "raise-gas", {
		name: "raise-gas",
		variables: [],
		steps: [],
	});
	server.use(getDeleteProjectMockHandler());
	const { router, details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Actions for Aurelia" }),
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
	refuseLocalStorageWrites("conductor:workflow-drafts");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
	expect(await screen.findByText("Deleted Aurelia")).toBeVisible();
	expect(
		screen.getByText(
			"Could not remove this project's unsaved workflows in this browser.",
		),
	).toBeVisible();
});

test("a rename without Web Locks the browser cannot move the unsaved workflows for still follows the new name", async () => {
	// Arrange
	withoutWebLocks();
	await useWorkflowDrafts.getState().create("Aurelia", "raise-gas", {
		name: "raise-gas",
		variables: [],
		steps: [],
	});
	const { router, details } = await openDetails();
	refuseLocalStorageWrites("conductor:workflow-drafts");

	// Act
	await renameInDetails(details, "Aurelia v2");

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Aurelia%20v2"),
	);
	expect(
		await screen.findByText(
			"Could not move this project's unsaved workflows in this browser.",
		),
	).toBeVisible();
});

test("a name already taken keeps the details open on the typed name with the server's word", async () => {
	// Arrange
	server.use(
		getUpdateProjectMockHandler(() => {
			throw problem(409, "A project of that name already exists.");
		}),
	);
	const { router, details } = await openDetails();

	// Act
	await renameInDetails(details, "Taken");

	// Assert
	const input = await details.findByRole("textbox", { name: "Project name" });
	await waitFor(() =>
		expect(input).toHaveAccessibleDescription(
			"A project of that name already exists.",
		),
	);
	expect(input).toHaveValue("Taken");
	expect(router.state.location.pathname).toBe("/projects/Aurelia");
	expect(screen.getByRole("dialog", { name: "Project details" })).toBeVisible();
});

test("Escape in the details' name restores it, sends nothing and keeps the details open", async () => {
	// Arrange
	const { details } = await openDetails();
	await userEvent.click(details.getByRole("button", { name: "Aurelia" }));

	// Act
	await userEvent.keyboard("Draft{Escape}");

	// Assert
	expect(details.queryByRole("textbox", { name: "Project name" })).toBeNull();
	expect(details.getByRole("button", { name: "Aurelia" })).toHaveFocus();
	expect(screen.getByRole("dialog", { name: "Project details" })).toBeVisible();
	expect(saved).toEqual([]);
});

test("Delete project… in the details goes to the Projects overview", async () => {
	// Arrange
	server.use(getDeleteProjectMockHandler());
	const { router, details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Actions for Aurelia" }),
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

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
});

test("while the networks load, Last solve says nothing rather than Not run", async () => {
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
	const rendered = renderWithRouter({ initialLocation: "/projects/Aurelia" });
	onTestFinished(async () => {
		release();
		await rendered;
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Project details" }),
	);

	// Assert
	const drawer = await screen.findByRole("dialog", { name: "Project details" });
	expect(fact(drawer, "Last solve")).toHaveTextContent(/^Last solve$/);
	release();
	await rendered;
	await waitFor(() =>
		expect(fact(drawer, "Last solve")).toHaveTextContent(/Succeeded/),
	);
});

test("a failed read of the networks leaves Last solve empty rather than Not run", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(() => {
			throw problem(503, "The warehouse is locked.");
		}),
	);

	// Act
	const { drawer } = await openDetails();

	// Assert
	expect(fact(drawer, "Last solve")).toHaveTextContent(/^Last solve$/);
});

test("a project with no networks reads Not run", async () => {
	// Arrange
	networks = [];

	// Act
	const { drawer } = await openDetails();

	// Assert
	expect(fact(drawer, "Last solve")).toHaveTextContent(/^Last solveNot run$/);
});

test("a description draft stays with its project when the page moves to another", async () => {
	// Arrange
	const borealis = { ...project, name: "Borealis", description: "Cold." };
	server.use(
		getGetProjectMockHandler(({ params }) =>
			params.project === "Borealis"
				? { ...borealis, network_count: networks.length }
				: { ...project, network_count: networks.length },
		),
	);
	const { router, details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);
	await userEvent.keyboard("For Aurelia");

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project",
			params: { project: "Borealis" },
		}),
	);
	await screen.findByRole("heading", { level: 1, name: "Borealis" });
	await userEvent.click(
		screen.getByRole("button", { name: "Project details", hidden: true }),
	);
	const drawer = within(
		await screen.findByRole("dialog", { name: "Project details" }),
	);

	// Assert
	expect(drawer.queryByRole("textbox", { name: "Description" })).toBeNull();
	expect(await drawer.findByRole("button", { name: /Cold\./ })).toBeVisible();
	expect(saved).toEqual([]);
});

test("a read of the project still under way when a description saves cannot bring the old one back", async () => {
	// Arrange
	const { queryClient, details } = await openDetails();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started = false;
	const before = { ...project, network_count: networks.length };
	server.use(
		getGetProjectMockHandler(async () => {
			if (started) return { ...project, network_count: networks.length };
			started = true;
			await held;
			return before;
		}),
	);
	void queryClient.invalidateQueries({
		queryKey: getGetProjectQueryKey("Aurelia"),
	});
	await waitFor(() => expect(started).toBe(true));
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);

	// Act
	await userEvent.keyboard("Kept{Enter}");
	await waitFor(() => expect(saved).toEqual([{ description: "Kept" }]));
	release();
	await waitFor(() => {
		expect(queryClient.isMutating()).toBe(0);
		expect(queryClient.isFetching()).toBe(0);
	});

	// Assert
	expect(details.getByRole("button", { name: /Kept/ })).toBeVisible();
});

test("a description save that interrupts a newer read of the project reads it again", async () => {
	// Arrange
	const { queryClient, drawer, details } = await openDetails();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let reads = 0;
	server.use(
		getGetProjectMockHandler(async () => {
			reads += 1;
			if (reads === 1) await held;
			return { ...project, network_count: networks.length };
		}),
	);
	onTestFinished(release);
	networks = [...networks, network("B", 0)];
	void queryClient.invalidateQueries({
		queryKey: getGetProjectQueryKey("Aurelia"),
	});
	await waitFor(() => expect(reads).toBe(1));
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);

	// Act
	await userEvent.keyboard("Kept{Enter}");
	await waitFor(() => expect(reads).toBe(2));
	release();

	// Assert
	await waitFor(() => expect(fact(drawer, "Networks")).toHaveTextContent("2"));
	expect(details.getByRole("button", { name: /Kept/ })).toBeVisible();
});

test("a description saved while the project changes keeps the newer network count", async () => {
	// Arrange
	const { queryClient, drawer, details } = await openDetails();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getUpdateProjectMockHandler(async ({ request }) => {
			const body = (await request.json()) as Partial<Project>;
			saved.push(body);
			const answer = { ...project, ...body, network_count: 1 };
			await held;
			return answer;
		}),
	);
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);
	await userEvent.keyboard("Kept{Enter}");
	await waitFor(() => expect(saved).toEqual([{ description: "Kept" }]));
	networks = [...networks, network("B", 0)];
	await act(async () =>
		queryClient.refetchQueries({ queryKey: getGetProjectQueryKey("Aurelia") }),
	);
	await waitFor(() => expect(fact(drawer, "Networks")).toHaveTextContent("2"));

	// Act
	release();
	await waitFor(() => expect(queryClient.isMutating()).toBe(0));

	// Assert
	expect(details.getByRole("button", { name: /Kept/ })).toBeVisible();
	expect(fact(drawer, "Networks")).toHaveTextContent("2");
});

test("saving a description moves Last updated to just now", async () => {
	// Arrange
	const { drawer, details } = await openDetails();
	server.use(
		getUpdateProjectMockHandler(async ({ request }) => {
			const body = (await request.json()) as Partial<Project>;
			saved.push(body);
			return { ...project, ...body, last_updated_at: new Date().toISOString() };
		}),
	);
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);

	// Act
	await userEvent.keyboard("Fresh{Enter}");

	// Assert
	await waitFor(() =>
		expect(fact(drawer, "Last updated")).toHaveTextContent(
			/^Last updatedjust now$/,
		),
	);
});

test("one press on the scrim saves the description draft and closes the details", async () => {
	// Arrange
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);
	await userEvent.keyboard("Saved by leaving");

	// Act
	const scrim = document.querySelector<HTMLElement>(
		"[data-slot=drawer-viewport]",
	);
	if (!scrim) throw new Error("No scrim");
	await userEvent.click(scrim);

	// Assert
	await waitFor(() =>
		expect(saved).toEqual([{ description: "Saved by leaving" }]),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Project details" }),
		).toBeNull(),
	);
});

test("a press on the scrim while the description saves keeps the details open if it is refused", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getUpdateProjectMockHandler(async () => {
			await held;
			throw problem(422, "The description is too long.");
		}),
	);
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);
	await userEvent.keyboard("Too much");
	const scrim = document.querySelector<HTMLElement>(
		"[data-slot=drawer-viewport]",
	);
	if (!scrim) throw new Error("No scrim");

	// Act
	await userEvent.click(scrim);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
	release();

	// Assert
	const editor = await details.findByRole("textbox", { name: "Description" });
	expect(editor).toHaveValue("Too much");
	expect(editor).toHaveAccessibleDescription("The description is too long.");
	expect(screen.getByRole("dialog", { name: "Project details" })).toBeVisible();
});

test("a description save that answers after a newer read of the project keeps the newer description", async () => {
	// Arrange
	const { queryClient, details } = await openDetails();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getUpdateProjectMockHandler(async ({ request }) => {
			const body = (await request.json()) as Partial<Project>;
			saved.push(body);
			const answer = { ...project, ...body };
			project = {
				...answer,
				description: "Newer",
				last_updated_at: new Date().toISOString(),
			};
			await held;
			return answer;
		}),
	);
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);
	await userEvent.keyboard("Kept{Enter}");
	await waitFor(() => expect(saved).toEqual([{ description: "Kept" }]));
	await act(async () =>
		queryClient.refetchQueries({ queryKey: getGetProjectQueryKey("Aurelia") }),
	);

	// Act
	release();
	await waitFor(() => expect(queryClient.isMutating()).toBe(0));

	// Assert
	expect(details.getByRole("button", { name: /Newer/ })).toBeVisible();
});

test("leaving the description with Tab saves it", async () => {
	// Arrange
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);
	await userEvent.keyboard("Tabbed away");

	// Act
	await userEvent.tab();

	// Assert
	await waitFor(() => expect(saved).toEqual([{ description: "Tabbed away" }]));
	expect(
		await details.findByRole("button", { name: /Tabbed away/ }),
	).toBeVisible();
});

test("clearing the description saves it empty, and the placeholder returns", async () => {
	// Arrange
	project = { ...project, description: "Old words." };
	const { details } = await openDetails();
	await userEvent.click(details.getByRole("button", { name: /Old words\./ }));

	// Act
	await userEvent.clear(details.getByRole("textbox", { name: "Description" }));
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(saved).toEqual([{ description: "" }]));
	expect(
		await details.findByRole("button", { name: "Add a description" }),
	).toBeVisible();
});

test("a press on the scrim with no draft open closes the details and gives focus back to the ⓘ", async () => {
	// Arrange
	const focus = HTMLElement.prototype.focus;
	vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
		this: HTMLElement,
		options?: FocusOptions,
	) {
		void options?.preventScroll;
		focus.call(this, options);
	});
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	await openDetails();
	const scrim = document.querySelector<HTMLElement>(
		"[data-slot=drawer-viewport]",
	);
	if (!scrim) throw new Error("No scrim");

	// Act
	await userEvent.click(scrim);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Project details" }),
		).toBeNull(),
	);
	await waitFor(() => expect(info()).toHaveFocus());
});

test("a long unbroken description wraps inside the details", async () => {
	// Arrange
	project = {
		...project,
		description: `https://example.com/${"a".repeat(200)}`,
	};

	// Act
	const { details } = await openDetails();

	// Assert
	expect(details.getByRole("button", { name: /example\.com/ })).toHaveClass(
		"wrap-anywhere",
	);
});

test("Escape while a description saves keeps the details open until the save lands", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started = false;
	server.use(
		getUpdateProjectMockHandler(async ({ request }) => {
			const body = (await request.json()) as Partial<Project>;
			started = true;
			await held;
			saved.push(body);
			project = { ...project, ...body };
			return project;
		}),
	);
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);
	await userEvent.keyboard("Late{Enter}");
	await waitFor(() => expect(started).toBe(true));

	// Act
	await userEvent.keyboard("{Escape}");
	await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));

	// Assert
	expect(screen.getByRole("dialog", { name: "Project details" })).toBeVisible();
	release();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Project details" }),
		).toBeNull(),
	);
	expect(saved).toEqual([{ description: "Late" }]);
});
