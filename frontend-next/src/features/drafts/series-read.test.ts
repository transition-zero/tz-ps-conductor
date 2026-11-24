import { ApiError } from "@tz-ps-conductor/sdk/client";
import { getGetNetworkSeriesMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay, HttpResponse } from "msw";
import { expect, test } from "vitest";
import {
	readAttributeSeries,
	seriesDiffers,
} from "@/features/drafts/series-read";
import { server } from "@/test/server";

// One series a step longer than two parts of two million values, so its read takes a
// full window, a full continuation window and then one more.
const STEPS = 4_000_001;

test("a series longer than a part is read in windows and joined", {
	timeout: 60_000,
}, async () => {
	// Arrange
	const offsets: number[] = [];
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			const offset = Number(asked.get("offset"));
			const length = Math.min(Number(asked.get("limit")), STEPS - offset);
			offsets.push(offset);
			return {
				version_id: "v7",
				timesteps: Array.from({ length }, (_, at) => `${offset + at}`),
				series: {
					generators: {
						p_max_pu: {
							"Z2 wind": Array.from({ length }, (_, at) =>
								offset + at === STEPS - 1 ? 0.5 : 1,
							),
						},
					},
				},
			};
		}),
	);

	// Act
	const read = await readAttributeSeries(
		{
			project: "gb",
			network: "zonal",
			type: "generators",
			attribute: "p_max_pu",
			components: ["Z2 wind"],
		},
		STEPS,
	);

	// Assert
	expect(offsets).toEqual([0, 2_000_000, 4_000_000]);
	expect(read.timesteps).toHaveLength(STEPS);
	expect(read.timesteps.at(-1)).toBe(`${STEPS - 1}`);
	expect(read.series["Z2 wind"]).toHaveLength(STEPS);
	expect(read.series["Z2 wind"]?.at(-1)).toBe(0.5);
});

test("a component named __proto__ in a later part is kept as its own key", async () => {
	// Arrange
	const names = [
		...Array.from({ length: 500 }, (_, index) => `G${index}`),
		"__proto__",
	];
	let parts = 0;
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			parts += 1;
			const asked = new URL(request.url).searchParams.getAll("component");
			return {
				version_id: "v7",
				timesteps: ["0"],
				series: {
					generators: {
						p_max_pu: Object.fromEntries(asked.map((each) => [each, [0.5]])),
					},
				},
			};
		}),
	);

	// Act
	const read = await readAttributeSeries(
		{
			project: "gb",
			network: "zonal",
			type: "generators",
			attribute: "p_max_pu",
			components: names,
		},
		1,
	);

	// Assert
	expect(parts).toBeGreaterThan(1);
	expect(Object.hasOwn(read.series, "__proto__")).toBe(true);
	expect(Object.getPrototypeOf(read.series)).toBe(Object.prototype);
	expect(Object.keys(read.series)).toHaveLength(names.length);
});

function windowedServer(lastAt: Record<string, number>, reads: string[]) {
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			const version = asked.get("version") ?? "";
			const offset = Number(asked.get("offset"));
			const length = Math.min(Number(asked.get("limit")), STEPS - offset);
			reads.push(`${version}@${offset}`);
			return {
				version_id: version,
				timesteps: Array.from({ length }, (_, at) => `${offset + at}`),
				series: {
					generators: {
						p_max_pu: {
							[asked.get("component") ?? ""]: Array.from({ length }, (_, at) =>
								offset + at === STEPS - 1 ? (lastAt[version] ?? 1) : 1,
							),
						},
					},
				},
			};
		}),
	);
}

const WINDOWED = {
	address: {
		project: "gb",
		network: "zonal",
		type: "generators",
		attribute: "p_max_pu",
	},
	was: { version: "v7", component: "Z2 wind" },
	now: { version: "v8", component: "Z2 wind" },
};

test("a series longer than a part is compared window by window at both versions", {
	timeout: 60_000,
}, async () => {
	// Arrange
	const reads: string[] = [];
	windowedServer({ v7: 0.5, v8: 0.5 }, reads);

	// Act
	const differs = await seriesDiffers(
		WINDOWED.address,
		WINDOWED.was,
		WINDOWED.now,
		STEPS,
		() => false,
	);

	// Assert
	expect(differs).toBe(false);
	expect(reads.map((read) => read.split("@")[1])).toEqual([
		"0",
		"0",
		"2000000",
		"2000000",
		"4000000",
		"4000000",
	]);
});

test("a difference in the last window is found", {
	timeout: 60_000,
}, async () => {
	// Arrange
	const reads: string[] = [];
	windowedServer({ v7: 0.5, v8: 0.6 }, reads);

	// Act
	const differs = await seriesDiffers(
		WINDOWED.address,
		WINDOWED.was,
		WINDOWED.now,
		STEPS,
		() => false,
	);

	// Assert
	expect(differs).toBe(true);
});

