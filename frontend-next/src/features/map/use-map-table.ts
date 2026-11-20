import { create } from "zustand";
import type { DataGridHandle } from "@/components/data-grid";
import type { MapType } from "@/features/map/constants";
import type { Selection } from "@/features/map/utils";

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
