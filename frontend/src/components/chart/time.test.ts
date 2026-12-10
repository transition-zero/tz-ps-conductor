import { afterEach, beforeEach, expect, test } from "vitest";
import {
	automaticResolutionOf,
	bucketStarts,
	bucketStartsOf,
	dayAway,
	fittingResolution,
	openingWindow,
	parseLabel,
	parseLabels,
	resolutionsFor,
	shadedPositions,
	timeQuery,
} from "@/components/chart/time";

const HOUR = 3_600_000;

function hourly(start: string, count: number) {
	const from = Date.parse(`${start}Z`);
	return Array.from({ length: count }, (_, index) =>
		new Date(from + index * HOUR).toISOString().slice(0, 16).replace("T", " "),
	);
}

function daily(start: string, count: number) {
	const from = Date.parse(`${start}T00:00Z`);
	return Array.from({ length: count }, (_, index) =>
		new Date(from + index * 24 * HOUR).toISOString().slice(0, 10),
	);
}

// A clock change only shows where labels are read in local time.
let zone: string | undefined;
beforeEach(() => {
	zone = process.env.TZ;
	process.env.TZ = "Europe/London";
});
afterEach(() => {
	process.env.TZ = zone;
});

test("daily buckets start at each midnight, across a clock change", () => {
	// Arrange: 2011's clocks went forward in London on 27 March.
	const labels = hourly("2011-03-26T00:00", 72);

	// Act
	const starts = bucketStarts(labels, null, "daily");

	// Assert
	expect(starts).toEqual([0, 24, 48]);
});

test("weekly buckets run seven days from the period's first day, across a clock change", () => {
	// Arrange
	const labels = hourly("2011-03-21T00:00", 24 * 14);

	// Act
	const starts = bucketStarts(labels, null, "weekly");

	// Assert
	expect(starts).toEqual([0, 168]);
});

test("monthly buckets start on the first of each month", () => {
	// Arrange
	const labels = daily("2011-01-30", 33);

	// Act
	const starts = bucketStarts(labels, null, "monthly");

	// Assert: 30 Jan, 1 Feb, 1 Mar.
	expect(starts).toEqual([0, 2, 30]);
});

test("daily buckets end at month ends", () => {
	// Arrange
	const labels = hourly("2011-02-28T00:00", 48);

	// Act
	const starts = bucketStarts(labels, null, "daily");

	// Assert
	expect(starts).toEqual([0, 24]);
});

test("a window starting mid-day starts its first bucket there", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 24 * 4);

	// Act
	const starts = bucketStarts(labels, { offset: 30, length: 40 }, "daily");

	// Assert
	expect(starts).toEqual([30, 48]);
});

test("weeks inside a window keep the whole period's week boundaries", () => {
	// Arrange
	const labels = daily("2011-01-01", 28);

	// Act
	const starts = bucketStarts(labels, { offset: 3, length: 20 }, "weekly");

	// Assert
	expect(starts).toEqual([3, 7, 14, 21]);
});

test("labels that are not dates offer As modelled only", () => {
	// Arrange
	const labels = ["Peak", "Shoulder", "Off-peak"];

	// Act
	const offered = resolutionsFor(labels, null);

	// Assert
	expect(offered).toEqual(["as-modelled"]);
});

test("a year of hours offers every resolution", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 8760);

	// Act
	const offered = resolutionsFor(labels, null);

	// Assert
	expect(offered).toEqual(["as-modelled", "daily", "weekly", "monthly"]);
});

test("daily snapshots offer no daily resolution", () => {
	// Arrange
	const labels = daily("2011-01-01", 60);

	// Act
	const offered = resolutionsFor(labels, null);

	// Assert
	expect(offered).toEqual(["as-modelled", "weekly", "monthly"]);
});

test("As modelled steps down only as far as one answer needs", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 8760);

	// Act
	const picks = [9000, 8760, 400, 60, 10].map((points) =>
		fittingResolution(labels, null, "as-modelled", points),
	);

	// Assert: 365 days, 53 weeks, 12 months.
	expect(picks).toEqual([
		"as-modelled",
		"as-modelled",
		"daily",
		"weekly",
		"monthly",
	]);
});

test("times parsed once give the buckets and the Automatic pick their labels give", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 8760);
	const times = parseLabels(labels);

	// Act
	const picks = [9000, 400, 60, 10].map((width) =>
		automaticResolutionOf(times, labels.length, null, width),
	);
	const starts = bucketStartsOf(times, { offset: 30, length: 40 }, "daily");

	// Assert
	expect(picks).toEqual(["as-modelled", "daily", "weekly", "monthly"]);
	expect(starts).toEqual([30, 48]);
	expect(automaticResolutionOf(undefined, 9000, null, 100)).toBe("as-modelled");
	expect(bucketStartsOf(undefined, null, "daily")).toBeUndefined();
});

