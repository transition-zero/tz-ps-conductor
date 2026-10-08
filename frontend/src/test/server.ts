import { setupServer } from "msw/node";
import { getComponentsMock } from "#/sdk/generated/components/components.msw";
import { getNetworksMock } from "#/sdk/generated/networks/networks.msw";
import {
	getListProjectsMockHandler,
	getProjectsMock,
} from "#/sdk/generated/projects/projects.msw";
import {
	getListFrameworksMockHandler,
	getRegistryMock,
} from "#/sdk/generated/registry/registry.msw";
import {
	getListRunsMockHandler,
	getRunsMock,
} from "#/sdk/generated/runs/runs.msw";
import {
	framework,
	frameworkPage,
	project,
	projectPage,
	runPage,
} from "./fixtures";

export const server = setupServer(
	// The generated listing answers a random `total`, and the explorer reads pages
	// until it reaches it; this default is the warehouse the API starts with.
	getListProjectsMockHandler(projectPage([project("_unassigned")])),
	// The generated names are random and can repeat, and the framework picker
	// shows only for more than one; this is the one framework the API installs.
	getListFrameworksMockHandler(frameworkPage([framework("PyPSA")])),
	// The generated runs have random statuses, and a network page polls while its
	// latest run is in progress; the API starts with none.
	getListRunsMockHandler(runPage([])),
	...getProjectsMock(),
	...getNetworksMock(),
	...getComponentsMock(),
	...getRegistryMock(),
	...getRunsMock(),
);