function failWith(status: number) {
	return HttpResponse.json(
		{ type: "about:blank", title: "Failed", status, detail: "Failed." },
		{ status },
	);
}

const gone = (error: unknown) =>
	error instanceof ApiError && error.status === 404;

function oneValue(asked: URLSearchParams, value: number) {
	return {
		version_id: asked.get("version") ?? "",
		timesteps: ["0"],
		series: {
			generators: { p_max_pu: { [asked.get("component") ?? ""]: [value] } },
		},
	};
}

// The target's window waits until it is aborted, or for two seconds.
function failingBaseServer(status: number, ended: { by?: string }) {
	server.use(
		getGetNetworkSeriesMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams;
			if (asked.get("version") === "v7") throw failWith(status);
			ended.by = await Promise.race([
				delay(2000).then(() => "time"),
				new Promise<string>((resolve) =>
					request.signal.addEventListener("abort", () => resolve("abort")),
				),
			]);
			return oneValue(asked, 1);
		}),
	);
}

test("a window that fails aborts its sibling at once and surfaces its own error", async () => {
	// Arrange
	const ended: { by?: string } = {};
	failingBaseServer(500, ended);

	// Act
	const failure = await seriesDiffers(
		WINDOWED.address,
		WINDOWED.was,
		WINDOWED.now,
		STEPS,
		gone,
	).catch((error: unknown) => error);

	// Assert
	expect(failure).toBeInstanceOf(ApiError);
	expect((failure as ApiError).status).toBe(500);
	expect(ended.by).toBe("abort");
});

test("a base window that fails as gone aborts the target's window at once", async () => {
	// Arrange
	const ended: { by?: string } = {};
	failingBaseServer(404, ended);

	// Act
	const differs = await seriesDiffers(
		WINDOWED.address,
		WINDOWED.was,
		WINDOWED.now,
		STEPS,
		gone,
	);

	// Assert
	expect(differs).toBeUndefined();
	expect(ended.by).toBe("abort");
});

test("a difference in the first window is answered without reading the rest", async () => {
	// Arrange
	const offsets: string[] = [];
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			offsets.push(asked.get("offset") ?? "");
			return oneValue(asked, asked.get("version") === "v7" ? 1 : 2);
		}),
	);

	// Act
	const differs = await seriesDiffers(
		WINDOWED.address,
		WINDOWED.was,
		WINDOWED.now,
		STEPS,
		gone,
	);

	// Assert
	expect(differs).toBe(true);
	expect(offsets).toEqual(["0", "0"]);
});

test("a base that is gone by a later window answers undefined", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			if (asked.get("version") === "v7" && asked.get("offset") !== "0") {
				throw failWith(404);
			}
			return oneValue(asked, 1);
		}),
	);

	// Act
	const differs = await seriesDiffers(
		WINDOWED.address,
		WINDOWED.was,
		WINDOWED.now,
		STEPS,
		gone,
	);

	// Assert
	expect(differs).toBeUndefined();
});

test("names that the request escapes longer than encodeURIComponent keep each read's query within the budget", async () => {
	// Arrange
	const names = Array.from({ length: 400 }, (_, index) => `~~~~~~~~~~${index}`);
	const queries: number[] = [];
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			queries.push(new URL(request.url).search.length);
			return { version_id: "v7", timesteps: ["0"], series: {} };
		}),
	);

	// Act
	await readAttributeSeries(
		{
			project: "gb",
			network: "zonal",
			type: "generators",
			attribute: "p_max_pu",
			components: names,
		},
		1,
	);

	// Assert
	expect(queries.length).toBeGreaterThan(1);
	for (const length of queries) expect(length).toBeLessThanOrEqual(6100);
});

test("a read of several names asks for no more steps than the axis it was sized from, even when the latest axis is longer", async () => {
	// Arrange
	const LATEST = 50;
	const windows: { offset: string | null; limit: string | null }[] = [];
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			windows.push({ offset: asked.get("offset"), limit: asked.get("limit") });
			const length = Math.min(Number(asked.get("limit") ?? LATEST), LATEST);
			return {
				version_id: "v8",
				timesteps: Array.from({ length }, (_, at) => `${at}`),
				series: { generators: { p_max_pu: { A: [], B: [] } } },
			};
		}),
	);

	// Act
	const read = await readAttributeSeries(
		{
			project: "gb",
			network: "zonal",
			type: "generators",
			attribute: "p_max_pu",
			components: ["A", "B"],
		},
		5,
	);

	// Assert
	expect(windows).toEqual([{ offset: "0", limit: "5" }]);
	expect(read.timesteps).toHaveLength(5);
	expect(read.version_id).toBe("v8");
});
