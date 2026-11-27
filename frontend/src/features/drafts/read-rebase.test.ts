import { QueryClient } from "@tanstack/react-query";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentTypeDescription,
	FieldReference,
	ReferenceStrength,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { overlayRows } from "@/features/drafts/draft";
import { readRebase } from "@/features/drafts/read-rebase";
import { applyRebase, createsTaken } from "@/features/drafts/rebase";
import type { DraftRecord } from "@/features/drafts/record";
import { axisFingerprint } from "@/features/drafts/series-draft";
import { createQueryClient } from "@/lib/query-client";
import { field, GENERIC, GRID, type } from "@/test/components";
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
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: String(params.type),
			url_token: String(params.type),
			display: GENERIC,
			fields: [],
			port_families: [],
			referenced_by: [],
		})),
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
		{ ...RECORD, seriesBaseAxis: axisFingerprint(["a", "b"]) },
	);

	// Assert
	expect(marks(rebase)).toEqual({
		Z1: "unknown",
		Z2: "unknown",
		Z4: "unknown",
	});
});

function baseGone(timesteps = ["a", "b"]) {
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
				timesteps,
				component_counts: { generators: 3 },
			});
		}),
	);
}

test("a base the server no longer holds counts its stored axis as changed where a label boundary moved across a NUL character", async () => {
	// Arrange
	baseGone(["s", "a", "\0b", "e"]);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{ ...RECORD, seriesBaseAxis: axisFingerprint(["s", "a\0", "b", "e"]) },
	);

	// Assert
	expect(rebase.series.map((item) => item.dropped)).toEqual([
		"axis-changed",
		"axis-changed",
		"axis-changed",
	]);
});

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

function unreadable() {
	return HttpResponse.json(
		{
			type: "/problems/stored-network-unreadable",
			title: "Stored network cannot be read",
			status: 500,
			detail: "A stored network cannot be read by this deployment's model.",
		},
		{ status: 500 },
	);
}

test("a base this deployment cannot read is matched by the stored axis, and its series left uncompared", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v7") throw unreadable();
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

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{ ...RECORD, seriesBaseAxis: axisFingerprint(["a", "b"]) },
	);

	// Assert
	expect(rebase.series.map((item) => item.dropped)).toEqual([
		undefined,
		undefined,
		undefined,
	]);
	expect(marks(rebase)).toEqual({
		Z1: "unknown",
		Z2: "unknown",
		Z4: "unknown",
	});
});

test("series this deployment cannot read at the base are left unknown", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v7") {
				throw unreadable();
			}
			return {
				version_id: "v8",
				timesteps: ["a", "b"],
				series: { generators: { p_max_pu: { ...HELD.v8 } } },
			};
		}),
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{ ...RECORD, seriesBaseAxis: axisFingerprint(["a", "b"]) },
	);

	// Assert
	expect(marks(rebase)).toEqual({
		Z1: "unknown",
		Z2: "unknown",
		Z4: "unknown",
	});
});

test("series the server fails to read at the target fail the plan", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v8") {
				throw unreadable();
			}
			return {
				version_id: "v7",
				timesteps: ["a", "b"],
				series: { generators: { p_max_pu: { ...HELD.v7 } } },
			};
		}),
	);

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
	);

	// Assert
	await expect(reading).rejects.toMatchObject({ status: 500 });
});

// Ten attributes of one series each; the target read of `a0` fails at once, every
// other read answers only once its request is aborted, or after a second, so a plan
// that never aborts them fails the test rather than hangs it.
function oneAttributeFails(log: {
	started: string[];
	inFlight: number;
	most: number;
}) {
	server.use(
		getGetNetworkSeriesMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams;
			const attribute = asked.get("attribute") ?? "";
			const version = asked.get("version") ?? "v8";
			log.started.push(attribute);
			log.inFlight += 1;
			log.most = Math.max(log.most, log.inFlight);
			try {
				if (attribute === "a0" && version === "v8") throw unreadable();
				await Promise.race([
					delay(1000),
					new Promise((resolve) =>
						request.signal.addEventListener("abort", resolve),
					),
				]);
				return { version_id: version, timesteps: ["a", "b"], series: {} };
			} finally {
				log.inFlight -= 1;
			}
		}),
	);
}

const TEN_ATTRIBUTES: DraftRecord = {
	baseVersion: "v7",
	entries: [],
	series: {
		generators: Object.fromEntries(
			Array.from({ length: 10 }, (_, index) => [
				`a${index}`,
				{ Z1: { "0": "9" } },
			]),
		),
	},
};

test("a plan whose read of one attribute fails starts no further read, and leaves none in flight for a retry to overlap", async () => {
	// Arrange
	const log = { started: [] as string[], inFlight: 0, most: 0 };
	oneAttributeFails(log);
	const place = { project: "gb", name: "zonal" };

	// Act
	await expect(
		readRebase(new QueryClient(), place, TEN_ATTRIBUTES),
	).rejects.toMatchObject({ status: 500 });
	const startedByFailed = [...new Set(log.started)];
	const inFlightAfterFailure = log.inFlight;
	await delay(100);

	// Assert
	expect(inFlightAfterFailure).toBe(0);
	expect(startedByFailed).toContain("a0");
	expect(new Set(log.started)).toEqual(new Set(startedByFailed));
	expect(startedByFailed.every((each) => ["a0", "a1"].includes(each))).toBe(
		true,
	);
});

