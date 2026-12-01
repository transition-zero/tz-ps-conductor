import type { CSSProperties } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export const SIDE_PANEL_MIN_PX = 320;
// What the panel leaves its row for the grid beside it, and the gap between them.
export const SIDE_PANEL_GRID_ROOM_PX = 396;

export const useSidePanelWidths = create<Record<string, number | undefined>>()(
	persist(() => ({}), { name: "conductor:side-panel-width" }),
);

/**
 * A docked side panel's width, kept per `panel` across visits and never more than its
 * row leaves beside the grid. Spread `style` on the panel, give it
 * `md:w-(--side-panel-width)` and `relative`, and render `<SidePanelEdge {...edge} />`
 * as its direct child; the panel's parent must be the row that caps it.
 */
export function useSidePanelWidth(panel: string, initial: number) {
	const saved = useSidePanelWidths((widths) => widths[panel]) ?? initial;
	return {
		style: {
			"--side-panel-width": `clamp(${SIDE_PANEL_MIN_PX}px, ${saved}px, max(${SIDE_PANEL_MIN_PX}px, calc(100% - ${SIDE_PANEL_GRID_ROOM_PX}px)))`,
		} as CSSProperties,
		edge: { panel, initial },
	};
}
