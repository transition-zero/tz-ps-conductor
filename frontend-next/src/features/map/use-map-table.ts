import { create } from "zustand";
import type { DataGridHandle } from "@/components/data-grid";
import type { MapType } from "@/features/map/constants";
import { parseSelected, type Selection } from "@/features/map/utils";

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

export const tableAt = ({
	project,
	name,
	version,
}: {
	project: string;
	name: string;
	version?: string;
}) => `${project}/${name}/${version ?? ""}`;

export function enterSelection(selected: string | undefined, at: string) {
	const next = parseSelected(selected);
	useMapTable.setState({
		type: next?.type ?? "buses",
		reveal: next && { ...next, at },
	});
}

export function revealSelection(selected: string | undefined, at: string) {
	const next = parseSelected(selected);
	const { type, grid, shows } = useMapTable.getState();
	const live = shows === at ? grid : null;
	const here = next !== null && type === next.type;
	live?.selectRow(here ? next.name : null);
	if (next === null || (here && live?.scrollToRow(next.name)))
		useMapTable.setState({ reveal: null });
	else useMapTable.setState({ type: next.type, reveal: { ...next, at } });
}
