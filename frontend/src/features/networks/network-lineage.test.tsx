import {
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { expect, test } from "vitest";
import {
	network,
	networkPage,
	project,
	projectPage,
	version,
} from "#/test/fixtures";
import { renderWithRouter, screen } from "#/test/render";
import { server } from "#/test/server";

const PROJECT = "Demo";
const NETWORK = "data-centre-160";
const RUN = "6c1f2a9e0b1d4f3a";

function arrange(overrides: Parameters<typeof version>[2]) {
	server.use(
		getListProjectsMockHandler(projectPage([project(PROJECT)])),
		getGetProjectMockHandler(project(PROJECT)),
		getListNetworksMockHandler(networkPage([network(PROJECT, NETWORK)])),
		getGetNetworkMockHandler(network(PROJECT, NETWORK, { version_id: "v-1" })),
		getListNetworkVersionsMockHandler({
			items: [
				version(1, "Grid at 160 EUR/MWh", { version_id: "v-1", ...overrides }),
			],
		}),
	);
}

async function renderNetworkPage() {
	await renderWithRouter({
		initialLocation: `/projects/${PROJECT}/networks/${NETWORK}`,
	});
}

test("a network a workflow step saved says which run and step made it", async () => {
	// Arrange
	arrange({
		authoring_step: { workflow_run_id: RUN, step_key: "sweep/3/solve" },
	});

	// Act
	await renderNetworkPage();

	// Assert
	const link = await screen.findByRole("link", { name: "6c1f2a9e" });
	expect(link).toHaveAttribute("href", `/workflow-runs/${RUN}`);
	expect(link.parentElement).toHaveTextContent(
		"Saved from workflow run 6c1f2a9e, step sweep/3/solve",
	);
});

test("a network that no workflow step saved says nothing about one", async () => {
	// Arrange
	arrange({});

	// Act
	await renderNetworkPage();

	// Assert
	// The line is read from the versions, not from the network, so a check that waits for the
	// heading alone does not know whether the versions have arrived.
	await screen.findByText(/Grid at 160 EUR\/MWh/);
	expect(screen.queryByText(/Saved from workflow run/)).not.toBeInTheDocument();
});
