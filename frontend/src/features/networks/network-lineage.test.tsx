import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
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
const STEP = { workflow_run_id: RUN, step_key: "sweep/3/solve" };
const SAVED_FROM = /Saved from workflow run/;
const SAVED_FROM_TEXT = "Saved from workflow run 6c1f2a9e, step sweep/3/solve";

function arrangeVersions(versions: NetworkVersion[], currentId: string) {
	server.use(
		getListProjectsMockHandler(projectPage([project(PROJECT)])),
		getGetProjectMockHandler(project(PROJECT)),
		getListNetworksMockHandler(networkPage([network(PROJECT, NETWORK)])),
		getGetNetworkMockHandler(
			network(PROJECT, NETWORK, { version_id: currentId }),
		),
		getListNetworkVersionsMockHandler({ items: versions }),
	);
}

function arrange(overrides: Parameters<typeof version>[2]) {
	arrangeVersions(
		[version(1, "Grid at 160 EUR/MWh", { version_id: "v-1", ...overrides })],
		"v-1",
	);
}

async function renderNetworkPage() {
	await renderWithRouter({
		initialLocation: `/projects/${PROJECT}/networks/${NETWORK}`,
	});
}

test("a network a workflow step saved says which run and step made it", async () => {
	// Arrange
	arrange({ authoring_step: STEP });

	// Act
	await renderNetworkPage();

	// Assert
	expect(await screen.findByText(SAVED_FROM)).toHaveTextContent(
		SAVED_FROM_TEXT,
	);
	expect(screen.getByRole("link", { name: "6c1f2a9e" })).toHaveAttribute(
		"href",
		`/workflow-runs/${RUN}`,
	);
});

test("a later version a workflow step saved says which run and step made it", async () => {
	// Arrange: v1 saved by hand, v2 saved by a step and current.
	arrangeVersions(
		[
			version(1, "Grid at 160 EUR/MWh", { version_id: "v-1" }),
			version(2, "Grid at 180 EUR/MWh", {
				version_id: "v-2",
				authoring_step: STEP,
			}),
		],
		"v-2",
	);

	// Act
	await renderNetworkPage();

	// Assert
	expect(await screen.findByText(SAVED_FROM)).toHaveTextContent(
		SAVED_FROM_TEXT,
	);
});

test("a version saved by hand after a step's version is not credited to that run", async () => {
	// Arrange: v1 saved by a step, v2 saved by hand and current.
	arrangeVersions(
		[
			version(1, "Grid at 160 EUR/MWh", {
				version_id: "v-1",
				authoring_step: STEP,
			}),
			version(2, "Grid at 180 EUR/MWh", { version_id: "v-2" }),
		],
		"v-2",
	);

	// Act
	await renderNetworkPage();

	// Assert: the rail row that carries the line is v1's, not the current v2 row. The row
	// is the unit the reader sees in the rail, so the test reads the whole row's text.
	const line = await screen.findByText(SAVED_FROM);
	expect(line.closest("li")).toHaveTextContent("Grid at 160 EUR/MWh");
	expect(line.closest("li")).not.toHaveTextContent("Grid at 180 EUR/MWh");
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