test("a plan's reads stop when its signal aborts", async () => {
	// Arrange
	const log = { started: [] as string[], inFlight: 0, most: 0 };
	oneAttributeFails(log);
	const record: DraftRecord = {
		...TEN_ATTRIBUTES,
		series: {
			generators: Object.fromEntries(
				Object.entries(TEN_ATTRIBUTES.series.generators ?? {}).filter(
					([attribute]) => attribute !== "a0",
				),
			),
		},
	};
	const controller = new AbortController();

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
		controller.signal,
	);
	await until(() => log.started.length > 0, reading);
	controller.abort();
	await expect(reading).rejects.toBeDefined();
	await delay(100);

	// Assert
	expect(new Set(log.started).size).toBeLessThanOrEqual(2);
});

// A plan that settles first fails the wait with its own outcome.
async function until(done: () => boolean, plan: Promise<unknown>) {
	let settled = false;
	const settle = () => {
		settled = true;
	};
	plan.then(settle, settle);
	while (!done()) {
		if (settled) {
			await plan;
			throw new Error("The plan settled before the wait was over.");
		}
		await delay(1);
	}
}

test("a zero and a negative zero are the same value", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version") ?? "v8";
			// As text: JSON.stringify writes -0 as 0, and the server writes -0.0.
			throw new HttpResponse(
				`{"version_id":"${version}","timesteps":["a","b"],"series":{"generators":{"p_max_pu":{"Z1":[${version === "v7" ? "0.0" : "-0.0"},2]}}}}`,
				{ headers: { "Content-Type": "application/json" } },
			);
		}),
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{ ...RECORD, series: { generators: { p_max_pu: { Z1: { "0": "9" } } } } },
	);

	// Assert
	expect(marks(rebase)).toEqual({ Z1: "same" });
});

test("a type the draft only removes series of is read at the target, so its removals are carried", async () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { Z1: true } } },
	};

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	expect(rebase.series).toEqual([
		expect.objectContaining({ outcome: "carried" }),
	]);
	expect(applyRebase(record, rebase, new Map())?.seriesRemoved).toEqual({
		generators: { p_max_pu: { Z1: true } },
	});
});

test("a series removal is compared at its base and the target, so one another save replaced is flagged, not carried as the same", async () => {
	// Arrange
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { Z1: true, Z2: true } } },
	};

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	expect(marks(rebase)).toEqual({ Z1: "same", Z2: "differs" });
	expect(
		rebase.series.find((item) => item.key.component === "Z2"),
	).toMatchObject({ outcome: "flagged" });
});

test("series whose base is the target are all the same, read from nowhere", async () => {
	// Arrange
	let reads = 0;
	const asked: (string | null)[] = [];
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			reads += 1;
			return { version_id: "v8", timesteps: ["a", "b"], series: {} };
		}),
		getGetNetworkMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			asked.push(version);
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

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{ ...RECORD, seriesBaseVersion: "v8", seriesBaseNames: undefined },
	);

	// Assert
	expect(marks(rebase)).toEqual({ Z1: "same", Z2: "same", Z4: "same" });
	expect(reads).toBe(0);
	expect(asked).toEqual([null]);
});

test("a type the draft edits only the series of is read without its results, so unreadable results cannot fail the plan", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("outputs") === "true") {
				throw unreadable();
			}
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
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
	);

	// Assert
	expect(marks(rebase)).toEqual({ Z1: "same", Z2: "differs", Z4: "same" });
});

// 120 components a save renamed from a name four times as long, so the base names
// alone would split into more parts than the target names.
const LONG = "x".repeat(150);
const MANY = Array.from({ length: 120 }, (_, index) => `G${index}`);
const RENAMED: DraftRecord = {
	baseVersion: "v7",
	entries: [],
	series: {
		generators: {
			p_max_pu: Object.fromEntries(MANY.map((name) => [name, { "0": "9" }])),
		},
	},
	seriesBaseNames: {
		generators: Object.fromEntries(
			MANY.map((name) => [name, `${LONG}${name}`]),
		),
	},
};

function serveMany(
	parts: { version: string; count: number }[],
	hold: (version: string, part: number) => Promise<void> = async () => {},
) {
	server.use(
		getListComponentsMockHandler(() => {
			const items = MANY.map(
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
		getGetNetworkSeriesMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams;
			const version = asked.get("version") ?? "v8";
			const names = asked.getAll("component");
			const part = parts.filter((each) => each.version === version).length;
			parts.push({ version, count: names.length });
			await hold(version, part);
			return {
				version_id: version,
				timesteps: ["a", "b"],
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							names.map((each) => [
								each,
								version === "v8" && each === "G7" ? [1, 3] : [1, 2],
							]),
						),
					},
				},
			};
		}),
	);
}

test("the base and the target are read in the same parts, and each series is compared as before", async () => {
	// Arrange
	const parts: { version: string; count: number }[] = [];
	serveMany(parts);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RENAMED,
	);

	// Assert
	const counts = (version: string) =>
		parts.filter((each) => each.version === version).map((each) => each.count);
	expect(counts("v7").length).toBeGreaterThan(1);
	expect(counts("v8")).toEqual(counts("v7"));
	expect(marks(rebase)).toEqual(
		Object.fromEntries(
			MANY.map((name) => [name, name === "G7" ? "differs" : "same"]),
		),
	);
});

test("a part is compared and released before the next is read", async () => {
	// Arrange
	const parts: { version: string; count: number }[] = [];
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	serveMany(parts, (version, part) =>
		version === "v8" && part === 0 ? released : Promise.resolve(),
	);

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RENAMED,
	);
	let whileHeld: number;
	try {
		await until(() => parts.length >= 2, reading);
		await delay(50);
		whileHeld = parts.length;
	} finally {
		release();
	}
	await reading;

	// Assert
	expect(whileHeld).toBe(2);
});

function status(code: number, type: string) {
	return HttpResponse.json(
		{ type, title: "Problem", status: code, detail: "Detail." },
		{ status: code },
	);
}