// A card over time asks for its window on every render, and a dashboard draws every card
// again on each change: a year of hours read again each time held the page for seconds.
test("a period's labels are read once, however often they are asked for", () => {
	// Arrange
	const labels = hourly("2013-01-01T00:00", 8760);
	const times = parseLabels(labels);

	// Act
	timeQuery(labels, "as-modelled", { offset: 0, length: 168 }, 600);

	// Assert
	expect(parseLabels(labels)).toBe(times);
	expect(parseLabels([...labels])).toEqual(times);
	expect(parseLabels([...labels])).not.toBe(times);
});

test("a set resolution never steps finer", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 8760);

	// Act
	const pick = fittingResolution(labels, null, "weekly", 9000);

	// Assert
	expect(pick).toEqual("weekly");
});

test("As modelled stays for labels that are not dates", () => {
	// Act
	const pick = fittingResolution(["A", "B", "C"], null, "as-modelled", 1);

	// Assert
	expect(pick).toEqual("as-modelled");
});

test("the time part of a whole period as modelled sends no bucket starts", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 48);

	// Act
	const time = timeQuery(labels, "as-modelled", null, 600);

	// Assert
	expect(time).toEqual({ offset: 0, limit: 48 });
});

test("the time part of a daily window sends its buckets", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 96);

	// Act
	const time = timeQuery(labels, "daily", { offset: 30, length: 40 }, 600);

	// Assert
	expect(time).toEqual({ offset: 30, limit: 40, bucket_starts: [30, 48] });
});

test("the time part of a period too long for one answer buckets coarser", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 8760);

	// Act
	const time = timeQuery(labels, "as-modelled", null, 60);

	// Assert
	expect(time.bucket_starts).toHaveLength(53);
});

test("labels that only start with a date are not dates", () => {
	// Arrange
	const labels = daily("2030-01-01", 40).map((date) => `${date} Peak`);

	// Act
	const offered = resolutionsFor(labels, null);

	// Assert
	expect(offered).toEqual(["as-modelled"]);
});

test("snapshots seconds apart read as distinct times", () => {
	// Act
	const times = ["2011-01-01 00:00:00", "2011-01-01T00:00:30.25Z"].map(
		parseLabel,
	);

	// Assert
	expect(times[1]).toBe((times[0] ?? 0) + 30_250);
});

test("As modelled steps down to Daily for a day of five-minute snapshots", () => {
	// Arrange
	const from = Date.parse("2011-01-01T00:00Z");
	const labels = Array.from({ length: 288 }, (_, index) =>
		new Date(from + index * 300_000).toISOString().slice(0, 16),
	);

	// Act
	const pick = fittingResolution(labels, null, "as-modelled", 240);

	// Assert
	expect(pick).toEqual("daily");
});

test("a day away is found from the snapshot's own time", () => {
	// Arrange: three snapshots a day, at midnight, 06:00 and 12:00.
	const labels = ["01", "02", "03"].flatMap((day) =>
		["00:00", "06:00", "12:00"].map((time) => `2011-01-${day} ${time}`),
	);

	// Act
	const later = dayAway(labels, 0, 1);
	const earlier = dayAway(labels, 7, -1);

	// Assert
	expect([later, earlier]).toEqual([3, 4]);
});

test("a day away is the next snapshot when labels are not dates", () => {
	// Act
	const later = dayAway(["A", "B", "C"], 1, 1);

	// Assert
	expect(later).toBe(2);
});

test("a time past the clock's range is not a date", () => {
	// Act
	const times = [
		"2011-01-01T12:99",
		"2011-01-01 24:00",
		"2011-01-01 10:00:61",
	].map(parseLabel);

	// Assert
	expect(times).toEqual([undefined, undefined, undefined]);
});

test("a year before 100 reads as that year", () => {
	// Act
	const time = parseLabel("0050-01-01 00:00");

	// Assert
	expect(new Date(time ?? 0).getUTCFullYear()).toBe(50);
});

test("labels out of order are not dates", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 8760);
	const unordered = [
		...labels.slice(0, 100),
		labels[101] ?? "",
		labels[100] ?? "",
		...labels.slice(102),
	];

	// Act
	const offered = resolutionsFor(unordered, null);

	// Assert
	expect(offered).toEqual(["as-modelled"]);
});

