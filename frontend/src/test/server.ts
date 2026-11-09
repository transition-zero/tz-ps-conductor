import { setupServer } from "msw/node";
import {
	getCapabilitiesMock,
	getGetCapabilitiesMockHandler,
	getGetVersionMockHandler,
} from "#/sdk/generated/capabilities/capabilities.msw";
import { getComponentsMock } from "#/sdk/generated/components/components.msw";
import type { NetworkConstraints } from "#/sdk/generated/model/networkConstraints";
import {
	getCheckNetworkConstraintsMockHandler,
	getNetworksMock,
} from "#/sdk/generated/networks/networks.msw";
import {
	getListProjectsMockHandler,
	getProjectsMock,
} from "#/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkMockHandler,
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
	getGetWorkflowRunGraphMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunsMockHandler,
	getListWorkflowsMockHandler,
	getWorkflowRunsMock,
} from "#/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	capabilities,
	framework,
	frameworkPage,
	project,
	projectPage,
	pypsaConstraintVocabulary,
	pypsaSolveOptions,
	runPage,
	workflowPage,
	workflowRunGraph,
	workflowRunNodes,
	workflowRunPage,
} from "./fixtures";

export const server = setupServer(
	// The generated answer is random; the API starts on a git warehouse.
	getGetCapabilitiesMockHandler(capabilities()),
	// The generated answer offers a random newer release, and the shell shows a banner for one.
	getGetVersionMockHandler({
		version: "1.2.3",
		channel: "stable",
		newer_release: null,
	}),
	// The generated listing answers a random `total`, and the explorer reads pages
	// until it reaches it; this default is the warehouse the API starts with.
	getListProjectsMockHandler(projectPage([project("_unassigned")])),
	// The generated names are random, and a new network preselects a framework only
	// when it is PyPSA or the only one; this is the one framework the API installs.
	getListFrameworksMockHandler(frameworkPage([framework("PyPSA")])),
	// A generated framework takes constraints or not at random, which shows or hides
	// the network page's Constraints section.
	getGetFrameworkMockHandler(framework("PyPSA")),
	getGetFrameworkConstraintVocabularyMockHandler(pypsaConstraintVocabulary()),
	// The generated check holds random problems; this one finds none.
	getCheckNetworkConstraintsMockHandler(async ({ request }) => {
		const { constraints } = (await request.json()) as NetworkConstraints;
		return {
			constraints: constraints.map(({ name }) => ({
				name,
				problems: [],
				quantities: [],
			})),
		};
	}),
	// The generated options have random names and types; these are PyPSA's.
	getListFrameworkSolveOptionsMockHandler(pypsaSolveOptions()),
	// The generated runs have random statuses, and a network page polls while its
	// latest run is in progress; the API starts with none.
	getListRunsMockHandler(runPage([])),
	// The generated workflow runs are random; the API starts with none.
	getListWorkflowRunsMockHandler(workflowRunPage([])),
	// A generated graph nests random nodes whose ids repeat; this is the workflow of milestone 1.
	getGetWorkflowRunGraphMockHandler(workflowRunGraph("3f2a9c0d5e")),
	// The generated statuses name random steps; these are the graph's above.
	getListWorkflowRunNodesMockHandler(workflowRunNodes()),
	getListWorkflowsMockHandler(workflowPage([])),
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
	...getWorkflowRunsMock(),
);