function networkAtBase(answer: () => unknown) {
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v7") return answer() as never;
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

test("series edits only on components the draft itself deletes read nothing at the base, so a base that cannot be read now does not fail the plan", async () => {
	// Arrange
	networkAtBase(() => {
		throw status(429, "/problems/too-many-requests");
	});
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "Z1",
				cascade: false,
				referrers: [],
			},
		],
		series: { generators: { p_max_pu: { Z1: { "0": "9" } } } },
	};

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	expect(rebase.series).toMatchObject([
		{ outcome: "dropped", dropped: "already-deleted" },
	]);
});

test("a 500 that is not the stored-network problem fails the plan, as a base read", async () => {
	// Arrange
	networkAtBase(() => {
		throw status(500, "/problems/internal-error");
	});

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{ ...RECORD, seriesBaseAxis: axisFingerprint(["a", "b"]) },
	);

	// Assert
	await expect(reading).rejects.toMatchObject({ status: 500 });
});

test("a draft of series removals alone over a base the server no longer holds keeps them, flagged as uncompared", async () => {
	// Arrange
	networkAtBase(() => {
		throw notFound();
	});
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { Z1: true } } },
	};

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	expect(rebase.series).toEqual([
		expect.objectContaining({ outcome: "flagged", changed: "unknown" }),
	]);
	expect(applyRebase(record, rebase, new Map())?.seriesRemoved).toEqual({
		generators: { p_max_pu: { Z1: true } },
	});
});

test("a series removal is compared with the target like an edit, so a base that fails to read fails the plan", async () => {
	// Arrange
	networkAtBase(() => {
		throw status(500, "/problems/internal-error");
	});
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { Z1: true } } },
	};

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	await expect(reading).rejects.toMatchObject({ status: 500 });
});

test("a 500 that is not the stored-network problem fails the plan, as a series read at the base", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v7") {
				throw status(500, "/problems/internal-error");
			}
			return { version_id: "v8", timesteps: ["a", "b"], series: {} };
		}),
	);

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
	);

	// Assert
	await expect(reading).rejects.toMatchObject({ status: 500 });
});

test("a base retired between its network read and its series read keeps the axis it matched label by label, a count and ends alone no longer leaving each series out", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v7") {
				throw notFound();
			}
			return { version_id: "v8", timesteps: ["a", "b"], series: {} };
		}),
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{ ...RECORD, seriesBaseAxis: { count: 2, first: "a", last: "b" } },
	);

	// Assert
	expect(rebase.axis).toEqual(axisFingerprint(["a", "b"]));
	expect(rebase.series.map((item) => item.dropped)).toEqual([
		undefined,
		undefined,
		undefined,
	]);
	expect(marks(rebase)).toEqual({
		Z1: "unknown",
		Z2: "unknown",
		Z4: "unknown",
	});
});

test("a series read at the target that fails with any other 4xx fails the plan", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v8") {
				throw status(429, "/problems/too-many-requests");
			}
			return {
				version_id: "v7",
				timesteps: ["a", "b"],
				series: { generators: { p_max_pu: { ...HELD.v7 } } },
			};
		}),
	);

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
	);

	// Assert
	await expect(reading).rejects.toMatchObject({ status: 429 });
});

test("a target read that fails at once aborts the slow base reads beside it, starts no further attribute, and surfaces its own error", async () => {
	// Arrange
	const log = { started: [] as string[], endedBy: [] as string[] };
	server.use(
		getGetNetworkSeriesMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams;
			const attribute = asked.get("attribute") ?? "";
			const version = asked.get("version") ?? "v8";
			log.started.push(attribute);
			if (attribute === "a0" && version === "v8") {
				throw status(500, "/problems/internal-error");
			}
			if (version === "v7") {
				log.endedBy.push(
					await Promise.race([
						delay(500).then(() => "timer"),
						new Promise<string>((resolve) =>
							request.signal.addEventListener("abort", () => resolve("abort")),
						),
					]),
				);
			}
			return { version_id: version, timesteps: ["a", "b"], series: {} };
		}),
	);

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		TEN_ATTRIBUTES,
	);

	// Assert
	await expect(reading).rejects.toMatchObject({ status: 500 });
	expect(log.endedBy.length).toBeGreaterThan(0);
	expect(log.endedBy.every((how) => how === "abort")).toBe(true);
	expect(log.started.every((each) => ["a0", "a1"].includes(each))).toBe(true);
});

test("closing the plan during the read of the base network aborts that read, and a plan already closed starts none", async () => {
	// Arrange
	let seen = false;
	let endedBy = "";
	const aborted = new AbortController();
	server.use(
		getGetNetworkMockHandler(async ({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v7") {
				seen = true;
				endedBy = await Promise.race([
					delay(500).then(() => "timer"),
					new Promise<string>((resolve) =>
						request.signal.addEventListener("abort", () => resolve("abort")),
					),
				]);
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
	const record = { ...RECORD, seriesBaseAxis: axisFingerprint(["a", "b"]) };

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
		aborted.signal,
	);
	await until(() => seen, reading);
	aborted.abort();
	await expect(reading).rejects.toBeDefined();
	await delay(50);
	seen = false;
	await expect(
		readRebase(
			new QueryClient(),
			{ project: "gb", name: "zonal" },
			record,
			aborted.signal,
		),
	).rejects.toBeDefined();

	// Assert
	expect(endedBy).toBe("abort");
	expect(seen).toBe(false);
});

test("a series edit to a component the draft deletes is not read, though the target holds it", async () => {
	// Arrange
	const asked = new Set<string>();
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const params = new URL(request.url).searchParams;
			for (const name of params.getAll("component")) asked.add(name);
			return {
				version_id: params.get("version") ?? "v8",
				timesteps: ["a", "b"],
				series: {},
			};
		}),
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{
			...RECORD,
			entries: [
				{
					op: "delete",
					type: "generators",
					name: "Z2",
					cascade: false,
					referrers: [],
				},
			],
		},
	);

	// Assert
	expect([...asked].sort()).toEqual(["Z1", "Z3", "Z4"]);
	expect(
		rebase.series.find((item) => item.key.component === "Z2"),
	).toMatchObject({ dropped: "already-deleted" });
});

