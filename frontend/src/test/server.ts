import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getGetComponentColumnsMockHandler,
	getListComponentsMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	Capabilities,
	FrameworkFigures,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsMockHandler,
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
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkFiguresMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
	getListFrameworkViewPresetsMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunLogMockHandler,
	getGetRunMockHandler,
	getGetRunResponseMock,
	getListRunsMockHandler,
	getQueryRunMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { getListNetworkViewsMockHandler } from "@tz-ps-conductor/sdk/generated/views/views.msw";
import { setupServer } from "msw/node";
import { buildColumnsBody, networkMap } from "@/test/network-map";

const empty = { items: [], total: 0, limit: 200, offset: 0 };
const askedVersion = (request: Request) =>
	new URL(request.url).searchParams.get("version") ?? "v1";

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
	getGetFrameworkMockHandler(({ params }) => ({
		name: String(params.framework),
		version: null,
		revision: "r1",
		component_type_count: 0,
		supports_constraints: false,
	})),
	getListRunsMockHandler(empty),
	getGetRunMockHandler(({ params }) =>
		getGetRunResponseMock({ id: String(params.id), status: "succeeded" }),
	),
	getQueryRunMeasuresMockHandler(({ params }) => ({
		run_id: String(params.id),
		timesteps: [],
		group_by: [],
		measures: [],
		measures_computing: [],
		measures_unavailable: [],
	})),
	getGetFrameworkConstraintVocabularyMockHandler({
		quantities: [],
		filter_keys: [],
		measure_keys: [],
	}),
	getGetNetworkDerivedValueResultsMockHandler(({ request }) => ({
		version_id: askedVersion(request),
		authoring_run_id: null,
		timesteps: [],
		derived_values: [],
		measures_computing: [],
		measures_unavailable: [],
		is_live: true,
	})),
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
	getListFrameworkComponentTypesMockHandler({ items: [] }),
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
