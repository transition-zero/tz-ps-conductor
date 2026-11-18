import {
	getCapabilitiesMock,
	getGetCapabilitiesMockHandler,
	getGetVersionMockHandler,
} from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getComponentsMock } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { NetworkConstraints } from "@tz-ps-conductor/sdk/generated/model/networkConstraints";
import type { NetworkDerivedValues } from "@tz-ps-conductor/sdk/generated/model/networkDerivedValues";
import {
	getCheckNetworkConstraintsMockHandler,
	getCheckNetworkDerivedValuesMockHandler,
	getGetNetworkSnapshotWeightingsMockHandler,
	getNetworksMock,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getListProjectsMockHandler,
	getProjectsMock,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkMethodsMockHandler,
	getListFrameworkSolveOptionsMockHandler,
	getListFrameworksMockHandler,
	getRegistryMock,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunLogMockHandler,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
	getRunsMock,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import {
	getGetWorkflowRunGraphMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunsMockHandler,
	getListWorkflowsMockHandler,
	getWorkflowRunsMock,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { http } from "msw";
import { setupServer } from "msw/node";
import {
	capabilities,
	componentTypeDescription,
	framework,
	frameworkPage,
	networkMethods,
	project,
	projectPage,
	pypsaConstraintVocabulary,
	pypsaMeasures,
	pypsaMethods,
	pypsaSolveOptions,
	runPage,
	workflowPage,
	workflowRunGraph,
	workflowRunNodes,
	workflowRunPage,
} from "./fixtures";
import { problemResponse } from "./problem";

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
	// The generated fields are random, and an expression's completions offer each one
	// that names a component.
	getGetFrameworkComponentTypeMockHandler(({ params }) =>
		componentTypeDescription(String(params.type), String(params.type)),
	),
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
	// The generated check holds random problems; this one finds none.
	getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
		const { derived_values } = (await request.json()) as NetworkDerivedValues;
		return {
			derived_values: derived_values.map(({ name }) => ({
				name,
				problems: [],
			})),
		};
	}),
	// The generated measures have random names and units, which completion offers.
	getGetFrameworkMeasuresMockHandler(pypsaMeasures()),
	// The generated preview holds random values or a random problem; this one matches
	// nothing.
	getPreviewNetworkExpressionMockHandler({
		version_id: "v-1",
		timesteps: [],
		matched: 0,
		components: [],
		value: null,
		problem: null,
	}),
	// The generated weightings have random names and lengths, and the time axis lists
	// each one.
	getGetNetworkSnapshotWeightingsMockHandler({
		version_id: "v-1",
		weightings: {},
	}),
	// The generated options have random names and types; these are PyPSA's.
	getListFrameworkSolveOptionsMockHandler(pypsaSolveOptions()),
	getListFrameworkMethodsMockHandler(pypsaMethods()),
	// The generated availability is random; on a network with no results every
	// method runs but the fix methods.
	getListNetworkMethodsMockHandler(
		networkMethods({
			fix_optimal_capacities: "has_results",
			fix_optimal_dispatch: "has_results",
		}),
	),
	// The generated results hold random constraints, and the Constraints list shows
	// them; a network with no solve answers this.
	http.get("*/projects/:project/networks/:name/results", () =>
		problemResponse(
			409,
			"network-not-solved",
			"The network has not been solved.",
		),
	),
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