test("a series edit to a component a dropped cascade delete listed is still read and kept", async () => {
	// Arrange
	const asked = new Set<string>();
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const params = new URL(request.url).searchParams;
			for (const name of params.getAll("component")) asked.add(name);
			return {
				version_id: params.get("version") ?? "v8",
				timesteps: ["a", "b"],
				series: {},
			};
		}),
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{
			...RECORD,
			entries: [
				{
					op: "delete",
					type: "buses",
					name: "B",
					cascade: true,
					referrers: [{ type: "generators", name: "Z1" }],
				},
			],
		},
	);

	// Assert
	expect(asked.has("Z1")).toBe(true);
	const z1 = rebase.series.find((item) => item.key.component === "Z1");
	expect(z1).toBeDefined();
	expect(z1?.dropped).toBeUndefined();
});

async function planCascadeWithZ1(z1: Record<string, string>) {
	serveCascade({
		buses: [{ name: "B" }],
		generators: [{ name: "Z1", ...z1 }, { name: "Z2" }, { name: "Z4" }],
	});
	return readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{
			...RECORD,
			entries: [
				{
					op: "delete",
					type: "buses",
					name: "B",
					cascade: true,
					referrers: [{ type: "generators", name: "Z1" }],
				},
			],
		},
	);
}

test("a cascade the target holds takes a referrer's series edit while the referrer's bus names its root", async () => {
	// Act
	const rebase = await planCascadeWithZ1({ bus: "B" });

	// Assert
	expect(
		rebase.series.find((item) => item.key.component === "Z1"),
	).toMatchObject({ dropped: "already-deleted" });
});

test("a cascade the target holds leaves a referrer's series edit when only a field of another type holds its root's name", async () => {
	// Act
	const rebase = await planCascadeWithZ1({ bus: "B2", carrier: "B" });

	// Assert
	const z1 = rebase.series.find((item) => item.key.component === "Z1");
	expect(z1).toBeDefined();
	expect(z1?.dropped).toBeUndefined();
});

test("closing during the read of the base network and reopening at once plans on the same client", async () => {
	// Arrange
	let reads = 0;
	server.use(
		getGetNetworkMockHandler(async ({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v7") {
				reads += 1;
				if (reads === 1) {
					await Promise.race([
						delay(2000),
						new Promise((resolve) =>
							request.signal.addEventListener("abort", resolve),
						),
					]);
				}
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
	const queryClient = createQueryClient();
	const place = { project: "gb", name: "zonal" };
	const first = new AbortController();
	const closed = readRebase(queryClient, place, RECORD, first.signal);
	closed.catch(() => undefined);
	await until(() => reads > 0, closed);

	// Act
	first.abort();
	const reopened = await readRebase(
		queryClient,
		place,
		RECORD,
		new AbortController().signal,
	);

	// Assert
	expect(marks(reopened)).toEqual({ Z1: "same", Z2: "differs", Z4: "same" });
});

test("closing the plan during the read of the target network aborts that read", async () => {
	// Arrange
	let seen = false;
	let endedBy = "";
	server.use(
		getGetNetworkMockHandler(async ({ request }) => {
			seen = true;
			endedBy = await Promise.race([
				delay(500).then(() => "timer"),
				new Promise<string>((resolve) =>
					request.signal.addEventListener("abort", () => resolve("abort")),
				),
			]);
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: "v8",
				status: "not_run",
				timesteps: ["a", "b"],
				component_counts: { generators: 3 },
			});
		}),
	);
	const controller = new AbortController();

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
		controller.signal,
	);
	await until(() => seen, reading);
	controller.abort();
	await expect(reading).rejects.toBeDefined();
	await delay(20);

	// Assert
	expect(endedBy).toBe("abort");
});

test("a plan already closed starts no read", async () => {
	// Arrange
	let requests = 0;
	server.use(
		getGetNetworkMockHandler(() => {
			requests += 1;
			return getGetNetworkResponseMock({ version_id: "v8", timesteps: [] });
		}),
		getListComponentsMockHandler(() => {
			requests += 1;
			return { version_id: "v8", items: [], total: 0, limit: null, offset: 0 };
		}),
	);
	const closed = new AbortController();
	closed.abort();

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
		closed.signal,
	);

	// Assert
	await expect(reading).rejects.toBeDefined();
	expect(requests).toBe(0);
});

const TWO_TYPES: DraftRecord = {
	...RECORD,
	entries: ["generators", "buses"].map((type) => ({
		op: "update" as const,
		type,
		name: "Z1",
		patch: { p_nom: 2 },
		before: { p_nom: 1 },
	})),
};

const typeOf = (request: Request) =>
	new URL(request.url).pathname.split("/").at(-1);

function targetNetwork(version: string | null) {
	return getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: version ?? "v8",
		status: "not_run",
		timesteps: ["a", "b"],
		component_counts: { generators: 3 },
	});
}

test("a base read refused for any reason but a gone base fails the plan", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v7") {
				throw HttpResponse.json(
					{
						type: "/problems/rate-limited",
						title: "Too many requests",
						status: 429,
						detail: "Slow down.",
					},
					{ status: 429 },
				);
			}
			return targetNetwork(version);
		}),
	);

	// Act
	const reading = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		RECORD,
	);

	// Assert
	await expect(reading).rejects.toBeDefined();
});

