import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { HttpResponse, http } from "msw";
import type { ReactNode } from "react";
import { expect, test } from "vitest";
import { DRAFT_STORE, draftKey, loadDraft } from "@/features/drafts/store";
import { useDraftMap } from "@/features/map/use-draft-map";
import { storeInIndexedDb } from "@/test/indexed-db";
import { field, networkMap, serveMap, serveNetwork } from "@/test/network-map";
import { renderHook, waitFor } from "@/test/render";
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

function arrange(record?: Record<string, unknown>) {
	serveNetwork({
		fields: {
			lines: [naming("bus0", "Bus"), naming("bus1", "Bus")],
			loads: [naming("bus", "Bus")],
		},
		rows: {},
	});
	const requested = serveMap(
		networkMap({
			buses: [
				{ name: "north", x: -2, y: 55 },
				{ name: "south", x: -1, y: 51 },
			],
			lines: [{ name: "n-s", bus0: "north", bus1: "south" }],
			loads: [{ name: "london", bus: "south", p_set: 812.5 }],
		}),
	);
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

async function render(enabled = true) {
	await loadDraft("gb", "zonal");
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return renderHook(() => useDraftMap("gb", "zonal", enabled), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});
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
	arrange({ baseVersion: "v2", entries: [RENAME] });

	// Act
	const { result } = await render(false);

	// Assert
	expect(result.current).toEqual({ status: "saved" });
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
	server.use(
		http.get("*/projects/:project/networks/:name/map", () =>
			HttpResponse.json(
				{ type: "/problems/storage-unavailable", title: "Unavailable" },
				{ status: 503 },
			),
		),
	);

	// Act
	const { result } = await render();

	// Assert
	await waitFor(() => expect(result.current.status).toBe("failed"));
});
