import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	automaticResolution,
	bucketStarts,
	type ChartWindow,
} from "@/components/chart";
import { readValue, type SeriesCells } from "@/features/drafts/series-draft";

/** What the draft holds for a series: a whole replacement, cell edits over it, or both. */
export interface SeriesDraftOverlay {
	values?: ArrayLike<number>;
	cells?: SeriesCells;
}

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

/**
 * The series with the draft laid over the saved values, and, when there are saved values
 * to compare with, which timesteps the draft changes. A cell that is not a number keeps
 * the value under it.
 */
export function overlaid(
	length: number,
	saved: ArrayLike<number> | undefined,
	draft: SeriesDraftOverlay | undefined,
): { values: Float64Array; edited?: Uint8Array } {
	const base = draft?.values ?? saved;
	const values = Float64Array.from(
		{ length },
		(_, index) => base?.[index] ?? Number.NaN,
	);
	for (const [key, text] of Object.entries(draft?.cells ?? {})) {
		const index = Number(key);
		const value = readValue(text);
		if (value !== undefined && Number.isInteger(index) && index < length)
			values[index] = numberOf(value);
	}
	if (!saved) return { values };
	const edited = Uint8Array.from({ length }, (_, index) =>
		differs(values[index] ?? Number.NaN, saved[index] ?? Number.NaN) ? 1 : 0,
	);
	return { values, edited };
}

/**
 * The first timestep of each bucket in the window: days, weeks or months as the chart's
 * automatic resolution picks for a plot `width` pixels wide, or, for labels that are not
 * dates, equal runs of timesteps, so there is never more than one bucket a pixel.
 */
export function seriesBuckets(
	labels: readonly string[],
	timeWindow: ChartWindow | null,
	width: number,
): number[] {
	const dated = bucketStarts(
		labels,
		timeWindow,
		automaticResolution(labels, timeWindow, width),
	);
	if (dated) return dated;
	const offset = timeWindow?.offset ?? 0;
	const end = timeWindow ? offset + timeWindow.length : labels.length;
	const step = Math.max(1, Math.ceil((end - offset) / Math.max(1, width)));
	const starts: number[] = [];
	for (let index = offset; index < end; index += step) starts.push(index);
	return starts;
}

/** Each bucket's lowest, mean and highest finite value; NaN for a bucket with none. */
export function reduceBuckets(
	values: ArrayLike<number>,
	starts: readonly number[],
	end: number,
): { min: number[]; mean: number[]; max: number[] } {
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
