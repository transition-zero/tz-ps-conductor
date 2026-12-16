import type { NetworkCreate } from "@tz-ps-conductor/sdk/generated/model/networkCreate";
import type { ProjectCreate } from "@tz-ps-conductor/sdk/generated/model/projectCreate";
import { getListNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getCreateNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getCreateProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const empty = { items: [], total: 0, limit: 0, offset: 0 };

const minutesAgo = (minutes: number) =>
	new Date(Date.now() - minutes * 60_000).toISOString();

function projectsPage(projects: { name: string; updatedMinutesAgo: number }[]) {
	const items = projects.map(({ name, updatedMinutesAgo }) =>
		getGetProjectResponseMock({
			name,
			network_count: 1,
			last_updated_at: minutesAgo(updatedMinutesAgo),
		}),
	);
	return { ...empty, items, total: items.length };
}

function listProjects(
	projects: { name: string; updatedMinutesAgo: number }[],
	onRead: () => void = () => {},
) {
	return getListProjectsMockHandler(({ request }) => {
		onRead();
		const page = projectsPage(projects);
		if (new URL(request.url).searchParams.get("sort") === "-last_updated_at")
			page.items.sort((a, b) =>
				b.last_updated_at.localeCompare(a.last_updated_at),
			);
		return page;
	});
}

function listAllNetworks(onRead: () => void = () => {}) {
	return getListAllNetworksMockHandler(() => {
		onRead();
		return empty;
	});
}

const HELD = { vn: ["Network 1", "network 3", "Network 2b"] };

// Ahead of listAllNetworks in every server.use: its "*/networks" also matches a project's networks.
function listNetworksOf(held: Record<string, string[]> = HELD) {
	return getListNetworksMockHandler(({ params }) => ({
		items: (held[String(params.project)] ?? []).map((name) =>
			getGetNetworkResponseMock({ name, project: String(params.project) }),
		),
	}));
}

function frameworks(...names: string[]) {
	return getListFrameworksMockHandler({
		items: names.map((name) => getGetFrameworkResponseMock({ name })),
	});
}

function problem(status: number, slug: string, detail: string) {
	return HttpResponse.json(
		{ type: `/problems/${slug}`, status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

const PROJECTS = [
	{ name: "gb", updatedMinutesAgo: 50 },
	{ name: "vn", updatedMinutesAgo: 5 },
];

afterEach(() => {
	vi.useRealTimers();
});

beforeEach(() => {
	overviewReads();
	useNewNetwork.setState(useNewNetwork.getInitialState());
});

beforeEach(() => {
	server.use(
		getListRunsMockHandler(empty),
		listNetworksOf(),
		listAllNetworks(),
		listProjects(PROJECTS),
		frameworks("pypsa"),
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
			}),
		),
	);
});

async function openDialog() {
	const rendered = await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", { name: "New network" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toBeEnabled(),
	);
	return { ...rendered, dialog };
}

const nameOf = (dialog: ReturnType<typeof within>) =>
	dialog.getByRole("textbox", { name: "Name" });

async function chooseProject(
	dialog: ReturnType<typeof within>,
	option: string,
) {
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));
	await userEvent.click(await screen.findByRole("option", { name: option }));
}

const pathOf = (router: { history: { location: { pathname: string } } }) =>
	decodeURIComponent(router.history.location.pathname);

test("opening shows the next free Network number, the project updated last, and a year of hourly steps", async () => {
	// Arrange
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));

	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(nameOf(dialog)).toHaveValue("Network 4");
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"vn",
	);
	expect(dialog.getByRole("button", { name: "Define" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(dialog.getByRole("status")).toHaveTextContent(
		"8,760 steps · 2027-01-01 00:00 to 2027-12-31 23:00",
	);
	expect(dialog.getByRole("button", { name: "Create network" })).toBeEnabled();
});

test("the name is selected, so typing replaces it", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await userEvent.keyboard("Zonal");

	// Assert
	expect(nameOf(dialog)).toHaveValue("Zonal");
});

