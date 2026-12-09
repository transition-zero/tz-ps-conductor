import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse, http } from "msw";
import type { ReactNode } from "react";
import { expect, onTestFinished, test } from "vitest";
import { componentTypeQueryOptions } from "@/features/components/utils";
import { DRAFT_STORE, draftKey, loadDraft } from "@/features/drafts/store";
import { useDraftMap } from "@/features/map/use-draft-map";
import { problemOf } from "@/lib/errors";
import { indexedDbReads, storeInIndexedDb } from "@/test/indexed-db";
import {
	buildColumnsBody,
	field,
	networkMap,
	serveMap,
	serveNetwork,
} from "@/test/network-map";
import { act, renderHook, waitFor } from "@/test/render";
import { server } from "@/test/server";

const naming = (name: string, componentType: string): FieldDescription =>
	field(name, {
		value_type: "string",
		references: {
			kind: "component",
			component_types: [componentType],
			type_from_field: null,
			component_type: null,
			strength: null,
			also_catalogue: false,
		},
	});

const MAP = networkMap({
	buses: [
		{ name: "north", x: -2, y: 55 },
		{ name: "south", x: -1, y: 51 },
	],
	lines: [{ name: "n-s", bus0: "north", bus1: "south" }],
	loads: [{ name: "london", bus: "south", p_set: 812.5 }],
});

const MAP_URL = "*/projects/:project/networks/:name/components\\:columns";

const unavailable = () =>
	HttpResponse.json(
		{ type: "/problems/storage-unavailable", title: "Unavailable" },
		{ status: 503 },
	);

function serveNetworkAt(version: string, framework = "pypsa") {
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: version,
				framework,
			}),
		),
	);
}

function watchFrameworks() {
	const requested: string[] = [];
	const listener = ({ request }: { request: Request }) => {
		if (new URL(request.url).pathname.includes("/frameworks/"))
			requested.push(request.url);
	};
	server.events.on("request:start", listener);
	onTestFinished(() => server.events.removeListener("request:start", listener));
	return requested;
}

function arrange(record?: Record<string, unknown>) {
	serveNetwork({
		fields: {
			lines: [naming("bus0", "Bus"), naming("bus1", "Bus")],
			loads: [naming("bus", "Bus")],
		},
		rows: {},
	});
	const requested = serveMap(MAP);
	if (record !== undefined)
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			series: {},
			...record,
		});
	return requested;
}

const RENAME = {
	op: "update",
	type: "buses",
	name: "south",
	patch: { name: "city" },
	before: { name: "south" },
};

const MOVE = {
	op: "update",
	type: "buses",
	name: "south",
	patch: { x: 0 },
	before: { x: -1 },
};

async function render(enabled = true) {
	if (enabled) await loadDraft("gb", "zonal");
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const rendered = renderHook(() => useDraftMap("gb", "zonal", enabled), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});
	return { client, ...rendered };
}

test("the draft comes out on its base map, a rename following into the lines", async () => {
	// Arrange
	const requested = arrange({ baseVersion: "v2", entries: [RENAME] });

	// Act
	const { result } = await render();

	// Assert
	await waitFor(() => expect(result.current.status).toBe("drafted"));
	if (result.current.status !== "drafted") return;
	const { map, changes } = result.current.data;
	expect(map.buses.name).toEqual(["city", "north"]);
	expect(map.lines.bus1).toEqual(["city"]);
	expect(map.loads.bus).toEqual(["city"]);
	expect(map.loads.p_set).toEqual([812.5]);
	expect(changes.buses.get("city")).toEqual({
		status: "updated",
		key: "south",
	});
	expect(requested.map((url) => url.searchParams.get("version"))).toEqual([
		"v2",
	]);
});

test("with no draft the saved map is drawn", async () => {
	// Arrange
	const requested = arrange();

	// Act
	const { result } = await render();

	// Assert
	expect(result.current).toEqual({ status: "saved" });
	expect(requested).toEqual([]);
});

test("on an earlier version the draft is not read", async () => {
	// Arrange
	const requested = arrange({ baseVersion: "v2", entries: [RENAME] });
	const before = indexedDbReads();

	// Act
	const { result } = await render(false);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

	// Assert
	expect(result.current).toEqual({ status: "saved" });
	expect(indexedDbReads()).toBe(before);
	expect(requested).toEqual([]);
});

test("a draft on a version since replaced is stale", async () => {
	// Arrange
	const requested = arrange({ baseVersion: "v1", entries: [RENAME] });

	// Act
	const { result } = await render();

	// Assert
	await waitFor(() => expect(result.current).toEqual({ status: "stale" }));
	expect(requested).toEqual([]);
});

test("a draft whose series rest on another version is stale", async () => {
	// Arrange
	arrange({
		baseVersion: "v2",
		seriesBaseVersion: "v1",
		entries: [RENAME],
	});

	// Act
	const { result } = await render();

	// Assert
	await waitFor(() => expect(result.current).toEqual({ status: "stale" }));
});