test("a version retired under the rows read aborts the sibling rows reads before the next attempt starts", async () => {
	// Arrange
	const events: string[] = [];
	let networkReads = 0;
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === null) {
				networkReads += 1;
				events.push(`attempt ${networkReads}`);
			}
			return targetNetwork(version);
		}),
		getListComponentsMockHandler(async ({ request }) => {
			if (networkReads === 1) {
				if (typeOf(request) === "generators") {
					await delay(50);
					throw notFound();
				}
				await new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, 300);
					request.signal.addEventListener("abort", () => {
						events.push("slow read aborted");
						clearTimeout(timer);
						resolve();
					});
				});
			}
			return { version_id: "v8", items: [], total: 0, limit: null, offset: 0 };
		}),
	);

	// Act
	await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		TWO_TYPES,
	);

	// Assert
	expect(events).toEqual(["attempt 1", "slow read aborted", "attempt 2"]);
});

test("the latest network is written to the cache once the plan is done, not while it reads", async () => {
	// Arrange
	const queryClient = new QueryClient();
	const key = getGetNetworkQueryOptions("gb", "zonal").queryKey;
	const during: unknown[] = [];
	let networkReads = 0;
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === null) networkReads += 1;
			return targetNetwork(version);
		}),
		getListComponentsMockHandler(() => {
			during.push(queryClient.getQueryData(key));
			return { version_id: "v8", items: [], total: 0, limit: null, offset: 0 };
		}),
	);

	// Act
	await readRebase(queryClient, { project: "gb", name: "zonal" }, TWO_TYPES);

	// Assert
	expect(networkReads).toBe(1);
	expect(during).toEqual([undefined, undefined]);
	expect(queryClient.getQueryData(key)).toMatchObject({ version_id: "v8" });
});

test("a newer network another reader caches while the plan reads is kept, not overwritten by the plan's", async () => {
	// Arrange
	const queryClient = new QueryClient();
	const key = getGetNetworkQueryOptions("gb", "zonal").queryKey;
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			targetNetwork(new URL(request.url).searchParams.get("version")),
		),
		getListComponentsMockHandler(() => {
			queryClient.setQueryData(key, targetNetwork("v9"));
			return { version_id: "v8", items: [], total: 0, limit: null, offset: 0 };
		}),
	);

	// Act
	const rebase = await readRebase(
		queryClient,
		{ project: "gb", name: "zonal" },
		TWO_TYPES,
	);

	// Assert
	expect(rebase.target).toBe("v8");
	expect(queryClient.getQueryData(key)).toMatchObject({ version_id: "v9" });
});

test("a description read that fails leaves none of its siblings in flight once the plan fails", async () => {
	// Arrange
	let inFlight = 0;
	server.use(
		getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
			inFlight += 1;
			try {
				if (params.type === "generators") throw notFound();
				await delay(200);
				return {
					component_type: "Bus",
					url_token: "buses",
					display: GENERIC,
					fields: [],
					port_families: [],
					referenced_by: [],
				};
			} finally {
				inFlight -= 1;
			}
		}),
	);

	// Act
	await expect(
		readRebase(new QueryClient(), { project: "gb", name: "zonal" }, TWO_TYPES),
	).rejects.toMatchObject({ status: 404 });

	// Assert
	expect(inFlight).toBe(0);
});

test("a second plan at the same target reads no rows again", async () => {
	// Arrange
	const queryClient = new QueryClient();
	let rowReads = 0;
	server.use(
		getListComponentsMockHandler(() => {
			rowReads += 1;
			return { version_id: "v8", items: [], total: 0, limit: null, offset: 0 };
		}),
	);
	const place = { project: "gb", name: "zonal" };
	await readRebase(queryClient, place, TWO_TYPES);
	const first = rowReads;

	// Act
	await readRebase(queryClient, place, TWO_TYPES);

	// Assert
	expect(first).toBe(2);
	expect(rowReads).toBe(first);
});

test("closing the plan during the rows reads aborts them", async () => {
	// Arrange
	const ended: string[] = [];
	let reading = 0;
	server.use(
		getListComponentsMockHandler(async ({ request }) => {
			reading += 1;
			ended.push(
				await Promise.race([
					delay(500).then(() => "timer"),
					new Promise<string>((resolve) =>
						request.signal.addEventListener("abort", () => resolve("abort")),
					),
				]),
			);
			return { version_id: "v8", items: [], total: 0, limit: null, offset: 0 };
		}),
	);
	const controller = new AbortController();
	const plan = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		TWO_TYPES,
		controller.signal,
	);
	plan.catch(() => undefined);
	await until(() => reading >= 2, plan);

	// Act
	controller.abort();
	await expect(plan).rejects.toBeDefined();
	await delay(20);

	// Assert
	expect(ended).toEqual(["abort", "abort"]);
});

test("a base gone by a later window of a series read in windows leaves the series uncompared", {
	timeout: 60_000,
}, async () => {
	// Arrange
	const timesteps: string[] = new Array(2_000_001).fill("a");
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: new URL(request.url).searchParams.get("version") ?? "v8",
				status: "not_run",
				timesteps,
				component_counts: { generators: 3 },
			}),
		),
		getGetNetworkSeriesMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			const version = asked.get("version") ?? "v8";
			if (version === "v7" && asked.get("offset") !== "0") throw notFound();
			return {
				version_id: version,
				timesteps: ["a"],
				series: {
					generators: { p_max_pu: { [asked.get("component") ?? ""]: [1] } },
				},
			};
		}),
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		{
			...RECORD,
			series: { generators: { p_max_pu: { Z1: { "0": "9" } } } },
		},
	);

	// Assert
	expect(marks(rebase)).toEqual({ Z1: "unknown" });
});

