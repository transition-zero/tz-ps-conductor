import { setupServer } from "msw/node";
import {
	getCapabilitiesMock,
	getGetCapabilitiesMockHandler,
} from "#/sdk/generated/capabilities/capabilities.msw";
import { getComponentsMock } from "#/sdk/generated/components/components.msw";
import { getNetworksMock } from "#/sdk/generated/networks/networks.msw";
import {
	getListProjectsMockHandler,
	getProjectsMock,
} from "#/sdk/generated/projects/projects.msw";
import {
	getListFrameworkSolveOptionsMockHandler,
	getListFrameworksMockHandler,
	getRegistryMock,
} from "#/sdk/generated/registry/registry.msw";
import {
	getGetRunLogMockHandler,
	getListRunsMockHandler,
	getRunsMock,
} from "#/sdk/generated/runs/runs.msw";
import {
	capabilities,
	framework,
	frameworkPage,
	project,
	projectPage,
	pypsaSolveOptions,
	runPage,
} from "./fixtures";

export const server = setupServer(
	// The generated answer is random; the API starts on a git warehouse.
	getGetCapabilitiesMockHandler(capabilities()),
	// The generated listing answers a random `total`, and the explorer reads pages
	// until it reaches it; this default is the warehouse the API starts with.
	getListProjectsMockHandler(projectPage([project("_unassigned")])),
	// The generated names are random and can repeat, and the framework picker
	// shows only for more than one; this is the one framework the API installs.
	getListFrameworksMockHandler(frameworkPage([framework("PyPSA")])),
	// The generated options have random names and types; these are PyPSA's.
	getListFrameworkSolveOptionsMockHandler(pypsaSolveOptions()),
	// The generated runs have random statuses, and a network page polls while its
	// latest run is in progress; the API starts with none.
	getListRunsMockHandler(runPage([])),
	// The generated log has random lines and cursors, and the Log tab polls it until
	// it is complete; a run here has written nothing.
	getGetRunLogMockHandler({
		lines: [],
		next_after: null,
		complete: true,
		attempt: null,
	}),
	...getCapabilitiesMock(),
	...getProjectsMock(),
	...getNetworksMock(),
	...getComponentsMock(),
	...getRegistryMock(),
	...getRunsMock(),
);
