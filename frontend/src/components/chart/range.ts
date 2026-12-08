import type { ChartEntry, ChartType } from "@/components/chart/types";

export const STACKED: ReadonlySet<ChartType> = new Set([
	"stacked-column",
	"stacked-area",
	"stacked-line",
]);

/** The types that show each entry's share of the whole, from one grouping. */
export const PART_OF_WHOLE: ReadonlySet<ChartType> = new Set([
	"pie",
	"treemap",
]);

const finite = (value: number | undefined) =>
	value !== undefined && Number.isFinite(value) ? value : 0;

export const finiteSum = (values: readonly number[]) =>
	values.reduce((total, value) => total + finite(value), 0);

/**
 * Stacked: from the lowest stack below zero to the highest above it; otherwise from the
 * lowest value to the highest, and, when `banded`, each band's ends and reference. Only
 * the first `positions` count: past them nothing is drawn.
 * Undefined when every value is zero.
 */
export function valueRange(
	panels: readonly (readonly ChartEntry[])[],
	{
		stacked,
		banded = false,
		positions = Number.POSITIVE_INFINITY,
	}: { stacked: boolean; banded?: boolean; positions?: number },
): readonly [number, number] | undefined {
	let low = 0;
	let high = 0;
	for (const entries of panels) {
		const count = Math.min(
			positions,
			Math.max(
				0,
				...entries.map((entry) =>
					Math.max(
						entry.values.length,
						entry.negative.length,
						banded ? (entry.band?.lower.length ?? 0) : 0,
						banded ? (entry.band?.upper.length ?? 0) : 0,
						banded ? (entry.reference?.length ?? 0) : 0,
					),
				),
			),
		);
		for (let position = 0; position < count; position++) {
			let below = 0;
			let above = 0;
			for (const entry of entries) {
				if (stacked) {
					above += finite(entry.values[position]);
					below += finite(entry.negative[position]);
				} else {
					// The line draws the net value, and leaves a gap where it is not finite.
					const net = finite(
						(entry.values[position] ?? 0) + (entry.negative[position] ?? 0),
					);
					above = Math.max(
						above,
						net,
						banded ? finite(entry.band?.upper[position]) : above,
						banded ? finite(entry.reference?.[position]) : above,
					);
					below = Math.min(
						below,
						net,
						banded ? finite(entry.band?.lower[position]) : below,
						banded ? finite(entry.reference?.[position]) : below,
					);
				}
			}
			high = Math.max(high, above);
			low = Math.min(low, below);
		}
	}
	return low === high ? undefined : [low, high];
}

// The nearest of 1, 2 and 5 times a power of ten, as D3's ticks choose.
function tickStep(span: number, count: number) {
	const raw = span / count;
	const power = 10 ** Math.floor(Math.log10(raw));
	const ratio = raw / power;
	const factor =
		ratio >= Math.sqrt(50)
			? 10
			: ratio >= Math.sqrt(10)
				? 5
				: ratio >= Math.sqrt(2)
					? 2
					: 1;
	return power * factor;
}

/** Round ticks in about `count` steps whose first and last hold `range`. */
export function roundTicks(
	[low, high]: readonly [number, number],
	count: number,
): number[] {
	// Counting in steps by the inverse of a step under one keeps 1.3 / 0.1 from
	// rounding up to 14.
	const steps = (value: number, step: number) =>
		step < 1 ? value * Math.round(1 / step) : value / step;
	const at = (index: number, step: number) =>
		step < 1 ? index / Math.round(1 / step) : index * step;
	const ends = (step: number) =>
		[
			Math.floor(steps(low, step) + 1e-9),
			Math.ceil(steps(high, step) - 1e-9),
		] as const;
	// Widening to the step can call for a larger step; a few rounds settle it.
	let step = tickStep(high - low, count);
	for (let round = 0; round < 10; round++) {
		const [first, last] = ends(step);
		const next = tickStep(at(last, step) - at(first, step), count);
		if (next === step) break;
		step = next;
	}
	const [first, last] = ends(step);
	return Array.from({ length: last - first + 1 }, (_, index) =>
		at(first + index, step),
	);
}
