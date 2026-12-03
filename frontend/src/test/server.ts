import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getGetComponentColumnsMockHandler,
	getListComponentsMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import { getListNetworkDashboardsMockHandler } from "@tz-ps-conductor/sdk/generated/dashboards/dashboards.msw";
import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model";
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
	getGetFrameworkMeasuresMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkCardPresetsMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunLogMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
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

// What the shell and a network's pages read beside a test's subject. A test that
// asserts on one of these overrides it with server.use(...).
export const server = setupServer(
	getGetCapabilitiesMockHandler(capabilities()),
	getGetFrameworkMeasuresMockHandler({ measures: [], built_ins: [] }),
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
	getListFrameworkComponentTypesMockHandler({ items: [] }),
	getListFrameworkCardPresetsMockHandler({ items: [] }),
	getListNetworkDashboardsMockHandler({
		items: [
			{
				id: "default",
				name: "Overview",
				is_default: true,
				revision: "r1",
				cards: [],
			},
		],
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
