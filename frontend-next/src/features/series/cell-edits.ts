import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	type AxisFingerprint,
	addressed,
	byComponent,
	changedSeries,
	matchAxis,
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

// A draft on another axis takes no edit by position; one that predates the axis check
// is taken as it is.
const otherAxis = (part: SeriesDraft, axis: AxisFingerprint) =>
	part.baseAxis?.digest !== undefined &&
	matchAxis(part.baseAxis, axis) === "changed";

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
 * The draft with `values` (timestep index -> value) set in the whole series it puts at
 * `at`, where that series covers the step with another value.
 */
export function withValues(
	part: SeriesDraft,
	at: SeriesAddress,
	values: Readonly<Record<string, ExtendedFloat>>,
	axis: AxisFingerprint,
): SeriesDraft {
	const held = seriesAt(part.values, at);
	if (
		otherAxis(part, axis) ||
		held === undefined ||
		Object.keys(values).length === 0
	)
		return part;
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
