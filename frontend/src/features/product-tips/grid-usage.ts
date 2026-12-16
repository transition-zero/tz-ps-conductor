import type { DataGridUsage } from "@/components/data-grid";
import type { UsageEvents } from "./events";
import { trackSettled } from "./track-settled";

export type UsageGrid = UsageEvents["grid_sorted"]["grid"];

/** Sends what a person does to `grid`'s sort, filters and columns, once each burst
 * settles. */
export function trackGrid(grid: UsageGrid) {
	return (usage: DataGridUsage) => {
		switch (usage.event) {
			case "sorted":
				trackSettled("grid_sorted", { grid, direction: usage.direction });
				return;
			case "filtered":
				trackSettled("grid_filtered", {
					grid,
					kind: usage.kind,
					filters: usage.filters,
					rows_shown: usage.shown,
					cleared: usage.cleared ? "yes" : "no",
				});
				return;
			case "resized":
				trackSettled("column_resized", { grid, how: "drag" });
				return;
			case "moved":
				trackSettled("column_moved", { grid });
		}
	};
}
