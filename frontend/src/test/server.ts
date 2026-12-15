import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getGetComponentColumnsMockHandler,
	getListComponentsMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	Capabilities,
	FrameworkFigures,
	SolveOption,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkFiguresMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
	getListFrameworkSolveOptionsMockHandler,
	getListFrameworkStartingViewsMockHandler,
	getListFrameworkViewPresetsMockHandler,
	getListWorkflowParameterTypesMockHandler,
	getListWorkflowStepsMockHandler,
	getListWorkflowVariableTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunLogMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { getListNetworkViewsMockHandler } from "@tz-ps-conductor/sdk/generated/views/views.msw";
import {
	getGetWorkflowRunStepPreviewMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
	getListWorkflowsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	getCheckWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { setupServer } from "msw/node";
import { buildColumnsBody, networkMap } from "@/test/network-map";
import {
	PARAMETER_TYPES,
	RAISE_GAS_CODE,
	stepPreview,
	WORKFLOW_STEPS,
	WORKFLOW_VARIABLE_TYPES,
} from "@/test/workflows";

const empty = { items: [], total: 0, limit: 200, offset: 0 };
const askedVersion = (request: Request) =>
	new URL(request.url).searchParams.get("version") ?? "v1";

/** The solver choice a PyPSA deployment offers. `highs` is labelled as this machine's
 * HiGHS build is, so a test that asserts the name sets it here. */
export function solverOption(highs = "HiGHS"): SolveOption {
	return {
		name: "solver",
		label: "Solver",
		value_type: "string",
		default: "highs",
		allowed_values: [
			{ value: "highs", label: highs },
			{ value: "gurobi", label: "Gurobi" },
		],
		allowed_keys: [],
		applies_when: [],
		group: { slug: "pypsa", label: "PyPSA" },
		writes_inputs: false,
	};
}

export function capabilities({ mcp = false } = {}): Capabilities {
	return {
		network_history: { is_available: true, reason: "configured", detail: "" },
		run_measures: { is_available: true, reason: "configured", detail: "" },
		network_files: {
			is_available: true,
			reason: "configured",
			detail: "",
			formats: [],
		},
		workflow_runs: { is_available: true, reason: "configured", detail: "" },
		mcp_server: { is_available: mcp, reason: "configured", detail: "" },
	};
}

// The figures a PyPSA deployment declares. Keep these in step with FIGURES in
// backend/libs/tz_ps_expressions/src/tz_ps_expressions/figures.py; no check compares them.
/** The stored figure of a name carries this, so a reader can tell it is this release's. */
export function figureHash(name: string): string {
	return `hash-of-${name}`;
}

export function figures(): FrameworkFigures {
	return {
		figures: [
			{
				name: "co2_emissions",
				expression:
					"sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions))",
				unit: "t",
				is_result_figure: true,
				group_by: null,
				aggregate: null,
				hash: figureHash("co2_emissions"),
				component_tokens: ["generators"],
			},
			{
				name: "curtailment",
				expression: "sum(curtailment(Generator))",
				unit: "MWh",
				is_result_figure: true,
				group_by: null,
				aggregate: null,
				hash: figureHash("curtailment"),
				component_tokens: ["generators"],
			},
			{
				name: "peak_line_loading",
				expression:
					"max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
				unit: "p.u.",
				is_result_figure: true,
				group_by: null,
				aggregate: null,
				hash: figureHash("peak_line_loading"),
				component_tokens: ["lines"],
			},
			{
				name: "installed_generator_capacity_by_carrier",
				expression: "Generator.p_nom",
				unit: "MW",
				is_result_figure: false,
				group_by: "carrier",
				aggregate: "sum",
				hash: figureHash("installed_generator_capacity_by_carrier"),
				component_tokens: ["generators"],
			},
			{
				name: "installed_storage_capacity_by_carrier",
				expression: "StorageUnit.p_nom",
				unit: "MW",
				is_result_figure: false,
				group_by: "carrier",
				aggregate: "sum",
				hash: figureHash("installed_storage_capacity_by_carrier"),
				component_tokens: ["storage_units"],
			},
		],
	};
}

// What the shell and a network's pages read beside a test's subject. A test that
// asserts on one of these overrides it with server.use(...).
export const server = setupServer(
	getGetCapabilitiesMockHandler(capabilities()),
	getGetFrameworkFiguresMockHandler(({ params }) =>
		String(params.framework).toLowerCase() === "pypsa"
			? figures()
			: { figures: [] },
	),
	getGetFrameworkMeasuresMockHandler({ measures: [], built_ins: [] }),
	getListFrameworkSolveOptionsMockHandler({ items: [solverOption()] }),
	getGetFrameworkMockHandler(({ params }) => ({
		name: String(params.framework),
		version: null,
		revision: "r1",
		component_type_count: 0,
		supports_constraints: false,
	})),
	getListRunsMockHandler(empty),
	getGetRunLogMockHandler({
		lines: [],
		next_after: null,
		complete: true,
		attempt: null,
	}),
	getListProjectsMockHandler(empty),
	getListNetworksMockHandler(empty),
	getListAllNetworksMockHandler(empty),
	getListNetworkVersionsMockHandler({ items: [] }),
	getListWorkflowsMockHandler({ items: [] }),
	getListWorkflowRunsMockHandler(empty),
	getListWorkflowRunNodesMockHandler({
		status: "queued",
		nodes: [],
		passes: [],
	}),
	getListWorkflowRunStepsMockHandler(empty),
	getGetWorkflowRunStepPreviewMockHandler(({ request }) =>
		stepPreview(new URL(request.url).searchParams.get("step") ?? ""),
	),
	getListWorkflowStepsMockHandler({ items: WORKFLOW_STEPS }),
	getListWorkflowVariableTypesMockHandler({ items: WORKFLOW_VARIABLE_TYPES }),
	getListWorkflowParameterTypesMockHandler({ items: PARAMETER_TYPES }),
	getCheckWorkflowMockHandler({
		code: RAISE_GAS_CODE,
		refusal: null,
		functions: [],
	}),
	getListWorkflowVersionsMockHandler({ items: [] }),
	getListFrameworkComponentTypesMockHandler({ items: [] }),
	getListFrameworkStartingViewsMockHandler({ items: [] }),
	getListFrameworkViewPresetsMockHandler({ items: [] }),
	getListNetworkViewsMockHandler({
		items: [
			{
				id: "default",
				name: "Overview",
				revision: "r1",
				display: { v: 1, needs_results: false, layout: "default" },
				panels: [],
			},
			{
				id: "results",
				name: "Results",
				revision: "r1",
				display: { v: 1, needs_results: true, layout: "results" },
				panels: [],
			},
		],
		total: 2,
	}),
	getGetNetworkSnapshotWeightingsMockHandler(({ request }) => ({
		version_id: askedVersion(request),
		weightings: {},
	})),
	getGetNetworkSeriesIndexMockHandler(({ request }) => ({
		version_id: askedVersion(request),
		series: {},
	})),
	getGetComponentColumnsMockHandler(({ request }) =>
		buildColumnsBody(networkMap({}), new URL(request.url)),
	),
	getListComponentsMockHandler(({ request }) => ({
		version_id: askedVersion(request),
		items: [],
		total: 0,
		limit: null,
		offset: 0,
	})),
	getGetFrameworkComponentTypeMockHandler(({ params }) => ({
		component_type: String(params.type),
		url_token: String(params.type),
		display: {
			glyph: "generic",
			rank: 1,
			visibility: "always",
			section: { slug: "network", rank: 50 },
			parent: null,
		},
		fields: [],
		port_families: [],
		referenced_by: [],
	})),
	getGetProjectMockHandler(({ params }) => ({
		name: String(params.project),
		created_at: "2026-11-01T09:30:00Z",
		updated_at: "2026-11-01T09:30:00Z",
		network_count: 0,
		last_updated_at: "2026-11-01T09:30:00Z",
	})),
	getGetNetworkVersionMockHandler(({ params }) => ({
		version_id: String(params.versionId),
		version_number: 1,
		title: "",
		created_at: "2026-11-01T09:30:00Z",
		copied_from: null,
		parent_version_id: null,
		status: "not_run",
	})),
);
