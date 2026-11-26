/**
 * The positions an M4 line keeps across `columns` pixel columns: in each column, its
 * first and last position and every series' lowest and highest. A line through them
 * draws the same pixels as one through every position. Undefined when no column holds
 * more than one position.
 */
export function m4Positions(
	series: readonly (readonly number[])[],
	columns: number,
): Set<number> | undefined {
	const count = Math.max(0, ...series.map((values) => values.length));
	if (columns < 1 || count <= columns) return undefined;
	const kept = new Set<number>();
	for (let column = 0; column < columns; column++) {
		const first = Math.floor((column * count) / columns);
		const last = Math.floor(((column + 1) * count) / columns) - 1;
		if (last < first) continue;
		kept.add(first);
		kept.add(last);
		for (const values of series) {
			let low = first;
			let high = first;
			for (let position = first + 1; position <= last; position++) {
				const value = values[position] ?? 0;
				if (value < (values[low] ?? 0)) low = position;
				if (value > (values[high] ?? 0)) high = position;
			}
			kept.add(low);
			kept.add(high);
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
