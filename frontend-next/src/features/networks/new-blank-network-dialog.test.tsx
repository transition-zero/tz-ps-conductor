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
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useNewNetwork } from "@/features/networks/use-new-network";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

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
		await screen.findByRole("dialog", { name: "New blank network" }),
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

test("opening shows the next free Network number, the project updated last, and no time axis", async () => {
	const { dialog } = await openDialog();

	expect(nameOf(dialog)).toHaveValue("Network 4");
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"vn",
	);
	expect(dialog.getByRole("button", { name: "None" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(dialog.getByRole("button", { name: "Create network" })).toBeEnabled();
});

test("the name is selected, so typing replaces it", async () => {
	const { dialog } = await openDialog();

	await userEvent.keyboard("Zonal");

	expect(nameOf(dialog)).toHaveValue("Zonal");
});

test("Create sends the network, opens its Overview with no toast, and refreshes Home's lists", async () => {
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

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/vn/networks/Zonal 2030"),
	);
	expect(sent).toEqual({
		project: "vn",
		data: { name: "Zonal 2030", framework: "pypsa" },
	});
	expect(
		screen.queryByRole("dialog", { name: "New blank network" }),
	).toBeNull();
	expect(screen.queryByRole("status")).toBeNull();
	await waitFor(() => expect(projectReads).toBeGreaterThan(projectsBefore));
	expect(networkReads).toBeGreaterThan(networksBefore);
});

test("a refused read of the project's networks shows the error and keeps Create disabled", async () => {
	server.use(
		getListNetworksMockHandler(() => {
			throw problem(403, "forbidden", "You cannot read this project.");
		}),
	);

	const { dialog } = await openDialog();

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"You cannot read this project.",
	);
	expect(nameOf(dialog)).toHaveValue("");
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("changing the project does not select the name again", async () => {
	const select = vi.spyOn(HTMLInputElement.prototype, "select");
	const { dialog } = await openDialog();
	select.mockClear();

	await chooseProject(dialog, "gb");

	await waitFor(() => expect(nameOf(dialog)).toHaveValue("Network 1"));
	expect(select).not.toHaveBeenCalled();
	select.mockRestore();
});

test("the networks read of a project made on Create is cancelled before the dialog closes", async () => {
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

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/Project 1/networks/Network 1"),
	);
	expect(cancel).toHaveBeenCalledWith({
		queryKey: getListNetworksQueryKey("Project 1"),
	});
});

test("a description is added from the link and sent trimmed", async () => {
	let sent: NetworkCreate | undefined;
	server.use(
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetNetworkResponseMock({ project: "vn", name: sent.name });
		}),
	);
	const { dialog, router } = await openDialog();
	expect(dialog.queryByRole("textbox", { name: "Description" })).toBeNull();
	await userEvent.click(
		dialog.getByRole("button", { name: "Add description" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description" }),
		" Coal exit ",
	);

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent?.description).toBe("Coal exit");
});

test("Define sends the time axis as simplified ISO labels", async () => {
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
	await userEvent.click(dialog.getByRole("button", { name: "Define" }));

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent?.timesteps).toHaveLength(8760);
	expect(sent?.timesteps?.[0]).toBe("2027-01-01 00:00");
	expect(sent?.timesteps?.at(-1)).toBe("2027-12-31 23:00");
});

test("Upload CSV sends the file's labels as the time axis", async () => {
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

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent?.timesteps).toEqual(["t1", "t2", "t3"]);
});

