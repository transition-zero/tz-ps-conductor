import { useCallback, useState } from "react";
import type { CellRange } from "@/components/data-grid";

/**
 * The chart's shade for the timesteps a values grid selects, whose row ids are timestep
 * indexes. A selection of the whole window `[start, end)` shades nothing, as the design
 * does.
 */
export function useSelectionShade(start: number, end: number) {
	const [selected, setSelected] = useState<{ from: number; to: number }>();
	// A range's rows are contiguous timesteps, so its ends bound it.
	const onCellRangeChange = useCallback((range: CellRange | undefined) => {
		const first = range?.rowIds[0];
		const last = range?.rowIds.at(-1);
		const next =
			first === undefined || last === undefined
				? undefined
				: {
						from: Math.min(Number(first), Number(last)),
						to: Math.max(Number(first), Number(last)) + 1,
					};
		setSelected((prev) =>
			prev?.from === next?.from && prev?.to === next?.to ? prev : next,
		);
	}, []);
	const shade =
		selected && (selected.from > start || selected.to < end)
			? selected
			: undefined;
	return { shade, onCellRangeChange };
}
