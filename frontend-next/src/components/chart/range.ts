import type { ChartEntry, ChartType } from "@/components/chart/types";

const STACKED = new Set<ChartType>([
	"stacked-column",
	"stacked-area",
	"stacked-line",
]);
const TICKS = 5;

// The nearest of 1, 2 and 5 times a power of ten, as d3's ticks choose.
function roundStep(span: number) {
	const power = 10 ** Math.floor(Math.log10(span));
	const ratio = span / power;
	return (
		power *
		(ratio >= Math.sqrt(50)
			? 10
			: ratio >= Math.sqrt(10)
				? 5
				: ratio >= Math.sqrt(2)
					? 2
					: 1)
	);
}

/**
 * One value range for every panel, holding zero and rounded out to a round step.
 * Undefined when every value is zero.
 */
export function sharedRange(
	type: ChartType,
	panels: readonly (readonly ChartEntry[])[],
): readonly [number, number] | undefined {
	let low = 0;
	let high = 0;
	for (const entries of panels) {
		const count = Math.max(0, ...entries.map((entry) => entry.values.length));
		for (let position = 0; position < count; position++) {
			let below = 0;
			let above = 0;
			for (const entry of entries) {
				const up = entry.values[position] ?? 0;
				const down = entry.negative[position] ?? 0;
				if (STACKED.has(type)) {
					above += up;
					below += down;
				} else {
					above = Math.max(above, up + down);
					below = Math.min(below, up + down);
				}
			}
			high = Math.max(high, above);
			low = Math.min(low, below);
		}
	}
	if (low === high) return undefined;
	const step = roundStep((high - low) / TICKS);
	return [Math.floor(low / step) * step, Math.ceil(high / step) * step];
}
