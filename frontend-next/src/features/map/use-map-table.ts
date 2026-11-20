import { create } from "zustand";
import type { DataGridHandle } from "@/components/data-grid";
import type { MapType } from "@/features/map/constants";
import { parseSelected, type Selection } from "@/features/map/utils";

type MapTableState = {
	type: MapType;
	reveal: Selection | null;
	grid: DataGridHandle | null;
};

export const useMapTable = create<MapTableState>(() => ({
	type: "buses",
	reveal: null,
	grid: null,
}));

export function enterSelection(selected: string | undefined) {
	const reveal = parseSelected(selected);
	useMapTable.setState({ type: reveal?.type ?? "buses", reveal });
}

export function revealSelection(selected: string | undefined) {
	const next = parseSelected(selected);
	const { type, grid } = useMapTable.getState();
	const here = next !== null && type === next.type;
	grid?.selectRow(here ? next.name : null);
	if (next === null || (here && grid?.scrollToRow(next.name)))
		useMapTable.setState({ reveal: null });
	else useMapTable.setState({ type: next.type, reveal: next });
}
