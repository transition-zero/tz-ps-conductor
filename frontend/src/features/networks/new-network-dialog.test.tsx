import { http } from "msw";
import { expect, test } from "vitest";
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
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";
import { server } from "#/test/server";

async function openDialog() {
	server.use(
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
	const framework = within(dialog).getByLabelText("Framework");
	await userEvent.clear(framework);
	await userEvent.type(framework, "Calliope");
	await userEvent.type(within(dialog).getByLabelText("Name"), "scratch{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("No framework named 'Calliope'."),
	).toBeInTheDocument();
	expect(framework).toHaveAttribute("aria-invalid", "true");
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
	await userEvent.type(within(dialog).getByLabelText("Name"), "scratch{Enter}");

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
	await userEvent.type(within(dialog).getByLabelText("Name"), "scratch{Enter}");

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
