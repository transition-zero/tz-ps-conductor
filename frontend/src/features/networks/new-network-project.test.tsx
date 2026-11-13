import { File as NodeFile } from "node:buffer";
import {
	getGetNetworkMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	network,
	networkImport,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

interface Posted {
	projects: unknown[];
	networks: { project: string; body: unknown }[];
	imports: { project: string; name: string | null }[];
}

// Records each create; `networkStatus` answers the network create, 201 or a refusal.
function arrange({
	projects = [project("_unassigned"), project("New project 1")],
	unassigned = [] as ReturnType<typeof network>[],
	networkStatus = 201,
}: {
	projects?: ReturnType<typeof project>[];
	unassigned?: ReturnType<typeof network>[];
	networkStatus?: number;
} = {}): Posted {
	const posted: Posted = { projects: [], networks: [], imports: [] };
	server.use(
		getListProjectsMockHandler(projectPage(projects)),
		http.get("*/projects/:project/networks", ({ params }) =>
			HttpResponse.json(
				networkPage(params.project === "_unassigned" ? unassigned : []),
			),
		),
		http.post("*/projects", async ({ request }) => {
			const body = (await request.json()) as { name: string };
			posted.projects.push(body);
			return HttpResponse.json(project(body.name), { status: 201 });
		}),
		http.post("*/projects/:project/networks", async ({ request, params }) => {
			const body = (await request.json()) as { name: string };
			posted.networks.push({ project: String(params.project), body });
			if (networkStatus !== 201) {
				return problemResponse(
					networkStatus,
					"network-exists",
					`A network named ${body.name} already exists.`,
				);
			}
			return HttpResponse.json(network(String(params.project), body.name), {
				status: 201,
			});
		}),
		http.post(
			"*/projects/:project/networks:import",
			async ({ request, params }) => {
				const query = new URL(request.url).searchParams;
				posted.imports.push({
					project: String(params.project),
					name: query.get("name"),
				});
				const name = query.get("name") ?? "";
				// Already ended, so the dialog lands with no polling.
				return HttpResponse.json(
					networkImport("i-1", {
						project: String(params.project),
						name,
						status: "succeeded",
						network: network(String(params.project), name),
					}),
					{ status: 202 },
				);
			},
		),
		getGetProjectMockHandler(({ params }) => project(String(params.project))),
		getGetNetworkMockHandler(({ params }) =>
			network(String(params.project), String(params.name)),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
	);
	return posted;
}

async function openFromProjects(button: "New network" | "Import network") {
	await renderWithRouter({ initialLocation: "/projects" });
	await userEvent.click(
		await within(screen.getByRole("banner")).findByRole("button", {
			name: button,
		}),
	);
	return screen.findByRole("dialog", { name: "New network" });
}

async function pickProject(dialog: HTMLElement, name: string) {
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name }));
}

async function typeInto(field: HTMLElement, text: string) {
	await userEvent.clear(field);
	await userEvent.type(field, text);
}

function ncFile(name = "example_3.nc") {
	return new NodeFile(["CDF\u0001"], name) as unknown as File;
}

test("New network on the Projects page starts on a new project with the next free name", async () => {
	// Arrange
	arrange();

	// Act
	const dialog = await openFromProjects("New network");

	// Assert
	expect(within(dialog).getByLabelText("Project")).toHaveTextContent(
		"New project",
	);
	expect(
		await within(dialog).findByLabelText("Project name"),
	).toHaveDisplayValue("New project 2");
	expect(within(dialog).getByLabelText("Name")).toHaveValue("New network 1");
});

