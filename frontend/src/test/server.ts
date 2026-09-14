import { setupServer } from "msw/node";
import { getComponentsMock } from "#/api/generated/components/components.msw";
import { getNetworksMock } from "#/api/generated/networks/networks.msw";
import { getProjectsMock } from "#/api/generated/projects/projects.msw";
import { getRegistryMock } from "#/api/generated/registry/registry.msw";
import { getRunsMock } from "#/api/generated/runs/runs.msw";

export const server = setupServer(
	...getProjectsMock(),
	...getNetworksMock(),
	...getComponentsMock(),
	...getRegistryMock(),
	...getRunsMock(),
);