test("a repeated label in the CSV keeps Create disabled", async () => {
	const { dialog } = await openDialog();
	await userEvent.click(dialog.getByRole("button", { name: "Upload CSV" }));

	await userEvent.upload(
		dialog.getByLabelText("Timestep labels file", { selector: "input" }),
		new File(["step\nt1\nt2\nt1\n"], "dup.csv", { type: "text/csv" }),
	);

	expect(
		await dialog.findByText("Row 4 repeats t1 from row 2."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("an invalid time axis keeps Create disabled", async () => {
	const { dialog } = await openDialog();
	await userEvent.click(dialog.getByRole("button", { name: "Define" }));

	await userEvent.clear(dialog.getByRole("textbox", { name: "Length" }));

	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("with no project, Project 1 is created and holds the network", async () => {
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

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/Project 1/networks/Network 1"),
	);
	expect(calls).toEqual(["project", "network in Project 1"]);
	expect(projectSent?.name).toBe("Project 1");
});

test("a retry after the network failed reuses the project it created", async () => {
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
	fail = false;

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/Project 1/networks/Network 1"),
	);
	expect(created).toEqual(["Project 1"]);
	expect(networkPosts).toEqual(["Project 1", "Project 1"]);
});

test("a name already in the project shows under Name as it is typed, and Create stays disabled", async () => {
	const { dialog } = await openDialog();

	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}NETWORK 1");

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
	const { dialog } = await openDialog();

	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}a/b");

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A name cannot contain /, ? or #",
	);
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("a blank name disables Create without a message", async () => {
	const { dialog } = await openDialog();

	await userEvent.clear(nameOf(dialog));

	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
	expect(dialog.queryByRole("alert")).toBeNull();
});

test("a 409 on Create shows under Name and keeps what was typed", async () => {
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
		dialog.getByRole("textbox", { name: "Description" }),
		"x",
	);

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A network of that name is already in this project.",
	);
	expect(nameOf(dialog)).toBeInvalid();
	expect(nameOf(dialog)).toHaveValue("Zonal");
	expect(dialog.getByRole("textbox", { name: "Description" })).toHaveValue("x");
	expect(router.history.location.pathname).toBe("/");
});

test("a 409 on Create refreshes the lists", async () => {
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

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	await dialog.findByRole("alert");
	await waitFor(() => expect(projectReads).toBeGreaterThan(before));
});

test("a 409 in one project does not block the same name in another", async () => {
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

	await chooseProject(dialog, "gb");

	expect(dialog.queryByRole("alert")).toBeNull();
	expect(dialog.getByRole("button", { name: "Create network" })).toBeEnabled();
});

test("another refusal shows the server's detail and keeps the dialog open", async () => {
	server.use(
		getCreateNetworkMockHandler(() => {
			throw problem(422, "invalid-timesteps", "Timesteps must be distinct.");
		}),
	);
	const { dialog } = await openDialog();

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Timesteps must be distinct.",
	);
	expect(nameOf(dialog)).toBeValid();
});

test("the name follows the project until it is edited", async () => {
	const { dialog } = await openDialog();
	expect(nameOf(dialog)).toHaveValue("Network 4");

	await chooseProject(dialog, "gb");

	await waitFor(() => expect(nameOf(dialog)).toHaveValue("Network 1"));

	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Mine");
	await chooseProject(dialog, "vn");

	expect(nameOf(dialog)).toHaveValue("Mine");
});

test("a typed name taken in the newly chosen project is flagged", async () => {
	const { dialog } = await openDialog();
	await chooseProject(dialog, "gb");
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Network 2b");
	expect(dialog.queryByRole("alert")).toBeNull();

	await chooseProject(dialog, "vn");

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A network of that name is already in this project.",
	);
});

test("the project list offers New project last", async () => {
	const { dialog } = await openDialog();

	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));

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
	server.use(listProjectsPaged(250));
	const { dialog } = await openDialog();
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));

	await userEvent.click(await screen.findByRole("option", { name: "p250" }));

	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"p250",
	);
});

test("a new project's name is checked against projects beyond the first page", async () => {
	server.use(listProjectsPaged(250));
	const { dialog } = await openDialog();
	await chooseProject(dialog, "New project");

	await userEvent.type(
		dialog.getByRole("textbox", { name: "Project name" }),
		"{Control>}a{/Control}p250",
	);

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A project of that name already exists.",
	);
});