test("a map that cannot be read fails", async () => {
	// Arrange
	arrange({ baseVersion: "v2", entries: [RENAME] });
	server.use(http.get(MAP_URL, unavailable));

	// Act
	const { result } = await render();

	// Assert
	await waitFor(() => expect(result.current.status).toBe("failed"));
});

test("a draft whose base map failed turns stale once another tab saves", async () => {
	// Arrange
	arrange({ baseVersion: "v2", entries: [RENAME] });
	server.use(http.get(MAP_URL, unavailable));
	const { client, result } = await render();
	await waitFor(() => expect(result.current.status).toBe("failed"));

	// Act
	serveNetworkAt("v3");
	await act(async () =>
		client.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	await waitFor(() => expect(result.current).toEqual({ status: "stale" }));
});

test("a network with no map fails with the map's own problem and reads no types", async () => {
	// Arrange
	arrange({ baseVersion: "v2", entries: [RENAME] });
	serveNetworkAt("v2", "calliope");
	server.use(
		http.get(MAP_URL, () =>
			HttpResponse.json(
				{
					type: "/problems/unknown-component-type",
					title: "Unknown component type",
				},
				{ status: 422 },
			),
		),
	);
	const frameworks = watchFrameworks();

	// Act
	const { result } = await render();

	// Assert
	await waitFor(() => expect(result.current.status).toBe("failed"));
	if (result.current.status !== "failed") return;
	expect(problemOf(result.current.error)?.type).toBe(
		"/problems/unknown-component-type",
	);
	expect(frameworks).toEqual([]);
});

test("a draft that renames nothing draws though a type cannot be described", async () => {
	// Arrange
	arrange({ baseVersion: "v2", entries: [MOVE] });
	server.use(
		http.get(
			"*/frameworks/:framework/component-types/transformers",
			unavailable,
		),
	);

	// Act
	const { client, result } = await render();
	await waitFor(() =>
		expect(
			client.getQueryState(
				componentTypeQueryOptions("pypsa", "transformers").queryKey,
			)?.status,
		).toBe("error"),
	);

	// Assert
	expect(result.current.status).toBe("drafted");
	if (result.current.status !== "drafted") return;
	expect(result.current.data.map.buses.x).toEqual([-2, 0]);
});

test("a rename fails while a type cannot be described", async () => {
	// Arrange
	arrange({ baseVersion: "v2", entries: [RENAME] });
	server.use(
		http.get(
			"*/frameworks/:framework/component-types/transformers",
			unavailable,
		),
	);

	// Act
	const { result } = await render();

	// Assert
	await waitFor(() => expect(result.current.status).toBe("failed"));
});

test("a failed read is tried again", async () => {
	// Arrange
	arrange({ baseVersion: "v2", entries: [RENAME] });
	let failing = true;
	server.use(
		http.get(MAP_URL, ({ request }) =>
			failing
				? unavailable()
				: HttpResponse.json(buildColumnsBody(MAP, new URL(request.url))),
		),
	);
	const { result } = await render();
	await waitFor(() => expect(result.current.status).toBe("failed"));
	failing = false;

	// Act
	act(() => {
		if (result.current.status === "failed") result.current.retry();
	});

	// Assert
	await waitFor(() => expect(result.current.status).toBe("drafted"));
});

const NETWORK_KEY = getGetNetworkQueryKey("gb", "zonal");

async function failNetworkRefetch(client: QueryClient) {
	server.use(http.get("*/projects/:project/networks/:name", unavailable));
	await act(async () => client.invalidateQueries({ queryKey: NETWORK_KEY }));
	await waitFor(() =>
		expect(client.getQueryState(NETWORK_KEY)?.status).toBe("error"),
	);
}

test("a drawn draft stays drawn when the network's refetch fails", async () => {
	// Arrange
	arrange({ baseVersion: "v2", entries: [RENAME] });
	const { client, result } = await render();
	await waitFor(() => expect(result.current.status).toBe("drafted"));

	// Act
	await failNetworkRefetch(client);

	// Assert
	expect(result.current.status).toBe("drafted");
});

test("a stale draft stays stale when the network's refetch fails", async () => {
	// Arrange
	arrange({ baseVersion: "v1", entries: [RENAME] });
	const { client, result } = await render();
	await waitFor(() => expect(result.current).toEqual({ status: "stale" }));

	// Act
	await failNetworkRefetch(client);

	// Assert
	expect(result.current).toEqual({ status: "stale" });
});

test("a drawn rename stays drawn when a type's refetch fails", async () => {
	// Arrange
	arrange({ baseVersion: "v2", entries: [RENAME] });
	const { client, result } = await render();
	await waitFor(() => expect(result.current.status).toBe("drafted"));
	const { queryKey } = componentTypeQueryOptions("pypsa", "transformers");
	server.use(
		http.get(
			"*/frameworks/:framework/component-types/transformers",
			unavailable,
		),
	);

	// Act
	await act(async () => client.invalidateQueries({ queryKey }));
	await waitFor(() =>
		expect(client.getQueryState(queryKey)?.status).toBe("error"),
	);

	// Assert
	expect(result.current.status).toBe("drafted");
});
