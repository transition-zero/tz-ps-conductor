import { http } from "msw";
import { expect, test } from "vitest";
import {
	getGetNetworkMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import { network } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import { renderWithRouter, screen } from "#/test/render";
import { server } from "#/test/server";

test("the network page shows its name, framework and version", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-7" }),
		),
		getListNetworkVersionsMockHandler({
			items: [
				{
					version_id: "v-7",
					version_number: 7,
					title: "Battery cost -18%",
					created_at: "2026-08-11T09:00:00Z",
				},
			],
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(
		await screen.findByRole("heading", { name: "iberia-base" }),
	).toBeInTheDocument();
	expect(screen.getByText("PyPSA")).toBeInTheDocument();
	expect(await screen.findByText("Battery cost -18%")).toBeInTheDocument();
});

test("a missing network renders the not-found state naming it", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problemResponse(404, "network-not-found", "no network 'ghost'"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/ghost",
	});

	// Assert
	expect(await screen.findByText("Network not found")).toBeInTheDocument();
	expect(
		screen.getByText("ghost", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
});

test("a network under a missing project names the project, not the network", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problemResponse(404, "project-not-found", "no project 'Gone'"),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Gone/networks/base" });

	// Assert
	expect(await screen.findByText("Project not found")).toBeInTheDocument();
	expect(
		screen.getByText("Gone", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
});

test("a version listing without the network's version says the version is unknown", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-7" }),
		),
		getListNetworkVersionsMockHandler({
			items: [
				{
					version_id: "v-6",
					version_number: 6,
					title: "Baseline",
					created_at: "2026-08-10T09:00:00Z",
				},
			],
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(await screen.findByText("Unknown version")).toBeInTheDocument();
	expect(screen.queryByText("Baseline")).not.toBeInTheDocument();
});

test("a version listing that fails says the version is unavailable", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(network("Iberia 2035", "iberia-base")),
		http.get("*/projects/:project/networks/:name/versions", () =>
			problemResponse(503, "storage-unavailable", "unreachable"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(await screen.findByText("Version unavailable")).toBeInTheDocument();
});
