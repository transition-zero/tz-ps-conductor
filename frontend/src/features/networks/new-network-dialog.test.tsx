import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { getListNetworksQueryKey } from "#/sdk/generated/networks/networks";
import {
	getCreateNetworkMockHandler,
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { getListFrameworksMockHandler } from "#/sdk/generated/registry/registry.msw";
import {
	framework,
	frameworkPage,
	network,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import { openMenu } from "#/test/menu";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

// The name field opens holding a suggested name; a test types over it.
async function typeName(dialog: HTMLElement, text: string) {
	const field = within(dialog).getByLabelText("Name");
	await userEvent.clear(field);
	await userEvent.type(field, text);
}

async function openDialog(installed = [framework("PyPSA")]) {
	server.use(
		getListFrameworksMockHandler(frameworkPage(installed)),
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworkVersionsMockHandler({ items: [] }),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	await userEvent.click(
		(
			await screen.findAllByRole("button", { name: "New network" })
		)[0] as HTMLElement,
	);
	return screen.findByRole("dialog", { name: "New network" });
}

test("an unknown framework is shown on the framework field", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(networkPage([])),
		http.post("*/projects/:project/networks", () =>
			problemResponse(
				422,
				"unknown-framework",
				"No framework named 'Calliope'.",
			),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("No framework named 'Calliope'."),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Framework")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
});

test("a single installed framework is preselected", async () => {
	// Arrange
	server.use(getListNetworksMockHandler(networkPage([])));

	// Act
	const dialog = await openDialog();

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Framework")).toHaveTextContent(
			"PyPSA",
		),
	);
});

test("PyPSA is preselected among several installed frameworks", async () => {
	// Arrange
	server.use(getListNetworksMockHandler(networkPage([])));

	// Act
	const dialog = await openDialog([framework("Calliope"), framework("PyPSA")]);

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Framework")).toHaveTextContent(
			"PyPSA",
		),
	);
});

test("several installed frameworks without PyPSA are offered, and one must be chosen", async () => {
	// Arrange
	let sent: unknown;
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return network("Sandbox", "scratch", { framework: "Calliope" });
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog([
		framework("Calliope"),
		framework("OSeMOSYS"),
	]);

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("Choose a framework"),
	).toBeInTheDocument();
	expect(sent).toBeUndefined();

	// Act
	await userEvent.click(within(dialog).getByLabelText("Framework"));
	const offered = await screen.findAllByRole("option");
	await userEvent.click(screen.getByRole("option", { name: "Calliope" }));
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create network" }),
	);

	// Assert
	expect(offered.map((option) => option.textContent)).toEqual([
		"Calliope",
		"OSeMOSYS",
	]);
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent).toEqual({ name: "scratch", framework: "Calliope" });
});

test("a taken network name is shown on the name field", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(networkPage([])),
		http.post("*/projects/:project/networks", () =>
			problemResponse(
				409,
				"network-exists",
				"A network named scratch already exists.",
			),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("A network named scratch already exists."),
	).toBeInTheDocument();
	expect(dialog).toHaveTextContent("An empty network in Sandbox");
	expect(within(dialog).getByLabelText("Name")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
});

test("a created network is announced and opened, framework PyPSA by default", async () => {
	// Arrange
	let listed: ReturnType<typeof network>[] = [];
	let sent: unknown;
	server.use(
		getListNetworksMockHandler(() => networkPage(listed)),
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			const created = network("Sandbox", "scratch");
			listed = [created];
			return created;
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent).toEqual({ name: "scratch", framework: "PyPSA" });
	expect(
		await screen.findByRole("heading", { name: "scratch" }),
	).toBeInTheDocument();
	expect(
		within(screen.getByRole("navigation", { name: "Projects" })).getByRole(
			"link",
			{ name: "scratch" },
		),
	).toBeInTheDocument();
});

test("the dialog stays open until a create in flight settles", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(async () => {
			await held;
			return network("Sandbox", "scratch");
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog();
	await typeName(dialog, "scratch{Enter}");
	await within(dialog).findByRole("button", { name: "Creating…" });

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	expect(screen.getByRole("dialog", { name: "New network" })).toBe(dialog);
	expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
	release();
	expect(
		await screen.findByRole("heading", { name: "scratch" }),
	).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("after a refusal the dialog closes on Escape", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(networkPage([])),
		http.post("*/projects/:project/networks", () =>
			problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			),
		),
	);
	const dialog = await openDialog();
	await typeName(dialog, "scratch{Enter}");
	await within(dialog).findByText("The warehouse is unreachable.");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
});

test("the name field suggests the next New network number in the project, whatever the case", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(
			networkPage([
				network("Sandbox", "New network"),
				network("Sandbox", "new network 4"),
				network("Sandbox", "New network draft"),
			]),
		),
	);

	// Act
	const dialog = await openDialog();

	// Assert
	expect(within(dialog).getByLabelText("Name")).toHaveValue("New network 5");
});

test("with no New network in the project the suggestion is New network 1", async () => {
	// Arrange
	server.use(getListNetworksMockHandler(networkPage([])));

	// Act
	const dialog = await openDialog();

	// Assert
	expect(within(dialog).getByLabelText("Name")).toHaveValue("New network 1");
});

test("spaces around the name are warned about and trimmed before it is sent", async () => {
	// Arrange
	let sent: unknown;
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return network("Sandbox", "scratch");
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "  scratch ");

	// Assert
	expect(
		within(dialog).getByText(
			"The spaces at the start and end will be removed.",
		),
	).toBeInTheDocument();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent).toEqual({ name: "scratch", framework: "PyPSA" });
});

test("a dialog opened before the listing loads follows it once it arrives", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getListNetworksMockHandler(async () => {
			await held;
			return networkPage([network("Sandbox", "New network 1")]);
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	await openMenu(
		await within(
			screen.getByRole("navigation", { name: "Projects" }),
		).findByRole("button", { name: "Sandbox actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "New network" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "New network" });

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("New network 2"),
	);

	// Act
	await typeName(dialog, "New network 1");
	await userEvent.tab();

	// Assert
	expect(
		within(dialog).getByText("A network named New network 1 already exists."),
	).toBeInTheDocument();
});

test("the suggested name stays as typed when the listing arrives later", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getListNetworksMockHandler(async () => {
			await held;
			return networkPage([network("Sandbox", "New network 1")]);
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects",
	});
	await openMenu(
		await within(
			screen.getByRole("navigation", { name: "Projects" }),
		).findByRole("button", { name: "Sandbox actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "New network" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "New network" });
	await typeName(dialog, "scratch");

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(
			queryClient.getQueryData(getListNetworksQueryKey("Sandbox")),
		).toBeDefined(),
	);
	expect(within(dialog).getByLabelText("Name")).toHaveValue("scratch");
});

test("a network name already in the project in any case is refused before it is sent", async () => {
	// Arrange
	let posted = false;
	server.use(
		getListNetworksMockHandler(networkPage([network("Sandbox", "scratch")])),
		http.post("*/projects/:project/networks", () => {
			posted = true;
			return HttpResponse.json(network("Sandbox", "Scratch"), {
				status: 201,
			});
		}),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Scratch{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("A network named scratch already exists."),
	).toBeInTheDocument();
	expect(posted).toBe(false);
});