test("Create sends the network, opens its Overview with no toast, and refreshes Home's lists", async () => {
	// Arrange
	let sent: { project: string; data: NetworkCreate } | undefined;
	let projectReads = 0;
	let networkReads = 0;
	server.use(
		listProjects(PROJECTS, () => {
			projectReads += 1;
		}),
		listNetworksOf(),
		listAllNetworks(() => {
			networkReads += 1;
		}),
		getCreateNetworkMockHandler(async ({ params, request }) => {
			sent = { project: String(params.project), data: await request.json() };
			return getGetNetworkResponseMock({
				project: String(params.project),
				name: sent.data.name,
			});
		}),
	);
	const { dialog, router } = await openDialog();
	const projectsBefore = projectReads;
	const networksBefore = networkReads;
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal 2030");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/vn/networks/Zonal 2030"),
	);
	expect(sent).toEqual({
		project: "vn",
		data: {
			name: "Zonal 2030",
			framework: "pypsa",
			timesteps: expect.any(Array),
		},
	});
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	expect(screen.queryByRole("button", { name: "Close toast" })).toBeNull();
	await waitFor(() => expect(projectReads).toBeGreaterThan(projectsBefore));
	expect(networkReads).toBeGreaterThan(networksBefore);
});

test("a created network's page opens while the read of that network is still in flight", async () => {
	// Arrange
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => release());
	server.use(
		getCreateNetworkMockHandler(async ({ params, request }) => {
			const data = (await request.json()) as NetworkCreate;
			return getGetNetworkResponseMock({
				project: String(params.project),
				name: data.name,
			});
		}),
		getGetNetworkMockHandler(async ({ params }) => {
			const name = String(params.name);
			if (name === "Zonal 2030") await held;
			return getGetNetworkResponseMock({
				project: String(params.project),
				name,
			});
		}),
	);
	const { dialog, router } = await openDialog();
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal 2030");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("heading", { level: 1, name: "Zonal 2030" }),
		).toBeVisible(),
	);
	expect(pathOf(router)).toBe("/projects/vn/networks/Zonal 2030");
	release();
});

test("a refused read of the project's networks shows the error and keeps Create disabled", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(() => {
			throw problem(403, "forbidden", "You cannot read this project.");
		}),
	);

	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"You cannot read this project.",
	);
	expect(nameOf(dialog)).toHaveValue("");
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("changing the project does not select the name again", async () => {
	// Arrange
	const select = vi.spyOn(HTMLInputElement.prototype, "select");
	const { dialog } = await openDialog();
	select.mockClear();

	// Act
	await chooseProject(dialog, "gb");

	// Assert
	await waitFor(() => expect(nameOf(dialog)).toHaveValue("Network 1"));
	expect(select).not.toHaveBeenCalled();
	select.mockRestore();
});

test("the networks read of a project made on Create is cancelled before the dialog closes", async () => {
	// Arrange
	server.use(
		listProjects([]),
		getCreateProjectMockHandler(async ({ request }) =>
			getGetProjectResponseMock({ name: (await request.json()).name }),
		),
		getCreateNetworkMockHandler(async ({ params, request }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: (await request.json()).name,
			}),
		),
	);
	const { dialog, router, queryClient } = await openDialog();
	const cancel = vi.spyOn(queryClient, "cancelQueries");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/Project 1/networks/Network 1"),
	);
	expect(cancel).toHaveBeenCalledWith({
		queryKey: getListNetworksQueryKey("Project 1"),
	});
});

test("a description is added from the link and sent trimmed", async () => {
	// Arrange
	let sent: NetworkCreate | undefined;
	server.use(
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetNetworkResponseMock({ project: "vn", name: sent.name });
		}),
	);
	const { dialog, router } = await openDialog();
	expect(
		dialog.queryByRole("textbox", { name: "Description (optional)" }),
	).toBeNull();
	await userEvent.click(
		dialog.getByRole("button", { name: "Add description" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description (optional)" }),
		" Coal exit ",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent?.description).toBe("Coal exit");
});

