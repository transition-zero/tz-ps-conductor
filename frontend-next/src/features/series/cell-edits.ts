import {
	type AxisFingerprint,
	addressed,
	byComponent,
	changedSeries,
	matchAxis,
	readValue,
	type SeriesAddress,
	type SeriesCells,
	type SeriesChanges,
	type SeriesDraft,
	seriesAt,
} from "@/features/drafts/series-draft";

const sameAddress = (a: SeriesAddress, b: SeriesAddress) =>
	a.type === b.type &&
	a.attribute === b.attribute &&
	a.component === b.component;

function withSeries(
	changes: SeriesChanges,
	at: SeriesAddress,
	cells: SeriesCells,
): SeriesChanges {
	const kept = [...addressed(changes)].filter(
		([address]) => !sameAddress(address, at),
	);
	return byComponent(
		Object.keys(cells).length === 0 ? kept : [...kept, [at, cells] as const],
	);
}

// A draft on another axis takes no edit by position; one that predates the axis check
// is taken as it is.
const otherAxis = (part: SeriesDraft, axis: AxisFingerprint) =>
	part.baseAxis?.digest !== undefined &&
	matchAxis(part.baseAxis, axis) === "changed";

// A number is kept as its shortest text, anything else as typed, trimmed.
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
		changes: withSeries(part.changes, at, { ...held, ...cells }),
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
			Object.fromEntries(
				Object.entries(held).filter(([index]) => !gone.has(index)),
			),
		),
	};
}
