import { create } from "zustand";
import type { DataGridHandle } from "@/components/data-grid";
import type { ColumnFilters } from "@/features/components/column-filters";
import type { MapType } from "@/features/map/constants";
import type { Selection } from "@/features/map/selection";

type MapTableState = {
	type: MapType;
	reveal: (Selection & { at: string }) | null;
	grid: DataGridHandle | null;
	shows: string | null;
	// The table's column filters, for the type at the place (`tableAt`) they were set on.
	filters: { at: string; type: MapType; value: ColumnFilters } | null;
};

export const useMapTable = create<MapTableState>(() => ({
	type: "buses",
	reveal: null,
	grid: null,
	shows: null,
	filters: null,
}));