test("New network with New project creates the project, then the network in it, and opens the network", async () => {
	// Arrange
	const posted = arrange();
	const dialog = await openFromProjects("New network");
	await typeInto(
		await within(dialog).findByLabelText("Project name"),
		"Iberia 2035",
	);
	await typeInto(within(dialog).getByLabelText("Name"), "scratch");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create network" }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "scratch" }),
	).toBeInTheDocument();
	expect(posted.projects).toEqual([{ name: "Iberia 2035" }]);
	expect(posted.networks).toEqual([
		{
			project: "Iberia 2035",
			body: { name: "scratch", framework: "PyPSA" },
		},
	]);
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("the Project field lists the projects, New project, and <No Project> last once it holds a network", async () => {
	// Arrange
	arrange({
		projects: [project("_unassigned"), project("Sandbox")],
		unassigned: [network("_unassigned", "loose")],
	});
	const dialog = await openFromProjects("New network");

	// Act
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await screen.findByRole("option", { name: "<No Project>" });

	// Assert
	expect(
		screen.getAllByRole("option").map((option) => option.textContent),
	).toEqual(["Sandbox", "<No Project>", "New project"]);
});

test("choosing <No Project> warns on the Project field", async () => {
	// Arrange
	arrange({
		projects: [project("_unassigned"), project("Sandbox")],
		unassigned: [network("_unassigned", "loose")],
	});
	const dialog = await openFromProjects("New network");

	// Act
	await pickProject(dialog, "<No Project>");

	// Assert
	expect(within(dialog).getByLabelText("Project")).toHaveAccessibleDescription(
		"The network will not be in a project.",
	);
	expect(
		within(dialog).queryByLabelText("Project name"),
	).not.toBeInTheDocument();
});

test("inside a project the Project field holds it, and another project chosen gets the network", async () => {
	// Arrange
	const posted = arrange({
		projects: [project("_unassigned"), project("Sandbox"), project("Iberia")],
	});
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	await userEvent.click(
		await within(screen.getByRole("banner")).findByRole("button", {
			name: "New network",
		}),
	);
	const dialog = await screen.findByRole("dialog", { name: "New network" });
	expect(within(dialog).getByLabelText("Project")).toHaveTextContent("Sandbox");

	// Act
	await pickProject(dialog, "Iberia");
	await typeInto(within(dialog).getByLabelText("Name"), "scratch{Enter}");

	// Assert
	expect(
		await screen.findByRole("heading", { name: "scratch" }),
	).toBeInTheDocument();
	expect(posted.projects).toEqual([]);
	expect(posted.networks).toEqual([
		{ project: "Iberia", body: { name: "scratch", framework: "PyPSA" } },
	]);
});

test("a taken project name is shown on the project name field and no network is sent", async () => {
	// Arrange
	const posted = arrange();
	server.use(
		http.post("*/projects", () =>
			problemResponse(
				409,
				"project-exists",
				"A project named Iberia 2035 already exists.",
			),
		),
	);
	const dialog = await openFromProjects("New network");

	// Act
	await typeInto(
		await within(dialog).findByLabelText("Project name"),
		"Iberia 2035{Enter}",
	);

	// Assert
	const field = within(dialog).getByLabelText("Project name");
	expect(
		await within(dialog).findByText(
			"A project named Iberia 2035 already exists.",
		),
	).toBeInTheDocument();
	expect(field).toHaveAttribute("aria-invalid", "true");
	expect(posted.networks).toEqual([]);
});

test("a refused network keeps the created project chosen, and a retry creates no second project", async () => {
	// Arrange
	const posted = arrange({ networkStatus: 409 });
	const dialog = await openFromProjects("New network");
	await typeInto(
		await within(dialog).findByLabelText("Project name"),
		"Iberia 2035",
	);
	await typeInto(within(dialog).getByLabelText("Name"), "scratch{Enter}");

	// Act
	expect(
		await within(dialog).findByText("A network named scratch already exists."),
	).toBeInTheDocument();

	// Assert
	expect(within(dialog).getByLabelText("Name")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(within(dialog).getByLabelText("Project")).toHaveTextContent(
		"Iberia 2035",
	);
	expect(
		within(dialog).queryByLabelText("Project name"),
	).not.toBeInTheDocument();

	// Act
	await typeInto(within(dialog).getByLabelText("Name"), "scratch 2{Enter}");
	await within(dialog).findByText("A network named scratch 2 already exists.");

	// Assert
	expect(posted.projects).toEqual([{ name: "Iberia 2035" }]);
	expect(posted.networks.map(({ project }) => project)).toEqual([
		"Iberia 2035",
		"Iberia 2035",
	]);
});

test("Import network on the Projects page opens on Load a network and imports into the new project", async () => {
	// Arrange
	const posted = arrange();
	const dialog = await openFromProjects("Import network");
	expect(
		within(dialog).getByRole("tab", { name: "Load a network" }),
	).toHaveAttribute("aria-selected", "true");
	await typeInto(
		await within(dialog).findByLabelText("Project name"),
		"Iberia 2035",
	);
	await userEvent.upload(
		within(dialog).getByLabelText("Network file", { selector: "input" }),
		ncFile(),
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Import network" }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "example_3" }),
	).toBeInTheDocument();
	expect(posted.projects).toEqual([{ name: "Iberia 2035" }]);
	expect(posted.imports).toEqual([
		{ project: "Iberia 2035", name: "example_3" },
	]);
});

test("a project name refused before it is sent holds nothing back once an existing project is chosen", async () => {
	// Arrange
	const posted = arrange({
		projects: [project("_unassigned"), project("Sandbox")],
	});
	const dialog = await openFromProjects("New network");
	await typeInto(
		await within(dialog).findByLabelText("Project name"),
		"sandbox",
	);
	await userEvent.tab();
	expect(
		within(dialog).getByText("A project named Sandbox already exists."),
	).toBeInTheDocument();

	// Act
	await pickProject(dialog, "Sandbox");
	await typeInto(within(dialog).getByLabelText("Name"), "scratch{Enter}");

	// Assert
	expect(
		await screen.findByRole("heading", { name: "scratch" }),
	).toBeInTheDocument();
	expect(posted.projects).toEqual([]);
	expect(posted.networks.map(({ project }) => project)).toEqual(["Sandbox"]);
});

test("Choose folder with New project holds the dialog open while the project is created, and sends it once", async () => {
	// Arrange
	const posted = arrange();
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.post("*/projects", async ({ request }) => {
			const body = (await request.json()) as { name: string };
			posted.projects.push(body);
			await held;
			return HttpResponse.json(project(body.name), { status: 201 });
		}),
	);
	const dialog = await openFromProjects("Import network");
	await within(dialog).findByLabelText("Project name");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Choose folder" }),
	);
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Choose folder" }),
	);
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
	expect(within(dialog).getByLabelText("Project")).toBeDisabled();
	expect(dialog).toBeInTheDocument();
	expect(posted.projects).toHaveLength(1);
	release();
	await waitFor(() => expect(dialog).not.toBeInTheDocument());
});

test("Choose folder with a taken project name shows the refusal on the field and sends nothing", async () => {
	// Arrange
	const posted = arrange({
		projects: [project("_unassigned"), project("Sandbox")],
	});
	const dialog = await openFromProjects("Import network");
	await typeInto(
		await within(dialog).findByLabelText("Project name"),
		"sandbox",
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Choose folder" }),
	);

	// Assert
	expect(
		await within(dialog).findByText("A project named Sandbox already exists."),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Project name")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(posted.projects).toEqual([]);
	expect(dialog).toBeInTheDocument();
});

test("a project created with its network sends project_created and network_created once each", async () => {
	// Arrange
	const track = startUserpilot();
	arrange();
	const dialog = await openFromProjects("New network");
	await typeInto(
		await within(dialog).findByLabelText("Project name"),
		"Iberia 2035",
	);
	await typeInto(within(dialog).getByLabelText("Name"), "scratch");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create network" }),
	);

	// Assert
	await screen.findByRole("heading", { name: "scratch" });
	expect(track.mock.calls).toEqual([
		["project_created"],
		["network_created", { framework: "pypsa" }],
	]);
});
