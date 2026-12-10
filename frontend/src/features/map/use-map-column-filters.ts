import { useCallback } from "react";
import type { ColumnFilters } from "@/features/components/column-filters";
import type { MapType } from "@/features/map/constants";
import { useMapTable } from "@/features/map/use-map-table";

const NO_FILTERS: ColumnFilters = {};

/** The map table's column filters for `type` at `at`, for `useColumnFilters`. */
export function useMapColumnFilters(at: string, type: MapType) {
	const held = useMapTable((state) =>
		state.filters?.at === at && state.filters.type === type
			? state.filters.value
			: NO_FILTERS,
	);
	const change = useCallback(
		async (next: (filters: ColumnFilters) => ColumnFilters) =>
			useMapTable.setState(({ filters }) => {
				const value = next(
					filters?.at === at && filters.type === type
						? filters.value
						: NO_FILTERS,
				);
				return {
					filters: Object.keys(value).length === 0 ? null : { at, type, value },
				};
			}),
		[at, type],
	);
	return { held, change };
}