test("Create sends the time axis it opens on as simplified ISO labels", async () => {
	// Arrange
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
	let sent: NetworkCreate | undefined;
	server.use(
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetNetworkResponseMock({ project: "vn", name: sent.name });
		}),
	);
	const { dialog, router } = await openDialog();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent?.timesteps).toHaveLength(8760);
	expect(sent?.timesteps?.[0]).toBe("2027-01-01 00:00");
	expect(sent?.timesteps?.at(-1)).toBe("2027-12-31 23:00");
});

test("None sends no time axis", async () => {
	// Arrange
	let sent: NetworkCreate | undefined;
	server.use(
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetNetworkResponseMock({ project: "vn", name: sent.name });
		}),
	);
	const { dialog, router } = await openDialog();
	await userEvent.click(dialog.getByRole("button", { name: "None" }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent).toBeDefined();
	expect(sent?.timesteps).toBeUndefined();
});

test("Upload CSV sends the file's labels as the time axis", async () => {
	// Arrange
	let sent: NetworkCreate | undefined;
	server.use(
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetNetworkResponseMock({ project: "vn", name: sent.name });
		}),
	);
	const { dialog, router } = await openDialog();
	await userEvent.click(dialog.getByRole("button", { name: "Upload CSV" }));
	await userEvent.upload(
		dialog.getByLabelText("Timestep labels file", { selector: "input" }),
		new File(["timestep\nt1\nt2\nt3\n"], "labels.csv", { type: "text/csv" }),
	);
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Create network" }),
		).toBeEnabled(),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent?.timesteps).toEqual(["t1", "t2", "t3"]);
});

test("a repeated label in the CSV keeps Create disabled", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await userEvent.click(dialog.getByRole("button", { name: "Upload CSV" }));

	// Act
	await userEvent.upload(
		dialog.getByLabelText("Timestep labels file", { selector: "input" }),
		new File(["step\nt1\nt2\nt1\n"], "dup.csv", { type: "text/csv" }),
	);

	// Assert
	expect(
		await dialog.findByText("Row 4 repeats t1 from row 2."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("an invalid time axis keeps Create disabled", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await userEvent.clear(dialog.getByRole("textbox", { name: "Length" }));

	// Assert
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("with no project, Project 1 is created and holds the network", async () => {
	// Arrange
	const calls: string[] = [];
	let projectSent: ProjectCreate | undefined;
	server.use(
		listProjects([]),
		getCreateProjectMockHandler(async ({ request }) => {
			projectSent = await request.json();
			calls.push("project");
			return getGetProjectResponseMock({ name: projectSent.name });
		}),
		getCreateNetworkMockHandler(async ({ params, request }) => {
			const data = await request.json();
			calls.push(`network in ${String(params.project)}`);
			return getGetNetworkResponseMock({
				project: String(params.project),
				name: data.name,
			});
		}),
	);
	const { dialog, router } = await openDialog();
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"New project",
	);
	expect(dialog.getByRole("textbox", { name: "Project name" })).toHaveValue(
		"Project 1",
	);
	expect(nameOf(dialog)).toHaveValue("Network 1");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/Project 1/networks/Network 1"),
	);
	expect(calls).toEqual(["project", "network in Project 1"]);
	expect(projectSent?.name).toBe("Project 1");
});

test("a retry after the network failed reuses the project it created", async () => {
	// Arrange
	const track = startUserpilot();
	const created: string[] = [];
	const networkPosts: string[] = [];
	let fail = true;
	server.use(
		listProjects([]),
		getCreateProjectMockHandler(async ({ request }) => {
			const data = await request.json();
			created.push(data.name);
			return getGetProjectResponseMock({ name: data.name });
		}),
		getCreateNetworkMockHandler(async ({ params, request }) => {
			const data = await request.json();
			networkPosts.push(String(params.project));
			if (fail) throw problem(500, "internal", "The warehouse is down.");
			return getGetNetworkResponseMock({
				project: String(params.project),
				name: data.name,
			});
		}),
	);
	const { dialog, router } = await openDialog();
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The warehouse is down.",
	);
	expect(track.mock.calls).toEqual([
		["project_created", { source: "new_network" }],
	]);
	fail = false;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/Project 1/networks/Network 1"),
	);
	expect(created).toEqual(["Project 1"]);
	expect(networkPosts).toEqual(["Project 1", "Project 1"]);
	expect(
		track.mock.calls.filter(([event]) => event === "project_created"),
	).toHaveLength(1);
});