test("a repeated hour at the autumn clock change stays in its day", () => {
	// Arrange: London's clocks went back at 02:00 BST on 25 October 2026.
	const before = Array.from(
		{ length: 24 },
		(_, hour) => `2026-10-24 ${String(hour).padStart(2, "0")}:00:00+01:00`,
	);
	const after = [
		"2026-10-25 00:00:00+01:00",
		"2026-10-25 01:00:00+01:00",
		...Array.from(
			{ length: 23 },
			(_, hour) =>
				`2026-10-25 ${String(hour + 1).padStart(2, "0")}:00:00+00:00`,
		),
	];

	// Act
	const starts = bucketStarts([...before, ...after], null, "daily");

	// Assert
	expect(starts).toEqual([0, 24]);
});

test("a window past the labels makes no buckets beyond them", () => {
	// Arrange
	const labels = hourly("2011-01-01T00:00", 48);

	// Act
	const starts = bucketStarts(labels, { offset: 40, length: 20 }, "daily");

	// Assert
	expect(starts).toEqual([40]);
});

test("a half-hourly zoned autumn change runs forward and stays in its day", () => {
	// Arrange: after 01:30 BST comes 01:00 GMT, half an hour later.
	const half = (day: string, from: number, to: number, zone: string) =>
		Array.from({ length: to - from }, (_, step) => {
			const minutes = (from + step) * 30;
			const time = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${minutes % 60 ? "30" : "00"}`;
			return `${day} ${time}:00${zone}`;
		});
	const labels = [
		...half("2026-10-24", 0, 48, "+01:00"),
		...half("2026-10-25", 0, 4, "+01:00"),
		...half("2026-10-25", 2, 48, "+00:00"),
	];

	// Act
	const starts = bucketStarts(labels, null, "daily");

	// Assert
	expect(starts).toEqual([0, 48]);
});

test("labels a week apart offer Monthly but not Weekly", () => {
	// Arrange
	const labels = Array.from({ length: 10 }, (_, week) =>
		new Date(Date.UTC(2011, 0, 1 + 7 * week)).toISOString().slice(0, 10),
	);

	// Act
	const offered = resolutionsFor(labels, null);

	// Assert
	expect(offered).toEqual(["as-modelled", "monthly"]);
});

test("labels four weeks apart offer neither Weekly nor Monthly", () => {
	// Arrange
	const labels = Array.from({ length: 10 }, (_, period) =>
		new Date(Date.UTC(2011, 0, 1 + 28 * period)).toISOString().slice(0, 10),
	);

	// Act
	const offered = resolutionsFor(labels, null);

	// Assert
	expect(offered).toEqual(["as-modelled"]);
});

test("a day before is found across a clock that goes back an hour", () => {
	// Arrange
	const labels = [
		"2026-10-25 01:00+01:00",
		"2026-10-25 01:30+01:00",
		"2026-10-25 01:00+00:00",
		"2026-10-25 01:30+00:00",
		"2026-10-26 01:00+00:00",
	];

	// Act
	const earlier = dayAway(labels, 4, -1);

	// Assert
	expect(earlier).toBe(2);
});

test("a period of sub-daily snapshots longer than a week opens on its first week", () => {
	expect(openingWindow(hourly("2019-01-01T00:00", 8760))).toEqual({
		offset: 0,
		length: 168,
	});
	expect(openingWindow(hourly("2019-01-01T00:00", 168))).toBeNull();
	expect(
		openingWindow([
			"2019-01-01 00:00",
			"2019-01-01 12:00",
			"2019-01-03",
			"2019-01-05",
			"2019-01-07",
			"2019-01-09",
		]),
	).toBeNull();
});

test("daily snapshots, and labels that are not dates, open on the whole period", () => {
	expect(openingWindow(daily("2019-01-01", 365))).toBeNull();
	expect(openingWindow(["Peak", "Shoulder", "Off-peak"])).toBeNull();
	expect(openingWindow([])).toBeNull();
});

const BUCKETED = [0, 4, 8].map((index) => ({ index, label: "" }));

test("snapshots inside a bucket shade the part of it they fill", () => {
	// Act
	const shaded = shadedPositions(BUCKETED, 12, 5, 7);

	// Assert
	expect(shaded).toEqual([1.25, 1.75]);
});

test("snapshots past the shown positions are cut to them, and none shown shade nothing", () => {
	// Act
	const cut = shadedPositions(BUCKETED, 12, 10, 20);
	const outside = shadedPositions(BUCKETED, 12, 12, 14);

	// Assert
	expect(cut).toEqual([2.5, 3]);
	expect(outside).toBeUndefined();
});