test("choosing New project offers the next free Project number, checked as typed", async () => {
	server.use(
		listProjects([
			{ name: "Project 1", updatedMinutesAgo: 5 },
			{ name: "project 2", updatedMinutesAgo: 9 },
		]),
	);
	const { dialog } = await openDialog();

	await chooseProject(dialog, "New project");

	const projectName = dialog.getByRole("textbox", { name: "Project name" });
	expect(projectName).toHaveValue("Project 3");

	await userEvent.type(projectName, "{Control>}a{/Control}PROJECT 1");

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A project of that name already exists.",
	);
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("a project name taken on Create shows under Project name", async () => {
	server.use(
		listProjects([]),
		getCreateProjectMockHandler(() => {
			throw problem(409, "project-exists", "taken");
		}),
	);
	const { dialog } = await openDialog();

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A project of that name already exists.",
	);
	expect(dialog.getByRole("textbox", { name: "Project name" })).toBeInvalid();
});

test("Framework shows only when two are installed, preselecting pypsa", async () => {
	server.use(frameworks("calliope", "pypsa"));
	let sent: NetworkCreate | undefined;
	server.use(
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetNetworkResponseMock({ project: "vn", name: sent.name });
		}),
	);

	const { dialog, router } = await openDialog();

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
	server.use(frameworks("calliope"));
	let sent: NetworkCreate | undefined;
	server.use(
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetNetworkResponseMock({ project: "vn", name: sent.name });
		}),
	);
	const { dialog, router } = await openDialog();

	expect(dialog.queryByRole("combobox", { name: "Framework" })).toBeNull();

	await userEvent.click(dialog.getByRole("button", { name: "Create network" }));

	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(sent?.framework).toBe("calliope");
});

test("Project is disabled while the projects load", async () => {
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
		await screen.findByRole("dialog", { name: "New blank network" }),
	);

	expect(dialog.getByRole("combobox", { name: "Project" })).toBeDisabled();
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();

	release();

	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toBeEnabled(),
	);
});

test("while Create is in flight the dialog stays open and one request is sent", async () => {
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

	await userEvent.type(nameOf(dialog), "{Enter}");
	await userEvent.keyboard("{Escape}");

	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
	expect(
		screen.getByRole("dialog", { name: "New blank network" }),
	).toBeVisible();
	release();
	await waitFor(() =>
		expect(pathOf(router)).toContain("/projects/vn/networks/"),
	);
	expect(posts).toBe(1);
});

test("Cancel discards what was typed, so the dialog opens fresh", async () => {
	const { dialog } = await openDialog();
	await userEvent.type(nameOf(dialog), "{Control>}a{/Control}Zonal");
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "New blank network" }),
		).toBeNull(),
	);

	await userEvent.click(screen.getByRole("button", { name: "New network" }));

	const reopened = within(
		await screen.findByRole("dialog", { name: "New blank network" }),
	);
	await waitFor(() => expect(nameOf(reopened)).toHaveValue("Network 4"));
});

test("the Blank network menu item opens the dialog", async () => {
	await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", { name: "More ways to make a network" }),
	);

	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Blank network" }),
	);

	expect(
		await screen.findByRole("dialog", { name: "New blank network" }),
	).toBeVisible();
});

test("on a first visit the Blank network card opens the dialog", async () => {
	server.use(getListProjectsMockHandler(empty));
	await renderWithRouter({ initialLocation: "/" });

	await userEvent.click(
		await screen.findByRole("button", { name: "Blank network" }),
	);

	const dialog = within(
		await screen.findByRole("dialog", { name: "New blank network" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Project name" })).toHaveValue(
			"Project 1",
		),
	);
});

test("opened with a project, the dialog preselects it", async () => {
	await renderWithRouter({ initialLocation: "/" });

	act(() => useNewNetwork.getState().open("blank", "gb"));

	const dialog = within(
		await screen.findByRole("dialog", { name: "New blank network" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
			"gb",
		),
	);
});