test("a name already in the project shows under Name as it is typed, and Create stays disabled", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}NETWORK 1");

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A network of that name is already in this project.",
	);
	expect(nameOf(dialog)).toBeInvalid();
	expect(nameOf(dialog)).toHaveAccessibleDescription(
		"A network of that name is already in this project.",
	);
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("a name the API would refuse shows under Name as it is typed", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}a/b");

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A name cannot contain /, ? or #",
	);
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("a blank name disables Create without a message", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await userEvent.clear(nameOf(dialog));

	// Assert
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
	expect(dialog.queryByRole("alert")).toBeNull();
});

test("a 409 on Create shows under Name and keeps what was typed", async () => {
	// Arrange
	server.use(
		getCreateNetworkMockHandler(() => {
			throw problem(409, "network-exists", "taken");
		}),
	);
	const { dialog, router } = await openDialog();
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal");
	await userEvent.click(
		dialog.getByRole("button", { name: "Add description" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description (optional)" }),
		"x",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A network of that name is already in this project.",
	);
	expect(nameOf(dialog)).toBeInvalid();
	expect(nameOf(dialog)).toHaveValue("Zonal");
	expect(
		dialog.getByRole("textbox", { name: "Description (optional)" }),
	).toHaveValue("x");
	expect(router.history.location.pathname).toBe("/");
});

test("a 409 the listing does not show stays on Name across a tab change", async () => {
	// Arrange
	server.use(
		getCreateNetworkMockHandler(() => {
			throw problem(409, "network-exists", "taken");
		}),
	);
	const { dialog } = await openDialog();
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal");
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));
	await dialog.findByRole("alert");

	// Act
	await switchTab(dialog, "Import file");
	await switchTab(dialog, "Blank");

	// Assert
	expect(nameOf(dialog)).toHaveValue("Zonal");
	expect(nameOf(dialog)).toBeInvalid();
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("a name edited while Create waits is kept when the 409 arrives, with the refusal shown", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getCreateNetworkMockHandler(async () => {
			await answered;
			throw problem(409, "network-exists", "taken");
		}),
	);
	const { dialog } = await openDialog();
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal");
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Act
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal 2");
	answer();

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Create network" }),
		).toBeEnabled(),
	);
	expect(nameOf(dialog)).toHaveValue("Zonal 2");
	expect(nameOf(dialog)).toBeValid();
	expect(dialog.getByRole("alert")).toHaveTextContent("taken");
});

test("a 409 on Create refreshes the lists", async () => {
	// Arrange
	let projectReads = 0;
	server.use(
		listProjects(PROJECTS, () => {
			projectReads += 1;
		}),
		getCreateNetworkMockHandler(() => {
			throw problem(409, "network-exists", "taken");
		}),
	);
	const { dialog } = await openDialog();
	const before = projectReads;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await dialog.findByRole("alert");
	await waitFor(() => expect(projectReads).toBeGreaterThan(before));
});

test("a 409 in one project does not block the same name in another", async () => {
	// Arrange
	server.use(
		getCreateNetworkMockHandler(({ params }) => {
			if (params.project === "vn")
				throw problem(409, "network-exists", "taken");
			return getGetNetworkResponseMock({ project: String(params.project) });
		}),
	);
	const { dialog } = await openDialog();
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal");
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));
	expect(await dialog.findByRole("alert")).toBeVisible();

	// Act
	await chooseProject(dialog, "gb");

	// Assert
	expect(dialog.queryByRole("alert")).toBeNull();
	expect(dialog.getByRole("button", { name: "Create network" })).toBeEnabled();
});

