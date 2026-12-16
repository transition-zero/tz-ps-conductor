import { beforeEach, expect, test } from "vitest";
import { createComponent, type Draft } from "@/features/drafts/draft";
import { axisFingerprint } from "@/features/drafts/series-draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	readDraftRecord,
} from "@/features/drafts/store";
import "@/i18n";
import { storeInIndexedDb } from "@/test/indexed-db";
import { startUserpilot } from "@/test/usage-events";
import { withoutWebLocks } from "@/test/web-locks";
import { addWithSeries } from "./add-with-series";

const A = axisFingerprint(["a", "b", "c"]);
const B = axisFingerprint(["a", "b", "d"]);
const SERIES = { attribute: "p_max_pu", values: [1, 2, 3], axis: A };

const create =
	(...names: string[]) =>
	(draft: Draft) =>
		names.reduce(
			(held, name) => createComponent(held, "generators", { name }),
			draft,
		);

async function add(
	names: string[],
	held = [SERIES],
	axis: typeof A | null = A,
	base = "v7",
) {
	const outcome = await addWithSeries(
		"gb",
		network,
		base,
		"generators",
		create(...names),
		names,
		held,
		axis ?? undefined,
	);
	await draftsSettled();
	return outcome;
}

let network = "";
// These write with no claim of the draft, as a tab without Web Locks does.
beforeEach(() => {
	withoutWebLocks();
});

beforeEach(() => {
	network = `zonal-${++networks}`;
});
let networks = 0;

const stored = () => readDraftRecord("gb", network);

test("a component and its series go in together, one write for each name", async () => {
	// Act
	const outcome = await add(["G1", "G2"]);

	// Assert
	expect(outcome).toBe("stored");
	const record = stored();
	expect(record?.entries.map((entry) => entry.name)).toEqual(["G1", "G2"]);
	expect(Object.keys(record?.values?.generators?.p_max_pu ?? {})).toEqual([
		"G1",
		"G2",
	]);
	expect(record?.seriesBaseAxis).toEqual(A);
});

test("a series fitted to another time axis than the network's is refused, and nothing is written", async () => {
	// Act
	const outcome = await add(["G1"], [{ ...SERIES, axis: B }]);

	// Assert
	expect(outcome).toBe("changed");
	expect(stored()).toBeUndefined();
});

test("a draft whose series rest on another time axis takes nothing", async () => {
	// Arrange
	await add(["G1"]);

	// Act
	const outcome = await add(["G2"], [{ ...SERIES, axis: B }], B);

	// Assert
	expect(outcome).toBe("changed");
	expect(stored()?.entries.map((entry) => entry.name)).toEqual(["G1"]);
});

test("a draft resting on another version takes nothing", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", network), {
		baseVersion: "v6",
		entries: [],
		series: {},
	});

	// Act
	const outcome = await add(["G1"]);

	// Assert
	expect(outcome).toBe("changed");
	expect(stored()?.entries).toEqual([]);
});

test("series with no time axis to check them against are refused", async () => {
	// Act
	const outcome = await add(["G1"], [SERIES], null);

	// Assert
	expect(outcome).toBe("changed");
	expect(stored()).toBeUndefined();
});

test("a draft's series axis recorded without a digest that has another length takes nothing", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", network), {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G0: { "0": "1" } } } },
		seriesBaseAxis: { count: 5, first: "a", last: "e" },
	});

	// Act
	const outcome = await add(["G1"]);

	// Assert
	expect(outcome).toBe("changed");
	expect(stored()?.entries).toEqual([]);
});

test("a series fitted to an axis recorded without a digest that has other ends is refused", async () => {
	// Act
	const outcome = await add(
		["G1"],
		[{ ...SERIES, axis: { count: 3, first: "a", last: "z" } }],
	);

	// Assert
	expect(outcome).toBe("changed");
	expect(stored()).toBeUndefined();
});

test("several series held are sent as one series_edited, summing their cells and naming no attribute", async () => {
	// Arrange
	const track = startUserpilot();

	// Act
	await add(["G1", "G2"], [SERIES, { ...SERIES, attribute: "p_min_pu" }]);

	// Assert
	expect(track.mock.calls).toEqual([
		["series_edited", { via: "add", component_type: "generators", cells: 12 }],
	]);
});

test("a series whose attribute is not a plain token is still sent, without the attribute", async () => {
	// Arrange
	const track = startUserpilot();

	// Act
	await add(["G1"], [{ ...SERIES, attribute: "cap[region=north]" }]);

	// Assert
	expect(track.mock.calls).toEqual([
		["series_edited", { via: "add", component_type: "generators", cells: 3 }],
	]);
});