const reference = (
	componentTypes: string[],
	strength: ReferenceStrength,
	typeFromField: string | null = null,
): FieldReference => ({
	kind: "component",
	component_types: componentTypes,
	type_from_field: typeFromField,
	component_type: null,
	strength,
	also_catalogue: false,
});

const LINK_BUSES = "^bus(?:[2-9]|[1-9]\\d+)(?![\\s\\S])";

const SHAPE_IDX = { component_type: "Shape", field: "idx", pattern: null };

// As PyPSA describes them, but for the strength of a Shape's `idx`, which it declares
// advisory.
function describedTypes(shapeStrength: ReferenceStrength) {
	const bus = (name: string) => ({
		...field(name, { value_type: "string" }),
		references: reference(["Bus"], "required"),
	});
	return {
		buses: {
			component_type: "Bus",
			fields: [],
			port_families: [],
			referenced_by: [
				{ component_type: "Generator", field: "bus", pattern: null },
				{ component_type: "Link", field: "bus0", pattern: null },
				{ component_type: "Link", field: "bus1", pattern: null },
				{ component_type: "Link", field: "bus", pattern: LINK_BUSES },
				{ component_type: "Load", field: "bus", pattern: null },
				SHAPE_IDX,
			],
		},
		generators: {
			component_type: "Generator",
			fields: [
				bus("bus"),
				{
					...field("carrier", { value_type: "string" }),
					references: reference(["Carrier"], "advisory"),
				},
			],
			port_families: [],
			referenced_by: [SHAPE_IDX],
		},
		links: {
			component_type: "Link",
			fields: [bus("bus0"), bus("bus1")],
			port_families: [
				{
					name: "bus",
					members: "bus2, bus3, …",
					pattern: LINK_BUSES,
					base: "bus1",
					input: true,
					references: reference(["Bus"], "required"),
				},
			],
			referenced_by: [SHAPE_IDX],
		},
		loads: {
			component_type: "Load",
			fields: [bus("bus")],
			port_families: [],
			referenced_by: [SHAPE_IDX],
		},
		shapes: {
			component_type: "Shape",
			fields: [
				field("component", { value_type: "string" }),
				{
					...field("idx", { value_type: "string" }),
					references: reference([], shapeStrength, "component"),
				},
			],
			port_families: [],
			referenced_by: [SHAPE_IDX],
		},
	} satisfies Record<
		string,
		Pick<
			ComponentTypeDescription,
			"component_type" | "fields" | "port_families" | "referenced_by"
		>
	>;
}

type Described = Pick<
	ComponentTypeDescription,
	"component_type" | "fields" | "port_families" | "referenced_by"
>;

function serveCascade(
	rows: Record<string, Record<string, unknown>[]>,
	shapeStrength: ReferenceStrength = "advisory",
	extra: Record<string, Described> = {},
) {
	const described: Record<string, Described> = {
		...describedTypes(shapeStrength),
		...extra,
	};
	server.use(
		getListComponentsMockHandler(({ params }) => {
			const type = String(params.type);
			const items = (rows[type] ?? []).map(
				(row) =>
					({
						component_type: described[type]?.component_type,
						...row,
					}) as ComponentBody,
			);
			return {
				version_id: "v8",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
		getListFrameworkComponentTypesMockHandler({
			items: Object.entries(described).map(([token, each], index) =>
				type(token, each.component_type, GRID, index + 1, "always"),
			),
		}),
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			const token = String(params.type);
			const each = described[token];
			if (each === undefined) throw new Error(`no type ${token}`);
			return {
				...each,
				url_token: token,
				display: type(token, each.component_type, GRID, 1, "always").display,
			};
		}),
	);
}

const cascadeOfB = (
	referrers: { type: string; name: string }[],
	series: DraftRecord["series"],
): DraftRecord => ({
	baseVersion: "v7",
	entries: [
		{ op: "delete", type: "buses", name: "B", cascade: true, referrers },
	],
	series,
});

const carriedReferrers = (rebase: Awaited<ReturnType<typeof readRebase>>) => {
	const entry = rebase.items[0]?.entry;
	return entry?.op === "delete" ? entry.referrers : undefined;
};

test("a referrer of a type the draft does not edit, which the target moved off the cascade's root, is not taken by it", async () => {
	// Arrange
	serveCascade({
		buses: [{ name: "B" }],
		generators: [{ name: "Z1", bus: "B" }, { name: "Z2" }, { name: "Z4" }],
		loads: [{ name: "L", bus: "B2" }],
	});
	const record = cascadeOfB(
		[
			{ type: "generators", name: "Z1" },
			{ type: "loads", name: "L" },
		],
		RECORD.series,
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	expect(carriedReferrers(rebase)).toEqual([
		{ type: "generators", name: "Z1" },
	]);
	const next = applyRebase(record, rebase, new Map());
	if (next === undefined) throw new Error("expected a draft");
	expect(
		overlayRows(next, "loads", "Load", [
			{ component_type: "Load", name: "L", bus: "B2" } as ComponentBody,
		])[0]?.status,
	).toBeUndefined();
});

const SHAPES: DraftRecord["series"] = {
	shapes: {
		p_set: Object.fromEntries(
			["S1", "S2", "S3"].map((name) => [name, { "0": "9" }]),
		),
	},
};

const SHAPE_ROWS = {
	buses: [{ name: "B" }],
	links: [{ name: "K", bus0: "X", bus1: "Y", bus2: "B" }],
	shapes: [
		{ name: "S1", component: "Bus", idx: "B" },
		{ name: "S2", component: "Generator", idx: "B" },
		{ name: "S3", component: "link", idx: "K" },
	],
};

const dropped = (rebase: Awaited<ReturnType<typeof readRebase>>) =>
	rebase.series.flatMap((item) =>
		item.dropped === "already-deleted" ? [item.key.component] : [],
	);

test("a required typed reference takes a component into the cascade while its sibling holds the taken component's type, as a port family's member does", async () => {
	// Arrange
	serveCascade(SHAPE_ROWS, "required");

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		cascadeOfB([], SHAPES),
	);

	// Assert
	expect(
		carriedReferrers(rebase)
			?.map(({ type, name }) => `${type}/${name}`)
			.sort(),
	).toEqual(["links/K", "shapes/S1", "shapes/S3"]);
	expect(dropped(rebase).sort()).toEqual(["S1", "S3"]);
});

test("an advisory typed reference, as a Shape's idx is, takes nothing into the cascade", async () => {
	// Arrange
	serveCascade(SHAPE_ROWS, "advisory");

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		cascadeOfB([], SHAPES),
	);

	// Assert
	expect(carriedReferrers(rebase)).toEqual([{ type: "links", name: "K" }]);
	expect(dropped(rebase)).toEqual([]);
});