test("another refusal shows the server's detail and keeps the dialog open", async () => {
	// Arrange
	server.use(
		getCreateNetworkMockHandler(() => {
			throw problem(422, "invalid-timesteps", "Timesteps must be distinct.");
		}),
	);
	const { dialog } = await openDialog();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Timesteps must be distinct.",
	);
	expect(nameOf(dialog)).toBeValid();
});

test("the name follows the project until it is edited", async () => {
	// Arrange
	const { dialog } = await openDialog();
	expect(nameOf(dialog)).toHaveValue("Network 4");

	// Act
	await chooseProject(dialog, "gb");

	// Assert
	await waitFor(() => expect(nameOf(dialog)).toHaveValue("Network 1"));

	// Act
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Mine");
	await chooseProject(dialog, "vn");

	// Assert
	expect(nameOf(dialog)).toHaveValue("Mine");
});

test("a typed name taken in the newly chosen project is flagged", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await chooseProject(dialog, "gb");
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Network 2b");
	expect(dialog.queryByRole("alert")).toBeNull();

	// Act
	await chooseProject(dialog, "vn");

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A network of that name is already in this project.",
	);
});

test("the project list offers New project last", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));

	// Assert
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual([
		"vn",
		"gb",
		"New project",
	]);
});

function listProjectsPaged(count: number) {
	return getListProjectsMockHandler(({ request }) => {
		const params = new URL(request.url).searchParams;
		const limit = Number(params.get("limit"));
		const offset = Number(params.get("offset") ?? 0);
		const items = Array.from({ length: count }, (_, i) =>
			getGetProjectResponseMock({
				name: `p${i + 1}`,
				network_count: 1,
				last_updated_at: minutesAgo(i + 1),
			}),
		).slice(offset, offset + limit);
		return { items, total: count, limit, offset };
	});
}

test("a project beyond the first page of 200 can be chosen", async () => {
	// Arrange
	server.use(listProjectsPaged(250));
	const { dialog } = await openDialog();
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));

	// Act
	await userEvent.click(await screen.findByRole("option", { name: "p250" }));

	// Assert
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"p250",
	);
});

test("a new project's name is checked against projects beyond the first page", async () => {
	// Arrange
	server.use(listProjectsPaged(250));
	const { dialog } = await openDialog();
	await chooseProject(dialog, "New project");

	// Act
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Project name" }),
		"{Control>}a{/Control}p250",
	);

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A project of that name already exists.",
	);
});

test("choosing New project offers the next free Project number, checked as typed", async () => {
	// Arrange
	server.use(
		listProjects([
			{ name: "Project 1", updatedMinutesAgo: 5 },
			{ name: "project 2", updatedMinutesAgo: 9 },
		]),
	);
	const { dialog } = await openDialog();

	// Act
	await chooseProject(dialog, "New project");

	// Assert
	const projectName = dialog.getByRole("textbox", { name: "Project name" });
	expect(projectName).toHaveValue("Project 3");

	// Act
	await userEvent.type(projectName, "{Control>}a{/Control}PROJECT 1");

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A project of that name already exists.",
	);
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("a project name taken on Create shows under Project name", async () => {
	// Arrange
	server.use(
		listProjects([]),
		getCreateProjectMockHandler(() => {
			throw problem(409, "project-exists", "taken");
		}),
	);
	const { dialog } = await openDialog();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A project of that name already exists.",
	);
	expect(dialog.getByRole("textbox", { name: "Project name" })).toBeInvalid();
});

test("Framework shows only when two are installed, preselecting pypsa", async () => {
	// Arrange
	server.use(frameworks("calliope", "pypsa"));
	let sent: NetworkCreate | undefined;
	server.use(
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetNetworkResponseMock({ project: "vn", name: sent.name });
		}),
	);

	// Act
	const { dialog, router } = await openDialog();

	// Assert
	expect(dialog.getByRole("combobox", { name: "Framework" })).toHaveTextContent(
		"pypsa",
	);
	await userEvent.click(dialog.getByRole("combobox", { name: "Framework" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "calliope" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));
	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent?.framework).toBe("calliope");
});

