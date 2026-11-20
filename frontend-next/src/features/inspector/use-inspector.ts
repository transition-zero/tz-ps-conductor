import { create } from "zustand";
import {
	enterSelection,
	revealSelection,
	tableAt,
} from "@/features/map/use-map-table";
import { parseSelected, validateMapSearch } from "@/features/map/utils";

export type InspectorTarget = {
	project: string;
	name: string;
	version: string;
	pinned?: string;
	type: string;
	component: string;
	container: HTMLElement;
	returnFocus: HTMLElement;
	onClose: () => void;
};

export const useInspector = create<{
	target: InspectorTarget | null;
	shown: InspectorTarget | null;
	open: (target: InspectorTarget) => void;
	close: () => void;
	closed: () => void;
}>((set) => ({
	target: null,
	shown: null,
	open: (target) => set({ target, shown: target }),
	close: () => set({ target: null }),
	closed: () => set((state) => (state.target === null ? { shown: null } : {})),
}));

export function followSelection(
	{
		project,
		name,
		version,
	}: { project: string; name: string; version?: string },
	selected: string | undefined,
) {
	const { target, open, close } = useInspector.getState();
	if (target === null) return;
	const next = parseSelected(selected);
	if (
		next === null ||
		target.project !== project ||
		target.name !== name ||
		target.pinned !== version
	) {
		const inside = target.container.contains(document.activeElement);
		close();
		if (inside) target.returnFocus.focus();
	} else if (next.type !== target.type || next.name !== target.component)
		open({ ...target, type: next.type, component: next.name });
}

export const inspectorRoute = {
	validateSearch: validateMapSearch,
	onEnter: ({
		params,
		search,
	}: {
		params: { project: string; name: string; version?: string };
		search: { selected?: string };
	}) => enterSelection(search.selected, tableAt(params)),
	onStay: ({
		params,
		search,
	}: {
		params: { project: string; name: string; version?: string };
		search: { selected?: string };
	}) => {
		followSelection(params, search.selected);
		revealSelection(search.selected, tableAt(params));
	},
	onLeave: () => useInspector.getState().close(),
};
