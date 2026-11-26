import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	automaticResolutionOf,
	bucketStartsOf,
	type ChartWindow,
} from "@/components/chart";
import { readValue, type SeriesCells } from "@/features/drafts/series-draft";

/** What the draft holds for a series: a whole replacement, cell edits over it, or both. */
export interface SeriesDraftOverlay {
	values?: ArrayLike<number>;
	cells?: SeriesCells;
}

export interface Overlaid {
	values: Float64Array;
	edited?: Uint8Array;
}

const TIMESTEP = /^\d+$/;

const numberOf = (value: ExtendedFloat): number =>
	typeof value === "number"
		? value
		: value === "NaN"
			? Number.NaN
			: value === "Infinity"
				? Number.POSITIVE_INFINITY
				: Number.NEGATIVE_INFINITY;

const differs = (left: number, right: number) =>
	left !== right && !(Number.isNaN(left) && Number.isNaN(right));

function overlay(
	length: number,
	saved: ArrayLike<number> | undefined,
	draft: SeriesDraftOverlay | undefined,
): Overlaid {
	const base = draft?.values ?? saved;
	const values = Float64Array.from(
		{ length },
		(_, index) => base?.[index] ?? Number.NaN,
	);
	for (const [key, text] of Object.entries(draft?.cells ?? {})) {
		const index = Number(key);
		const value = readValue(text);
		if (value !== undefined && TIMESTEP.test(key) && index < length)
			values[index] = numberOf(value);
	}
	if (!saved) return { values };
	const edited = Uint8Array.from({ length }, (_, index) =>
		differs(values[index] ?? Number.NaN, saved[index] ?? Number.NaN) ? 1 : 0,
	);
	return { values, edited };
}

// Keyed on the arrays, so a parent that rebuilds its series list on every render does
// not lay the draft over every series again.
const overlays = new WeakMap<
	object,
	{
		length: number;
		saved?: ArrayLike<number>;
		draft?: ArrayLike<number>;
		cells?: SeriesCells;
		result: Overlaid;
	}
>();

/**
 * The series with the draft laid over the saved values, and, when there are saved values
 * to compare with, which timesteps the draft changes. A cell that is not a number keeps
 * the value under it; a cell whose key is not a timestep is passed by.
 */
export function overlaid(
	length: number,
	saved: ArrayLike<number> | undefined,
	draft: SeriesDraftOverlay | undefined,
): Overlaid {
	const key = saved ?? draft?.values ?? draft?.cells;
	const hit = key && overlays.get(key);
	if (
		hit &&
		hit.length === length &&
		hit.saved === saved &&
		hit.draft === draft?.values &&
		hit.cells === draft?.cells
	)
		return hit.result;
	const result = overlay(length, saved, draft);
	if (key)
		overlays.set(key, {
			length,
			saved,
			draft: draft?.values,
			cells: draft?.cells,
			result,
		});
	return result;
}

/**
 * The first timestep of each bucket in the window: days, weeks or months as the chart's
 * automatic resolution picks for a plot `width` pixels wide, or equal runs of timesteps
 * when the labels are not dates or even months are too many, so there is never more than
 * one bucket a pixel. `times` is `parseLabels` of the labels, read once per axis.
 */
export function seriesBuckets(
	times: readonly number[] | undefined,
	count: number,
	timeWindow: ChartWindow | null,
	width: number,
): number[] {
	const pixels = Math.max(1, Math.floor(width));
	const dated = bucketStartsOf(
		times,
		timeWindow,
		automaticResolutionOf(times, count, timeWindow, pixels),
	);
	if (dated && dated.length <= pixels) return dated;
	const offset = timeWindow?.offset ?? 0;
	const end = timeWindow ? Math.min(offset + timeWindow.length, count) : count;
	const step = Math.max(1, Math.ceil((end - offset) / pixels));
	const starts: number[] = [];
	for (let index = offset; index < end; index += step) starts.push(index);
	return starts;
}

export interface Reduced {
	min: number[];
	mean: number[];
	max: number[];
}

function reduce(
	values: ArrayLike<number>,
	starts: readonly number[],
	end: number,
): Reduced {
	const min: number[] = [];
	const mean: number[] = [];
	const max: number[] = [];
	starts.forEach((start, bucket) => {
		const stop = starts[bucket + 1] ?? end;
		let low = Number.POSITIVE_INFINITY;
		let high = Number.NEGATIVE_INFINITY;
		let sum = 0;
		let count = 0;
		for (let index = start; index < stop; index++) {
			const value = values[index] ?? Number.NaN;
			if (!Number.isFinite(value)) continue;
			if (value < low) low = value;
			if (value > high) high = value;
			sum += value;
			count++;
		}
		min.push(count ? low : Number.NaN);
		mean.push(count ? sum / count : Number.NaN);
		max.push(count ? high : Number.NaN);
	});
	return { min, mean, max };
}

// Keyed on the values and then the bucket starts, so the plot's and the overview's
// reductions of one series keep a slot each.
const reductions = new WeakMap<
	ArrayLike<number>,
	WeakMap<readonly number[], { end: number; result: Reduced }>
>();

/** Each bucket's lowest, mean and highest finite value; NaN for a bucket with none. */
export function reduceBuckets(
	values: ArrayLike<number>,
	starts: readonly number[],
	end: number,
): Reduced {
	const byStarts = reductions.get(values) ?? new WeakMap();
	reductions.set(values, byStarts);
	const hit = byStarts.get(starts);
	if (hit && hit.end === end) return hit.result;
	const result = reduce(values, starts, end);
	byStarts.set(starts, { end, result });
	return result;
}

/** Whether any timestep in each bucket is edited. */
export function editedBuckets(
	edited: Uint8Array,
	starts: readonly number[],
	end: number,
): boolean[] {
	return starts.map((start, bucket) =>
		edited.subarray(start, starts[bucket + 1] ?? end).includes(1),
	);
}