test("with one framework there is no Framework field, and it is still sent", async () => {
	// Arrange
	server.use(frameworks("calliope"));
	let sent: NetworkCreate | undefined;
	server.use(
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetNetworkResponseMock({ project: "vn", name: sent.name });
		}),
	);
	const { dialog, router } = await openDialog();

	// Assert
	expect(dialog.queryByRole("combobox", { name: "Framework" })).toBeNull();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent?.framework).toBe("calliope");
});

test("Project is disabled while the projects load", async () => {
	// Arrange
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListProjectsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("limit") === "200")
				await released;
			return projectsPage(PROJECTS);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", { name: "New network" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);

	// Assert
	expect(dialog.getByRole("combobox", { name: "Project" })).toBeDisabled();
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toBeEnabled(),
	);
});

test("while Create is in flight the dialog stays open and one request is sent", async () => {
	// Arrange
	let posts = 0;
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getCreateNetworkMockHandler(async ({ params, request }) => {
			posts += 1;
			await released;
			const data = await request.json();
			return getGetNetworkResponseMock({
				project: String(params.project),
				name: data.name,
			});
		}),
	);
	const { dialog, router } = await openDialog();
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));
	await waitFor(() => expect(posts).toBe(1));

	// Act
	await userEvent.type(nameOf(dialog), "{Enter}");
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
	expect(screen.getByRole("dialog", { name: "New network" })).toBeVisible();
	release();
	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(posts).toBe(1);
});

test("Cancel discards what was typed, so the dialog opens fresh", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal");
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "New network" }));

	// Assert
	const reopened = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await waitFor(() => expect(nameOf(reopened)).toHaveValue("Network 4"));
});

test("the Blank network menu item opens the dialog", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", {
			name: "More ways to create a network",
		}),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Blank network" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New network" }),
	).toBeVisible();
});

test("on a first visit the Blank network card opens the dialog", async () => {
	// Arrange
	server.use(getListProjectsMockHandler(empty));
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Blank network" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Project name" })).toHaveValue(
			"Project 1",
		),
	);
});

test("opened with a project, the dialog preselects it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });

	// Act
	act(() => useNewNetwork.getState().open("blank", "gb"));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
			"gb",
		),
	);
});

const fileInput = () => {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (!input) throw new Error("No file input");
	return input;
};

const tab = (dialog: ReturnType<typeof within>, name: string) =>
	dialog.getByRole("tab", { name });

// The panel left behind hides once its exit transition ends.
async function switchTab(dialog: ReturnType<typeof within>, name: string) {
	await userEvent.click(tab(dialog, name));
	await waitFor(() => expect(dialog.getAllByRole("tabpanel")).toHaveLength(1));
}

test("the dialog opens on Blank, with Import file and Copy existing beside it", async () => {
	// Act
	const { dialog } = await openDialog();

	// Assert
	expect(dialog.getAllByRole("tab").map((item) => item.textContent)).toEqual([
		"Blank",
		"Import file",
		"Copy existing",
	]);
	expect(tab(dialog, "Blank")).toHaveAttribute("aria-selected", "true");
	expect(dialog.getByRole("button", { name: "Create network" })).toBeVisible();
});

test("switching tabs keeps the typed name, description and project", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal");
	await userEvent.click(
		dialog.getByRole("button", { name: "Add description" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description (optional)" }),
		"For the review",
	);
	await chooseProject(dialog, "gb");

	// Act
	await switchTab(dialog, "Import file");

	// Assert
	expect(nameOf(dialog)).toHaveValue("Zonal");
	expect(
		dialog.getByRole("textbox", { name: "Description (optional)" }),
	).toHaveValue("For the review");
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"gb",
	);
	expect(dialog.getByRole("button", { name: "Import network" })).toBeDisabled();
});

