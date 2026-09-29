import { setupServer } from "msw/node";
import { getComponentsMock } from "#/sdk/generated/components/components.msw";
import { getNetworksMock } from "#/sdk/generated/networks/networks.msw";
import {
	getListProjectsMockHandler,
	getProjectsMock,
} from "#/sdk/generated/projects/projects.msw";
import { getRegistryMock } from "#/sdk/generated/registry/registry.msw";
import { getRunsMock } from "#/sdk/generated/runs/runs.msw";
import { project, projectPage } from "./fixtures";

export const server = setupServer(
	// The generated listing answers a random `total`, and the explorer reads pages
	// until it reaches it; this default is the warehouse the API starts with.
	getListProjectsMockHandler(projectPage([project("_unassigned")])),
	...getProjectsMock(),
	...getNetworksMock(),
	...getComponentsMock(),
	...getRegistryMock(),
	...getRunsMock(),
);
