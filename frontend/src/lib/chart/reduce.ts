// Indices into `ys` (NaN marks a skipped value) from `from` to `to` inclusive, at most two
// per bucket: the bucket's lowest and highest, in order. A bucket holding only skipped
// values keeps its first index, which the caller draws as a gap.
export function reduceMinMax(
	ys: ArrayLike<number>,
	from: number,
	to: number,
	buckets: number,
): number[] {
	const count = to - from + 1;
	const kept: number[] = [];
	if (count <= 2 * buckets) {
		for (let index = from; index <= to; index += 1) {
			kept.push(index);
		}
		return kept;
	}
	for (let bucket = 0; bucket < buckets; bucket += 1) {
		const start = from + Math.floor((bucket * count) / buckets);
		const end = from + Math.floor(((bucket + 1) * count) / buckets);
		let low = -1;
		let high = -1;
		for (let index = start; index < end; index += 1) {
			const value = ys[index] as number;
			if (Number.isNaN(value)) {
				continue;
			}
			if (low < 0 || value < (ys[low] as number)) {
				low = index;
			}
			if (high < 0 || value > (ys[high] as number)) {
				high = index;
			}
		}
		if (low < 0) {
			kept.push(start);
		} else if (low === high) {
			kept.push(low);
		} else {
			kept.push(Math.min(low, high), Math.max(low, high));
		}
	}
	return kept;
}
