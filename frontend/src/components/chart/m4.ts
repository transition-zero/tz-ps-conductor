/**
 * The positions an M4 line keeps across `columns` pixel columns: in each column, its
 * first and last position and every series' lowest and highest finite value, and every
 * value that is not finite with the positions either side, so a gap keeps its edges. A
 * line through them draws the same pixels as one through every position. Undefined
 * when no column holds more than one position.
 */
export function m4Positions(
	series: readonly (readonly number[])[],
	columns: number,
): Set<number> | undefined {
	const count = Math.max(0, ...series.map((values) => values.length));
	if (columns < 1 || count <= columns) return undefined;
	const kept = new Set<number>();
	for (let column = 0; column < columns; column++) {
		// The plot draws position p at p / (count - 1) of its width, the last in the last column.
		const first = Math.ceil((column * (count - 1)) / columns);
		const last =
			column === columns - 1
				? count - 1
				: Math.ceil(((column + 1) * (count - 1)) / columns) - 1;
		if (last < first) continue;
		kept.add(first);
		kept.add(last);
		for (const values of series) {
			let low: number | undefined;
			let high: number | undefined;
			for (let position = first; position <= last; position++) {
				const value = values[position] ?? 0;
				if (!Number.isFinite(value)) {
					if (position > 0) kept.add(position - 1);
					kept.add(position);
					if (position < count - 1) kept.add(position + 1);
					continue;
				}
				if (low === undefined || value < (values[low] ?? 0)) low = position;
				if (high === undefined || value > (values[high] ?? 0)) high = position;
			}
			if (low !== undefined) kept.add(low);
			if (high !== undefined) kept.add(high);
		}
	}
	return kept;
}

/** Each series' values by position, from rows in any order. */
export function seriesValues<R extends { position: number; series: string }>(
	rows: readonly R[],
	value: (row: R) => number,
): Map<string, number[]> {
	const bySeries = new Map<string, number[]>();
	for (const row of rows) {
		const values = bySeries.get(row.series) ?? [];
		values[row.position] = value(row);
		bySeries.set(row.series, values);
	}
	return bySeries;
}
