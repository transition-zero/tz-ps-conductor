import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	ComponentTypeSummary,
	Constraint,
	ConstraintCheckRequest,
	DerivedValue,
	FieldDescription,
	FrameworkMeasures,
	IncomingReference,
	Network,
	NetworkResults,
	NetworkSeriesIndexSeries,
	NetworkVersion,
	PortFamily,
	TypeSection,
	TypeVisibility,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkConstraintsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkResultsMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import { server } from "@/test/server";

export const NETWORK = "/projects/gb/networks/zonal";

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

export function type(
	url_token: string,
	component_type: string,
	[slug, sectionRank]: [TypeSection, number],
	rank: number,
	visibility: TypeVisibility,
	parent: string | null = null,
): ComponentTypeSummary {
	return {
		component_type,
		url_token,
		description: `About ${component_type}.`,
		field_count: 3,
		display: {
			glyph: "generic",
			rank,
			visibility,
			section: { slug, rank: sectionRank },
			parent,
		},
	};
}

export const NODES: [TypeSection, number] = ["nodes", 10];
export const BRANCHES: [TypeSection, number] = ["branches", 20];
export const SUPPLY: [TypeSection, number] = ["supply_and_demand", 30];
export const STORAGE: [TypeSection, number] = ["storage", 40];
export const GRID: [TypeSection, number] = ["network", 50];

// Listed out of order, as nothing promises the API's order.
export const PYPSA = [
	type(
		"transformer_types",
		"TransformerType",
		BRANCHES,
		150,
		"on_expand",
		"transformers",
	),
	type("generators", "Generator", SUPPLY, 50, "always"),
	type("buses", "Bus", NODES, 10, "always"),
	type("lines", "Line", BRANCHES, 20, "always"),
	type("links", "Link", BRANCHES, 30, "always"),
	type("processes", "Process", BRANCHES, 35, "on_expand"),
	type("transformers", "Transformer", BRANCHES, 40, "when_present"),
	type("loads", "Load", SUPPLY, 60, "always"),
	type("storage_units", "StorageUnit", STORAGE, 70, "always"),
	type("stores", "Store", STORAGE, 80, "always"),
	type("carriers", "Carrier", GRID, 90, "always"),
	type("global_constraints", "GlobalConstraint", GRID, 100, "always"),
	type("shunt_impedances", "ShuntImpedance", NODES, 110, "on_expand"),
	type("shapes", "Shape", GRID, 130, "on_expand"),
	type("line_types", "LineType", BRANCHES, 140, "on_expand", "lines"),
];

export const CALLIOPE = [
	type("nodes", "Node", NODES, 10, "always"),
	type("techs", "Tech", ["technologies", 20], 20, "always"),
	type("tech_nodes", "TechNode", ["technologies", 20], 30, "always"),
	type("globals", "Global", ["network", 30], 40, "on_expand"),
];

export const GENERIC = type("any", "Any", GRID, 1, "always").display;

export const COUNTS = {
	buses: 20,
	lines: 0,
	links: 31,
	transformers: 2,
	generators: 20,
	loads: 20,
	carriers: 6,
};

