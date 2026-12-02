import { t } from "@lingui/core/macro";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	type AxisFingerprint,
	addressed,
	axisCompatible,
	byComponent,
	changedSeries,
	extendedFloat,
	readValue,
	type SeriesAddress,
	type SeriesCells,
	type SeriesDraft,
	seriesAt,
} from "@/features/drafts/series-draft";

const sameAddress = (a: SeriesAddress, b: SeriesAddress) =>
	a.type === b.type &&
	a.attribute === b.attribute &&
	a.component === b.component;

function withSeries<T>(
	byType: Readonly<Record<string, Record<string, Record<string, T>>>>,
	at: SeriesAddress,
	held: T | undefined,
): Record<string, Record<string, Record<string, T>>> {
	const kept = [...addressed(byType)].filter(
		([address]) => !sameAddress(address, at),
	);
	return byComponent(
		held === undefined ? kept : [...kept, [at, held] as const],
	);
}

const orNone = (cells: SeriesCells) =>
	Object.keys(cells).length === 0 ? undefined : cells;

// A draft on another axis takes no edit by position.
const otherAxis = (part: SeriesDraft, axis: AxisFingerprint) =>
	part.baseAxis !== undefined && !axisCompatible(part.baseAxis, axis);

/**
 * The message that refuses text a cell would hold as invalid. It takes the NaN and the
 * infinities a series value may be, which a field's own `parseTyped` refuses.
 */
export const cellRefusal = (text: string): string | undefined =>
	readValue(text) === undefined ? t`Enter a number.` : undefined;

/** A number is kept as its shortest text, anything else as typed, trimmed. */
export const cellText = (text: string): string => {
	const value = readValue(text);
	return value === undefined ? text.trim() : String(value);
};

/**
 * The draft with `cells` (timestep index -> text) written into the series at `at`. A
 * draft that holds no series yet is started on `axis`, which a re-apply checks.
 */
export function withCells(
	part: SeriesDraft,
	at: SeriesAddress,
	cells: Readonly<SeriesCells>,
	axis: AxisFingerprint,
): SeriesDraft {
	const held = seriesAt(part.changes, at);
	if (
		otherAxis(part, axis) ||
		Object.entries(cells).every(([index, text]) => held?.[index] === text)
	)
		return part;
	return {
		...part,
		...(part.baseAxis === undefined &&
			changedSeries(part).length === 0 && { baseAxis: axis }),
		changes: withSeries(part.changes, at, orNone({ ...held, ...cells })),
	};
}

export function withoutCells(
	part: SeriesDraft,
	at: SeriesAddress,
	indices: readonly string[],
	axis: AxisFingerprint,
): SeriesDraft {
	const held = seriesAt(part.changes, at);
	if (
		otherAxis(part, axis) ||
		held === undefined ||
		!indices.some((index) => Object.hasOwn(held, index))
	)
		return part;
	const gone = new Set(indices);
	return {
		...part,
		changes: withSeries(
			part.changes,
			at,
			orNone(
				Object.fromEntries(
					Object.entries(held).filter(([index]) => !gone.has(index)),
				),
			),
		),
	};
}

/**
 * The draft with the series at `at` held whole. A whole series in `values` starts or
 * replaces it, as Add series does; a map of timestep index to value sets those steps in
 * the series the draft already holds whole.
 */
export function withValues(
	part: SeriesDraft,
	at: SeriesAddress,
	values: Float64Array | Readonly<Record<string, ExtendedFloat>>,
	axis: AxisFingerprint,
): SeriesDraft {
	if (otherAxis(part, axis)) return part;
	if (values instanceof Float64Array)
		return {
			...part,
			...(part.baseAxis === undefined &&
				changedSeries(part).length === 0 && { baseAxis: axis }),
			values: withSeries<Float64Array>(part.values ?? {}, at, values),
		};
	const held = seriesAt(part.values, at);
	if (held === undefined) return part;
	// Only a step the series covers with another value.
	const changed = Object.entries(values).filter(
		([index, value]) =>
			Number(index) < held.length &&
			!Object.is(held[Number(index)], Number(value)),
	);
	if (changed.length === 0) return part;
	const next = Float64Array.from(held);
	for (const [index, value] of changed) {
		next[Number(index)] = Number(value);
	}
	return {
		...part,
		values: withSeries<Float64Array>(part.values ?? {}, at, next),
	};
}

// A write that changed nothing as the edit began: written wherever the step shows
// another value by the time the write lands.
export interface Unless {
	text: string;
	// The saved or static value under the step, as text.
	under: string;
}

/**
 * The draft with `cells` written into the series at `at`, and each of `unless` wherever
 * the step shows another value than its text: its typed cell, else the draft's whole
 * series, else its `under`.
 */
export function withWrite(
	part: SeriesDraft,
	at: SeriesAddress,
	cells: Readonly<SeriesCells>,
	unless: Readonly<Record<string, Unless>>,
	axis: AxisFingerprint,
): SeriesDraft {
	const held = seriesAt(part.changes, at);
	const whole = seriesAt(part.values, at);
	const shows = (index: string, under: string) => {
		const step = Number(index);
		return (
			held?.[index] ??
			(whole !== undefined && step < whole.length
				? String(extendedFloat(whole[step] ?? Number.NaN))
				: under)
		);
	};
	const since = Object.entries(unless).flatMap(([index, { text, under }]) =>
		shows(index, under) === text ? [] : [[index, text] as const],
	);
	return withCells(part, at, { ...cells, ...Object.fromEntries(since) }, axis);
}

/**
 * The draft with the typed cells at `indices` taken out of the series at `at`, and
 * `saved` (each step's saved value) set wherever the draft's whole series covers the
 * step with another value.
 */
export function withRevert(
	part: SeriesDraft,
	at: SeriesAddress,
	indices: readonly string[],
	saved: Readonly<Record<string, ExtendedFloat>>,
	axis: AxisFingerprint,
): SeriesDraft {
	return withValues(withoutCells(part, at, indices, axis), at, saved, axis);
}

/**
 * Whether Revert changes the step at `index`: a typed cell there, or a saved value the
 * draft's whole series covers with another. A series only the draft holds has no saved
 * value, so only its typed cells revert.
 */
export function reverts(
	index: number,
	cells: Readonly<SeriesCells> | undefined,
	saved: readonly ExtendedFloat[] | undefined,
	replacement: ArrayLike<number> | undefined,
): boolean {
	const savedValue = saved?.[index];
	const under =
		replacement === undefined || index >= replacement.length
			? savedValue
			: extendedFloat(replacement[index] ?? Number.NaN);
	return (
		(cells !== undefined && Object.hasOwn(cells, String(index))) ||
		(savedValue !== undefined && !Object.is(Number(under), Number(savedValue)))
	);
}
