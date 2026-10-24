import { expect, test } from "vitest";
import {
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "#/sdk/generated/registry/registry.msw";
import {
	componentTypeSummary,
	componentTypeSummaryPage,
	network,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, waitFor } from "#/test/render";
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
	expect(
		await screen.findByRole("dialog", { name: "New network in Iberia 2035" }),
	).toBeVisible();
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
