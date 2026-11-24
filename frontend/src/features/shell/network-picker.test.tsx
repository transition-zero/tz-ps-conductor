import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import {
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { http } from "msw";
import { expect, test } from "vitest";
import {
	componentPage,
	componentTypeSummary,
	componentTypeSummaryPage,
	network,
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

const BASE = network("Iberia 2035", "iberia-base", {
	component_counts: { generators: 4 },
});

function arrange() {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetProjectMockHandler(project("Iberia 2035")),
		getListNetworksMockHandler(
			networkPage([BASE, network("Iberia 2035", "iberia-high-re")]),
		),
		getGetNetworkMockHandler(BASE),
		getListNetworkVersionsMockHandler({ items: [] }),
		getListComponentsMockHandler(componentPage([])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
	);
}

test("the network crumb's picker lists the project's networks, filters them, and opens the one picked", async () => {
	// Arrange
	arrange();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "iberia-base" }),
	);

	// Act
	await userEvent.type(
		await screen.findByRole("combobox", { name: "Filter networks" }),
		"high",
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "iberia-high-re" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-high-re",
		),
	);
});

test("the network crumb's picker offers New network, which opens its dialog", async () => {
	// Arrange
	arrange();
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "iberia-base" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("option", { name: "New network" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", { name: "New network" });
	expect(dialog).toBeVisible();
	expect(within(dialog).getByLabelText("Project")).toHaveTextContent(
		"Iberia 2035",
	);
});

test("the type crumb's picker lists the framework's types and opens the one picked", async () => {
	// Arrange
	arrange();
	const { router } = await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Generator" }),
	);

	// Act
	await userEvent.click(await screen.findByRole("option", { name: /^Bus/ }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-base/components/buses",
		),
	);
});

test("the network crumb's picker says when the networks could not be loaded", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/projects/:project/networks", () =>
			problemResponse(500, "internal", "The store is unavailable."),
		),
	);
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "iberia-base" }),
	);

	// Assert
	expect(
		await within(
			await screen.findByRole("dialog", { name: "Switch network" }),
		).findByText("Networks could not be loaded."),
	).toBeInTheDocument();
});

test("the type crumb's picker says when the component types could not be loaded", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/frameworks/:framework/component-types", () =>
			problemResponse(500, "internal", "The registry is unavailable."),
		),
	);
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators",
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "generators" }),
	);

	// Assert
	expect(
		await within(
			await screen.findByRole("dialog", { name: "Switch component type" }),
		).findByText("Component types could not be loaded."),
	).toBeInTheDocument();
});
