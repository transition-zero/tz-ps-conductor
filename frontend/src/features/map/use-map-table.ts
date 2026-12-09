import { create } from "zustand";
import type { DataGridHandle } from "@/components/data-grid";
import type { MapType } from "@/features/map/constants";
import type { Selection } from "@/features/map/selection";

type MapTableState = {
	type: MapType;
	reveal: (Selection & { at: string }) | null;
	grid: DataGridHandle | null;
	shows: string | null;
};

export const useMapTable = create<MapTableState>(() => ({
	type: "buses",
	reveal: null,
	grid: null,
	shows: null,
}));
