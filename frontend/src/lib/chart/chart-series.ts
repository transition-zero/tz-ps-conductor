import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";

export interface ChartSeries {
	// Seconds since the epoch when every label is a date, else the position.
	xs: Float64Array;
	// NaN where the value is "NaN" or an infinity.
	ys: Float64Array;
	isDated: boolean;
}

const DATE = /^\d{4}-\d{2}-\d{2}/;
const ZONE = /(Z|[+-]\d{2}(:?\d{2})?)$/i;

// A label with no zone is read as UTC, so the axis does not move with the browser's zone.
function seconds(label: string): number {
	if (!DATE.test(label)) {
		return Number.NaN;
	}
	const iso = label.replace(" ", "T").replace(/(T.*[+-]\d{2})$/, "$1:00");
	return (
		Date.parse(ZONE.test(iso) || !iso.includes("T") ? iso : `${iso}Z`) / 1000
	);
}

export function chartSeries(
	labels: readonly string[],
	values: readonly ExtendedFloat[],
): ChartSeries {
	const { xs, isDated } = chartAxis(
		labels.slice(0, values.length),
		values.length,
	);
	return { xs, ys: chartValues(values, values.length), isDated };
}

export interface ChartLines {
	xs: Float64Array;
	// One per line, each as long as `xs`, NaN where a line holds no number.
	ys: Float64Array[];
	isDated: boolean;
}

export function chartLines(
	labels: readonly string[],
	lines: readonly (readonly ExtendedFloat[])[],
	isPositional = false,
): ChartLines {
	const { xs, isDated } = chartAxis(labels, labels.length, isPositional);
	return {
		xs,
		ys: lines.map((values) => chartValues(values, labels.length)),
		isDated,
	};
}

function chartValues(
	values: readonly ExtendedFloat[],
	length: number,
): Float64Array {
	return Float64Array.from({ length }, (_, index) => {
		const value = values[index];
		return typeof value === "number" && Number.isFinite(value)
			? value
			: Number.NaN;
	});
}

function chartAxis(
	labels: readonly string[],
	length: number,
	isPositional = false,
): { xs: Float64Array; isDated: boolean } {
	if (isPositional) {
		return {
			xs: Float64Array.from({ length }, (_, index) => index),
			isDated: false,
		};
	}
	const times = Float64Array.from({ length }, (_, index) =>
		seconds(labels[index] ?? ""),
	);
	const isDated =
		times.length > 0 &&
		times.every(
			(time, index) =>
				Number.isFinite(time) &&
				(index === 0 || time > (times[index - 1] ?? 0)),
		);
	return {
		xs: isDated ? times : Float64Array.from({ length }, (_, index) => index),
		isDated,
	};
}

function firstIndexWhere(
	xs: Float64Array,
	isBefore: (value: number) => boolean,
): number {
	let low = 0;
	let high = xs.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (isBefore(xs[middle] as number)) {
			low = middle + 1;
		} else {
			high = middle;
		}
	}
	return low;
}

export const firstIndexAtLeast = (xs: Float64Array, x: number): number =>
	firstIndexWhere(xs, (value) => value < x);

export const firstIndexAbove = (xs: Float64Array, x: number): number =>
	firstIndexWhere(xs, (value) => value <= x);
