import { setupServer } from "msw/node";
import { getComponentsMock } from "#/sdk/generated/components/components.msw";
import { getNetworksMock } from "#/sdk/generated/networks/networks.msw";
import { getProjectsMock } from "#/sdk/generated/projects/projects.msw";
import { getRegistryMock } from "#/sdk/generated/registry/registry.msw";
import { getRunsMock } from "#/sdk/generated/runs/runs.msw";

export const server = setupServer(
	...getProjectsMock(),
	...getNetworksMock(),
	...getComponentsMock(),
	...getRegistryMock(),
	...getRunsMock(),
);