test("a stored referrer of a type no cascade reaches at the target is read, so one the target leaves out of the cascade is not taken", async () => {
	// Arrange
	const types = describedTypes("advisory");
	serveCascade(
		{
			buses: [{ name: "B" }],
			links: [{ name: "K", bus0: "X", bus1: "Y", bus2: "B2" }],
			stores: [{ name: "T", link: "K" }],
		},
		"advisory",
		{
			links: {
				...types.links,
				referenced_by: [
					...types.links.referenced_by,
					{ component_type: "Store", field: "link", pattern: null },
				],
			},
			stores: {
				component_type: "Store",
				fields: [
					{
						...field("link", { value_type: "string" }),
						references: reference(["Link"], "required"),
					},
				],
				port_families: [],
				referenced_by: [],
			},
		},
	);
	const record = cascadeOfB(
		[
			{ type: "links", name: "K" },
			{ type: "stores", name: "T" },
		],
		{},
	);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	expect(carriedReferrers(rebase)).toEqual([]);
	const next = applyRebase(record, rebase, new Map());
	if (next === undefined) throw new Error("expected a draft");
	expect(
		overlayRows(next, "stores", "Store", [
			{ component_type: "Store", name: "T", link: "K" } as ComponentBody,
		])[0]?.status,
	).toBeUndefined();
});

test("a referrer the draft moves off the cascade's root by a rename onto a taken name is followed, so Drop takes what names it and Keep the old name does not", async () => {
	// Arrange
	const types = describedTypes("advisory");
	serveCascade(
		{
			buses: [{ name: "B" }],
			links: [
				{ name: "K", bus0: "X", bus1: "Y", bus2: "B" },
				{ name: "K2", bus0: "X", bus1: "Y" },
			],
			stores: [{ name: "T", link: "K" }],
		},
		"advisory",
		{
			links: {
				...types.links,
				referenced_by: [
					...types.links.referenced_by,
					{ component_type: "Store", field: "link", pattern: null },
				],
			},
			stores: {
				component_type: "Store",
				fields: [
					{
						...field("link", { value_type: "string" }),
						references: reference(["Link"], "required"),
					},
				],
				port_families: [],
				referenced_by: [],
			},
		},
	);
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "links",
				name: "K",
				patch: { bus2: "B3", name: "K2" },
				before: { bus2: "B", name: "K" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: { stores: { p_set: { T: { "0": "9" } } } },
	};

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	const storesAfter = (choice: "drop" | "keep-name") =>
		applyRebase(record, rebase, new Map([["links/K", choice]]))?.series.stores;
	expect(storesAfter("drop")).toBeUndefined();
	expect(storesAfter("keep-name")).toEqual({ p_set: { T: { "0": "9" } } });
});

test.each([
	{ during: "a type's description", slow: "description:generators" },
	{ during: "a type's rows at the draft's base", slow: "rows:shapes@v7" },
	{ during: "a cascade root's description", slow: "description:buses" },
])(
	"closing the plan during $during starts no further read once it arrives",
	async ({ slow }) => {
		// Arrange
		const rows: Record<string, Record<string, unknown>[]> = {
			buses: [{ name: "B" }],
			generators: [{ name: "Z1", bus: "B" }, { name: "Z2" }, { name: "Z4" }],
			shapes: [{ name: "S1", component: "Bus", idx: "B" }],
		};
		const types = describedTypes("advisory");
		let reached = false;
		let after = 0;
		const controller = new AbortController();
		const seen = async (request: string) => {
			if (controller.signal.aborted) after += 1;
			if (request === slow) {
				reached = true;
				await delay(50);
			}
		};
		server.use(
			getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
				const token = String(params.type) as keyof typeof types;
				await seen(`description:${token}`);
				return { ...types[token], url_token: token, display: GENERIC };
			}),
			getListFrameworkComponentTypesMockHandler(async () => {
				await seen("types");
				return {
					items: Object.entries(types).map(([token, each], index) =>
						type(token, each.component_type, GRID, index + 1, "always"),
					),
				};
			}),
			getListComponentsMockHandler(async ({ params, request }) => {
				const version = new URL(request.url).searchParams.get("version");
				const token = String(params.type) as keyof typeof types;
				await seen(`rows:${token}@${version}`);
				const items = (rows[token] ?? []).map(
					(row) =>
						({
							component_type: types[token]?.component_type,
							...row,
						}) as ComponentBody,
				);
				return {
					version_id: "v8",
					items,
					total: items.length,
					limit: null,
					offset: 0,
				};
			}),
		);
		const plan = readRebase(
			new QueryClient(),
			{ project: "gb", name: "zonal" },
			{
				...RECORD,
				entries: [
					{
						op: "update",
						type: "generators",
						name: "Z1",
						patch: { p_nom: 2 },
						before: { p_nom: 1 },
					},
					{
						op: "update",
						type: "shapes",
						name: "S1",
						patch: { idx: "B2" },
						before: { idx: "B" },
					},
					{
						op: "delete",
						type: "buses",
						name: "B",
						cascade: true,
						referrers: [],
					},
				],
			},
			controller.signal,
		);
		plan.catch(() => undefined);
		await until(() => reached, plan);

		// Act
		controller.abort();
		await expect(plan).rejects.toBeDefined();
		await delay(80);

		// Assert
		expect(after).toBe(0);
	},
);

