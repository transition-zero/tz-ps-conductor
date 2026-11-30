import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
	NetworkMap,
	PortFamily,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMapMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { PYPSA } from "@/test/components";
import { renderWithRouter, screen } from "@/test/render";
import { server } from "@/test/server";

type Sections = Omit<NetworkMap, "version_id">;
type Row<S> = { [K in keyof S]?: S[K] extends (infer V)[] ? V : unknown };
type Port = `bus${number}`;
type Rows = { [K in keyof Sections]?: Row<Sections[K]>[] } & {
	links?: (Row<Sections["links"]> & {
		[port: Port]: string | null | undefined;
	})[];
};

// A link's ports beyond bus1 travel under `ports`, as the API sends them.
const EXTRA_PORT = /^bus(?:[2-9]|[1-9]\d+)$/;

const COLUMNS: { [K in keyof Sections]: string[] } = {
	buses: ["name", "x", "y", "carrier", "v_nom"],
	lines: ["name", "bus0", "bus1", "s_nom", "length"],
	transformers: ["name", "bus0", "bus1", "s_nom"],
	links: ["name", "bus0", "bus1", "carrier", "p_nom"],
	generators: ["name", "bus", "carrier", "p_nom"],
	loads: ["name", "bus", "p_set"],
	storage_units: ["name", "bus", "carrier", "p_nom"],
	stores: ["name", "bus", "carrier", "e_nom"],
	carriers: ["name", "color", "nice_name"],
};

export function networkMap(rows: Rows): NetworkMap {
	const sections = Object.fromEntries(
		Object.entries(COLUMNS).map(([section, base]) => {
			const items = (rows[section as keyof Sections] ?? []) as Record<
				string,
				unknown
			>[];
			const keys = [
				...new Set([...base, ...items.flatMap((item) => Object.keys(item))]),
			];
			const column = (key: string) => [
				key,
				items.map((item) => item[key] ?? null),
			];
			if (section !== "links")
				return [section, Object.fromEntries(keys.map(column))];
			return [
				section,
				{
					...Object.fromEntries(
						keys.filter((key) => !EXTRA_PORT.test(key)).map(column),
					),
					ports: Object.fromEntries(
						keys.filter((key) => EXTRA_PORT.test(key)).map(column),
					),
				},
			];
		}),
	);
	return { version_id: "v2", ...sections } as NetworkMap;
}

export function serveMap(map: NetworkMap) {
	const requested: URL[] = [];
	server.use(
		getGetNetworkMapMockHandler(({ request }) => {
			requested.push(new URL(request.url));
			return map;
		}),
	);
	return requested;
}

export const NETWORK = "/projects/gb/networks/zonal";

export async function openMap(path = `${NETWORK}/map`, browser = false) {
	const rendered = await renderWithRouter({ initialLocation: path, browser });
	await screen.findByTestId("map");
	return rendered;
}

export function field(
	name: string,
	overrides: Partial<FieldDescription> = {},
): FieldDescription {
	const [template] = getGetFrameworkComponentTypeResponseMock().fields;
	return {
		...(template as FieldDescription),
		name,
		display_name: name,
		unit: null,
		default: null,
		required: false,
		is_output: false,
		value_type: "float",
		series_support: "none",
		curve: null,
		references: null,
		default_rank: 1,
		group: "basics",
		paired_input: null,
		...overrides,
	};
}

export function serveNetwork(components?: {
	fields: Record<string, FieldDescription[]>;
	rows: Record<string, ComponentBody[]>;
	ports?: Record<string, PortFamily[]>;
}) {
	const listed: URL[] = [];
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: "v2",
				framework: "pypsa",
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: 1,
				title: "",
			}),
		),
	);
	if (components === undefined) return listed;
	const { fields, rows, ports = {} } = components;
	server.use(
		getGetNetworkSeriesIndexMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			series: {},
		})),
		getListFrameworkComponentTypesMockHandler({ items: PYPSA }),
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type:
				PYPSA.find((each) => each.url_token === params.type)?.component_type ??
				String(params.type),
			url_token: String(params.type),
			fields: fields[String(params.type)] ?? [],
			display: {
				glyph: "node",
				rank: 0,
				visibility: "always",
				section: { slug: "other", rank: 0 },
				parent: null,
			},
			port_families: ports[String(params.type)] ?? [],
			referenced_by: [],
		})),
		getListComponentsMockHandler(({ request, params }) => {
			const url = new URL(request.url);
			listed.push(url);
			const items = rows[String(params.type)] ?? [];
			return {
				version_id: url.searchParams.get("version") ?? "v2",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	return listed;
}
