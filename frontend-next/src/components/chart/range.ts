import type { ChartEntry, ChartType } from "@/components/chart/types";

export const STACKED: ReadonlySet<ChartType> = new Set([
	"stacked-column",
	"stacked-area",
	"stacked-line",
]);

/**
 * The value range over the given panels, holding zero: from the lowest stack below
 * zero to the highest above it when `stacked`, else from the lowest value to the
 * highest. Undefined when every value is zero.
 */
export function valueRange(
	panels: readonly (readonly ChartEntry[])[],
	stacked: boolean,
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
				if (stacked) {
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
	return low === high ? undefined : [low, high];
}
