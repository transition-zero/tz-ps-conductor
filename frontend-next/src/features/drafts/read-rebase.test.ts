import { QueryClient } from "@tanstack/react-query";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { readRebase } from "@/features/drafts/read-rebase";
import type { DraftRecord } from "@/features/drafts/record";
import { server } from "@/test/server";

// Each component's p_max_pu at the draft's base and at the target. Z2's changed at v8;
// a save renamed Z3 to Z4 there, its series unchanged.
const HELD: Record<string, Record<string, number[]>> = {
	v7: { Z1: [1, 2], Z2: [1, 2], Z3: [5, 6] },
	v8: { Z1: [1, 2], Z2: [1, 3], Z4: [5, 6] },
};

const RECORD: DraftRecord = {
	baseVersion: "v7",
	entries: [],
	series: {
		generators: {
			p_max_pu: { Z1: { "0": "9" }, Z2: { "0": "9" }, Z4: { "0": "9" } },
		},
	},
	seriesBaseNames: { generators: { Z4: "Z3" } },
};

beforeEach(() => {
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: new URL(request.url).searchParams.get("version") ?? "v8",
				status: "not_run",
				timesteps: ["a", "b"],
				component_counts: { generators: 3 },
			}),
		),
		getListComponentsMockHandler(() => {
			const items = ["Z1", "Z2", "Z4"].map(
				(name) => ({ component_type: "Generator", name }) as ComponentBody,
			);
			return {
				version_id: "v8",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
		getGetNetworkSeriesMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			const version = asked.get("version") ?? "v8";
			const held = HELD[version] ?? {};
			return {
				version_id: version,
				timesteps: ["a", "b"],
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							asked
								.getAll("component")
								.flatMap((name) =>
									held[name] === undefined ? [] : [[name, held[name]]],
								),
						),
					},
				},
			};
		}),
	);
});

const marks = (rebase: Awaited<ReturnType<typeof readRebase>>) =>
	Object.fromEntries(
		rebase.series.map((item) => [item.key.component, item.changed]),
	);

test("each edited series is read at its base and at the target, under its name at the base, and marked same or differs", async () => {
	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
	);

	// Assert
	expect(marks(rebase)).toEqual({ Z1: "same", Z2: "differs", Z4: "same" });
});

function notFound() {
	return HttpResponse.json(
		{
			type: "/problems/version-not-found",
			title: "Not found",
			status: 404,
			detail: "No such version.",
		},
		{ status: 404 },
	);
}

test("a series the server will not read at the base is left unknown", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== "v7") {
				return {
					version_id: "v8",
					timesteps: ["a", "b"],
					series: { generators: { p_max_pu: { ...HELD.v8 } } },
				};
			}
			throw notFound();
		}),
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
	);

	// Assert
	expect(marks(rebase)).toEqual({
		Z1: "unknown",
		Z2: "unknown",
		Z4: "unknown",
	});
});

function baseGone() {
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v7") {
				throw HttpResponse.json(
					{
						type: "/problems/version-not-found",
						title: "Not found",
						status: 404,
						detail: "No such version.",
					},
					{ status: 404 },
				);
			}
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: version ?? "v8",
				status: "not_run",
				timesteps: ["a", "b"],
				component_counts: { generators: 3 },
			});
		}),
	);
}

test("a base the server no longer holds, with only the axis's length and ends stored, leaves each series out as unverified even when they match", async () => {
	// Arrange
	baseGone();

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{ ...RECORD, seriesBaseAxis: { count: 2, first: "a", last: "b" } },
	);

	// Assert
	expect(rebase.series.map((item) => item.dropped)).toEqual([
		"axis-unverified",
		"axis-unverified",
		"axis-unverified",
	]);
});

test("a base the server no longer holds, with no axis stored, leaves each series out as unverified", async () => {
	// Arrange
	baseGone();

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
	);

	// Assert
	expect(rebase.series.map((item) => item.dropped)).toEqual([
		"axis-unverified",
		"axis-unverified",
		"axis-unverified",
	]);
});

test("a target that retires while its series are read is planned again on the version after it", async () => {
	// Arrange
	let latest = "v8";
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			const version = asked ?? latest;
			if (asked === null) latest = "v9";
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: version,
				status: "not_run",
				timesteps: ["a", "b"],
				component_counts: { generators: 3 },
			});
		}),
		getGetNetworkSeriesMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			const version = asked.get("version") ?? latest;
			if (version === "v8") throw notFound();
			const held = HELD[version === "v9" ? "v8" : version] ?? {};
			return {
				version_id: version,
				timesteps: ["a", "b"],
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							asked
								.getAll("component")
								.flatMap((name) =>
									held[name] === undefined ? [] : [[name, held[name]]],
								),
						),
					},
				},
			};
		}),
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
	);

	// Assert
	expect(rebase.target).toBe("v9");
	expect(marks(rebase)).toEqual({ Z1: "same", Z2: "differs", Z4: "same" });
});

test("the series of many attributes are read a few at a time, not all at once", async () => {
	// Arrange
	const attributes = Array.from({ length: 10 }, (_, index) => `a${index}`);
	let inFlight = 0;
	let most = 0;
	server.use(
		getGetNetworkSeriesMockHandler(async ({ request }) => {
			inFlight += 1;
			most = Math.max(most, inFlight);
			await delay(20);
			inFlight -= 1;
			return {
				version_id: new URL(request.url).searchParams.get("version") ?? "v8",
				timesteps: ["a", "b"],
				series: {},
			};
		}),
	);
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {
			generators: Object.fromEntries(
				attributes.map((attribute) => [attribute, { Z1: { "0": "9" } }]),
			),
		},
	};

	// Act
	await readRebase(new QueryClient(), { project: "gb", name: "zonal" }, record);

	// Assert
	expect(most).toBeGreaterThan(1);
	expect(most).toBeLessThanOrEqual(4);
});
