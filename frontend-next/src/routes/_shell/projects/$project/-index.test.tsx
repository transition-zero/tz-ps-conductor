import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getGetNetworkResponseMock,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getDeleteProjectMockHandler,
	getGetProjectMockHandler,
	getGetProjectResponseMock,
	getUpdateProjectMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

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

beforeEach(() => {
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
	server.use(
		getGetProjectMockHandler(({ params }) => {
			const found = projects.find((p) => p.name === params.project);
			if (!found) throw problem(404, "No such project.");
			return found;
		}),
		getListNetworksMockHandler(({ params }) => {
			if (!projects.some((p) => p.name === params.project))
				throw problem(404, "No such project.");
			const items = networks.filter((n) => n.project === params.project);
			return { ...empty, items, total: items.length };
		}),
		http.get("*/projects", () =>
			HttpResponse.json({ ...empty, items: projects, total: projects.length }),
		),
		http.get("*/networks", () => HttpResponse.json(empty)),
		getListRunsMockHandler(() => {
			runRequests += 1;
			return { ...empty, limit: 1 };
		}),
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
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

const clickHeader = (name: string) =>
	userEvent.click(
		within(
			screen.getByRole("columnheader", { name: new RegExp(`^${name}`) }),
		).getByText(name),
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

test("Last solve sorts succeeded before the rest, with not run last either way", async () => {
	// Arrange
	networks = [
		network("never", 0),
		network("bad", 1, { status: "infeasible" }),
		network("good", 2, { status: "succeeded" }),
	];
	await openPage();

	// Act
	await clickHeader("Last solve");

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["good", "bad", "never"]));
	await clickHeader("Last solve");
	await waitFor(() => expect(rowNames()).toEqual(["bad", "good", "never"]));
});

test("a sort in the address orders the rows when the page opens", async () => {
	// Act
	await openPage("/projects/Aurelia?sort=-name");

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["C", "B", "A"]));
	expect(screen.getByRole("columnheader", { name: /^Name/ })).toHaveAttribute(
		"aria-sort",
		"descending",
	);
});

test("Project is not a column, and every column sorts but the menu's", async () => {
	// Act
	await openPage();

	// Assert
	const headers = screen
		.getAllByRole("columnheader")
		.map((header) => header.textContent?.trim());
	expect(headers).toEqual([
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
	).toEqual(["none", "none", "none", "none", "none", "none", "none", null]);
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

test("a search that matches nothing says so under the table's header", async () => {
	// Act
	await openPage("/projects/Aurelia?search=offshore");

	// Assert
	expect(await screen.findByText("No networks found")).toBeVisible();
	expect(screen.getByText("Try a different name.")).toBeVisible();
	expect(
		screen.getByRole("columnheader", { name: /^Name/ }),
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
	).toHaveTextContent("7");
});

async function renameTo(name: string) {
	await userEvent.click(
		screen.getByRole("button", { name: "Actions for Aurelia" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	);
	const input = dialog.getByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, name);
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));
	return dialog;
}

test("renaming from the ⋯ moves the page to the new name and asks nothing more of the old", async () => {
	// Arrange
	server.use(
		getUpdateProjectMockHandler(async ({ request, params }) => {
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
	const { router } = await openPage();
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
	expect(
		await screen.findByRole("heading", { level: 1, name: "Aurelia v2" }),
	).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Rename project" })).toBeNull();
	await screen.findByRole("grid", { name: "Networks" });
	expect(
		afterRename.filter((path) => /\/projects\/Aurelia(\/|$)/.test(path)),
	).toEqual([]);
});

test("a name already taken keeps the rename dialog open with the server's word", async () => {
	// Arrange
	server.use(
		getUpdateProjectMockHandler(() => {
			throw problem(409, "A project of that name already exists.");
		}),
	);
	const { router } = await openPage();

	// Act
	const dialog = await renameTo("Taken");

	// Assert
	expect(
		await dialog.findByText("A project of that name already exists."),
	).toBeVisible();
	expect(router.state.location.pathname).toBe("/projects/Aurelia");
});

test("Delete project… goes to the Projects overview and says so", async () => {
	// Arrange
	server.use(
		getDeleteProjectMockHandler(({ params }) => {
			projects = projects.filter((p) => p.name !== params.project);
		}),
	);
	const { router } = await openPage();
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

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
	expect(await screen.findByText("Deleted Aurelia")).toBeVisible();
	expect(screen.queryByText("Page not found")).toBeNull();
});

test("an unknown project shows Not found", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/projects/nope" });

	// Assert
	expect(await screen.findByText("Page not found")).toBeVisible();
});

test("a failed read of the networks shows the server's detail in place of the table", async () => {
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
		await screen.findByRole("dialog", { name: "Import a network" }),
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
		await screen.findByRole("dialog", { name: "New blank network" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
			"Aurelia",
		),
	);
});