test("a chain of referrers behind a reference the draft's rename onto a taken name moved, which Drop moves back, is read to its end, so Drop takes its last component and Keep the old name does not", async () => {
	// Arrange
	const types = describedTypes("advisory");
	serveCascade(
		{
			buses: [{ name: "B" }],
			links: [
				{ name: "K", bus0: "X", bus1: "Y", bus2: "B" },
				{ name: "K2", bus0: "X", bus1: "Y" },
			],
			stores: [{ name: "T", link: "K" }],
			probes: [{ name: "P", store: "T" }],
		},
		"advisory",
		{
			links: {
				...types.links,
				referenced_by: [
					...types.links.referenced_by,
					{ component_type: "Store", field: "link", pattern: null },
				],
			},
			stores: {
				component_type: "Store",
				fields: [
					{
						...field("link", { value_type: "string" }),
						references: reference(["Link"], "required"),
					},
				],
				port_families: [],
				referenced_by: [
					{ component_type: "Probe", field: "store", pattern: null },
				],
			},
			probes: {
				component_type: "Probe",
				fields: [
					{
						...field("store", { value_type: "string" }),
						references: reference(["Store"], "required"),
					},
				],
				port_families: [],
				referenced_by: [],
			},
		},
	);
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "links",
				name: "K",
				patch: { bus2: "B3", name: "K2" },
				before: { bus2: "B", name: "K" },
			},
			{
				op: "update",
				type: "stores",
				name: "T",
				patch: { link: "K2" },
				before: { link: "K" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: { probes: { p_set: { P: { "0": "9" } } } },
	};

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	const probesAfter = (choice: "drop" | "keep-name") =>
		applyRebase(record, rebase, new Map([["links/K", choice]]))?.series.probes;
	expect(probesAfter("drop")).toBeUndefined();
	expect(probesAfter("keep-name")).toEqual({ p_set: { P: { "0": "9" } } });
});

test("closing while the type list for a cascade is read starts no read of a description after it", async () => {
	// Arrange
	serveCascade({ buses: [{ name: "B" }] });
	let listing = false;
	let release = () => {};
	const described: string[] = [];
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			listing = true;
			await new Promise<void>((resolve) => {
				release = resolve;
			});
			return {
				items: [type("buses", "Bus", GRID, 1, "always")],
			};
		}),
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			described.push(String(params.type));
			return {
				...describedTypes("advisory").buses,
				url_token: String(params.type),
				display: GENERIC,
			};
		}),
	);
	const controller = new AbortController();
	const plan = readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		cascadeOfB([], {}),
		controller.signal,
	);
	plan.catch(() => undefined);
	await until(() => listing, plan);

	// Act
	controller.abort();
	release();
	await expect(plan).rejects.toBeDefined();
	await delay(20);

	// Assert
	expect(described).toEqual([]);
});

test("a create that requires a component a cascade takes, through a type the draft does not edit, is read and left out with its series", async () => {
	// Arrange
	serveCascade(
		{ buses: [{ name: "B" }], generators: [{ name: "G", bus: "B" }] },
		"required",
	);
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "shapes",
				name: "S9",
				body: { component: "Generator", idx: "G" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: { shapes: { p_set: { S9: { "0": "9" } } } },
	};

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	expect([...createsTaken(rebase, new Map()).keys()]).toEqual(["shapes/S9"]);
	const next = applyRebase(record, rebase, new Map());
	expect(next?.entries).toEqual([
		{
			op: "delete",
			type: "buses",
			name: "B",
			cascade: true,
			referrers: [{ type: "generators", name: "G" }],
		},
	]);
	expect(next?.series).toEqual({});
});

test("a create that requires another create a cascade takes is left out too", async () => {
	// Arrange
	serveCascade({ buses: [{ name: "B" }] }, "required");
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "generators", name: "G9", body: { bus: "B" } },
			{
				op: "create",
				type: "shapes",
				name: "S9",
				body: { component: "Generator", idx: "G9" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: {},
	};

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	expect([...createsTaken(rebase, new Map()).keys()].sort()).toEqual([
		"generators/G9",
		"shapes/S9",
	]);
});

test("a component that requires a create a cascade takes once renamed off a taken name is found and left out with it", async () => {
	// Arrange
	serveCascade(
		{ buses: [{ name: "B" }], generators: [{ name: "G", bus: "B2" }] },
		"required",
	);
	const record: DraftRecord = {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "generators", name: "G", body: { bus: "B" } },
			{
				op: "create",
				type: "shapes",
				name: "S9",
				body: { component: "Generator", idx: "G" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: { shapes: { p_set: { S9: { "0": "9" } } } },
	};
	const choices = new Map([["generators/G", "rename" as const]]);

	// Act
	const rebase = await readRebase(
		new QueryClient(),
		{ project: "gb", name: "zonal" },
		record,
	);

	// Assert
	expect([...createsTaken(rebase, choices).keys()].sort()).toEqual([
		"generators/G",
		"shapes/S9",
	]);
	const next = applyRebase(record, rebase, choices);
	expect(next?.entries).toEqual([
		{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
	]);
	expect(next?.series).toEqual({});
});
