import { create } from "zustand";
import type { DataGridHandle } from "@/components/data-grid";
import type { MapType } from "@/features/map/constants";

type MapTableState = {
	type: MapType;
	reveal: string | null;
	grid: DataGridHandle | null;
};

export const useMapTable = create<MapTableState>(() => ({
	type: "buses",
	reveal: null,
	grid: null,
}));