test("the suggested name follows the tab until it is edited", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await waitFor(() => expect(nameOf(dialog)).toHaveValue("Network 4"));
	await switchTab(dialog, "Import file");
	expect(nameOf(dialog)).toHaveValue("Network 4");

	// Act
	await userEvent.upload(fileInput(), new File(["netcdf"], "scigrid-de.nc"));

	// Assert
	await waitFor(() => expect(nameOf(dialog)).toHaveValue("scigrid-de"));
	await switchTab(dialog, "Blank");
	await waitFor(() => expect(nameOf(dialog)).toHaveValue("Network 4"));
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal");
	await switchTab(dialog, "Import file");
	await waitFor(() => expect(nameOf(dialog)).toHaveValue("Zonal"));
});

test("a chosen file and the time axis survive switching away and back", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await userEvent.click(dialog.getByRole("button", { name: "None" }));
	await switchTab(dialog, "Import file");
	await userEvent.upload(fileInput(), new File(["netcdf"], "scigrid-de.nc"));

	// Act
	await switchTab(dialog, "Blank");
	const none = dialog.getByRole("button", { name: "None" });
	await switchTab(dialog, "Import file");

	// Assert
	expect(none).toHaveAttribute("aria-pressed", "true");
	await waitFor(() => expect(none).not.toBeVisible());
	expect(dialog.getByText("scigrid-de.nc")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Replace" })).toBeVisible();
});

test("a refusal is cleared when the tab changes", async () => {
	// Arrange
	server.use(
		getCreateNetworkMockHandler(() => {
			throw problem(422, "invalid-timesteps", "Timesteps must be distinct.");
		}),
	);
	const { dialog } = await openDialog();
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));
	await dialog.findByRole("alert");

	// Act
	await switchTab(dialog, "Import file");
	await switchTab(dialog, "Blank");

	// Assert
	expect(dialog.queryByRole("alert")).toBeNull();
});

test("each menu item opens its tab, and the main button opens the tab used last", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", {
			name: "More ways to create a network",
		}),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import a network…" }),
	);
	const first = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(tab(first, "Import file")).toHaveAttribute("aria-selected", "true");
	await userEvent.click(first.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "New network" }));

	// Assert
	const reopened = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(tab(reopened, "Import file")).toHaveAttribute("aria-selected", "true");
});

test("where there is nothing to copy, the main button opens Blank rather than a Copy tab used last", async () => {
	// Arrange
	useNewNetwork.setState({ tab: "copy" });
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "New network" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(tab(dialog, "Blank")).toHaveAttribute("aria-selected", "true");
});

test("the arrow keys move between the tabs", async () => {
	// Arrange
	const { dialog } = await openDialog();
	tab(dialog, "Blank").focus();

	// Act
	await userEvent.keyboard("{ArrowRight}");

	// Assert
	expect(tab(dialog, "Import file")).toHaveFocus();
});

test("opening on Blank puts focus in Name", async () => {
	// Act
	const { dialog } = await openDialog();

	// Assert
	await waitFor(() => expect(nameOf(dialog)).toHaveFocus());
});

test("creating a blank network sends network_created with its framework", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		frameworks("calliope"),
		getCreateNetworkMockHandler(async ({ params, request }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: (await request.json()).name,
				framework: "Calliope",
			}),
		),
	);
	const { dialog } = await openDialog();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	expect(track).toHaveBeenCalledWith("network_created", {
		framework: "calliope",
		source: "blank",
	});
});

test("a refused blank network sends no network_created", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getCreateNetworkMockHandler(() => {
			throw problem(500, "server-error", "Could not.");
		}),
	);
	const { dialog } = await openDialog();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await dialog.findByRole("alert");
	expect(track).not.toHaveBeenCalled();
});

test("a network made into a new project sends project_created from new_network once", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		listProjects([]),
		getCreateProjectMockHandler(async ({ request }) =>
			getGetProjectResponseMock({ name: (await request.json()).name }),
		),
		getCreateNetworkMockHandler(async ({ params, request }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: (await request.json()).name,
				framework: "PyPSA",
			}),
		),
	);
	const { dialog } = await openDialog();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("network_created", {
			framework: "pypsa",
			source: "blank",
		}),
	);
	expect(track.mock.calls.filter(([e]) => e === "project_created")).toEqual([
		["project_created", { source: "new_network" }],
	]);
});