export function arrange({
	framework = "pypsa",
	types = PYPSA,
	counts = COUNTS,
	versionCounts = COUNTS,
	fields = {},
	families = {},
	referencedBy = {},
	rows = {},
	versionRows = rows,
	series = {},
	outputs = {},
	versions = [],
	measures = { measures: [], built_ins: [] },
	derivedValues = [],
	resultsRunId = null,
	status = "not_run",
	results,
	currentVersion = "v7",
	supportsConstraints = false,
	constraints = [],
	versionConstraints = constraints,
	versionStatuses = {},
	timesteps = [],
	columns = {},
}: {
	framework?: string;
	types?: ComponentTypeSummary[];
	counts?: Record<string, number>;
	versionCounts?: Record<string, number>;
	// By url token.
	fields?: Record<string, FieldDescription[]>;
	families?: Record<string, PortFamily[]>;
	// By url token: the fields of other types that name one of its components.
	referencedBy?: Record<string, IncomingReference[]>;
	rows?: Record<string, ComponentBody[]>;
	versionRows?: Record<string, ComponentBody[]>;
	series?: NetworkSeriesIndexSeries;
	// By url token, answered only to a read that asks for them.
	outputs?: Record<string, ComponentOutputs>;
	versions?: NetworkVersion[];
	measures?: FrameworkMeasures;
	// The network's own, at every version.
	derivedValues?: DerivedValue[];
	resultsRunId?: string | null;
	status?: Network["status"];
	// What `GET …/results` answers, at any version; absent, it answers that the version
	// holds no solve.
	results?: NetworkResults;
	// The network's current version. The rows stay at v7 whatever it is, so a test can
	// put the network ahead of them.
	currentVersion?: string;
	supportsConstraints?: boolean;
	// The network's custom constraints, and an earlier version's.
	constraints?: Constraint[];
	versionConstraints?: Constraint[];
	// An earlier version's status, by its id, where it is not the network's.
	versionStatuses?: Record<string, Network["status"]>;
	timesteps?: string[];
	// By url token: a column choice stored as a person's, as outputs show only by one.
	columns?: Record<string, string[]>;
} = {}) {
	for (const [token, names] of Object.entries(columns)) {
		localStorage.setItem(
			`conductor.columns.${framework}/${token}`,
			JSON.stringify(names),
		);
	}
	const network = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework,
		version_id: currentVersion,
		status,
		timesteps,
		component_counts: counts,
		derived_values: derivedValues,
		results_run_id: resultsRunId,
		constraints,
	});
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null
				? network
				: {
						...network,
						version_id: asked,
						status: versionStatuses[asked] ?? status,
						component_counts: versionCounts,
						constraints: versionConstraints,
					};
		}),
		getGetFrameworkMockHandler({
			name: framework,
			version: null,
			revision: "r1",
			component_type_count: types.length,
			supports_constraints: supportsConstraints,
		}),
		getGetNetworkVersionMockHandler(({ params }) => ({
			version_id: String(params.versionId),
			version_number: 3,
			title: "Edit 3",
			created_at: "2026-11-01T09:30:00Z",
			copied_from: null,
			parent_version_id: null,
			status: "not_run",
		})),
		getListNetworkVersionsMockHandler({ items: versions }),
		getGetNetworkResultsMockHandler(() => {
			if (results !== undefined) return results;
			throw HttpResponse.json(
				{
					type: "/problems/network-not-solved",
					title: "Not solved",
					status: 409,
					detail: "The version carries no results.",
				},
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
		getListFrameworkComponentTypesMockHandler({ items: types }),
		getGetFrameworkMeasuresMockHandler(measures),
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: [],
		}),
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as ConstraintCheckRequest;
			return {
				constraints: body.constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			};
		}),
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			const summary = types.find((each) => each.url_token === params.type);
			return {
				component_type: summary?.component_type ?? "Unknown",
				url_token: String(params.type),
				display: (
					summary ?? type(String(params.type), "Unknown", GRID, 1, "always")
				).display,
				fields: fields[String(params.type)] ?? [],
				port_families: families[String(params.type)] ?? [],
				referenced_by: referencedBy[String(params.type)] ?? [],
			};
		}),
		getListComponentsMockHandler(({ params, request }) => {
			const asked = new URL(request.url).searchParams;
			const version = asked.get("version");
			const items =
				(version === null ? rows : versionRows)[String(params.type)] ?? [];
			return {
				version_id: version ?? "v7",
				items,
				total: items.length,
				limit: null,
				offset: 0,
				...(asked.get("outputs") === "true" && {
					outputs: outputs[String(params.type)] ?? {
						status: "not_run",
						values: {},
						series: {},
					},
				}),
			};
		}),
		getGetNetworkSeriesIndexMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? "v7",
			series,
		})),
		getGetNetworkSnapshotWeightingsMockHandler({
			version_id: "v7",
			weightings: {},
		}),
		getListRunsMockHandler(page([])),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		}),
	);
	// What a read with no `version` answers.
	return network;
}

export function field(
	name: string,
	{
		group = "basics",
		value_type = "float",
		unit = null,
		default: fallback = null,
		required = false,
		rank = null,
		series = "none",
		pairedInput,
	}: {
		group?: FieldDescription["group"];
		value_type?: FieldDescription["value_type"];
		unit?: string | null;
		default?: FieldDescription["default"];
		required?: boolean;
		rank?: number | null;
		series?: FieldDescription["series_support"];
		// Makes it an output; null for one paired with no input.
		pairedInput?: string | null;
	} = {},
): FieldDescription {
	return {
		name,
		display_name: `${name.charAt(0).toUpperCase()}${name.slice(1).replaceAll("_", " ")}`,
		value_type,
		unit,
		default: fallback,
		required,
		series_support: series,
		is_output: pairedInput !== undefined,
		kind: pairedInput === undefined ? "input" : "result",
		curve: null,
		references: null,
		default_rank: rank,
		group,
		paired_input: pairedInput ?? null,
	};
}

// A checklist row's text without its Only button, which shows on hover.
export function rowText(box: HTMLElement) {
	const row = box.closest("label")?.cloneNode(true) as HTMLElement | undefined;
	for (const button of row?.querySelectorAll("button") ?? []) button.remove();
	return row?.textContent;
}
