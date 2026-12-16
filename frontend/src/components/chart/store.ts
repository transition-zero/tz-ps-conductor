import { createContext, useContext } from "react";
import { createStore, useStore } from "zustand";
import type { ChartEntry, ChartWindow } from "@/components/chart/types";

export const entryId = (entry: ChartEntry) => entry.id ?? entry.label;

export interface ChartState {
	hidden: ReadonlySet<string>;
	hovered: number | null;
	highlighted: string | null;
	toggle: (id: string) => void;
	only: (id: string, ids: readonly string[]) => void;
	setHidden: (ids: Iterable<string>) => void;
	showAll: () => void;
	hover: (position: number | null) => void;
	highlight: (id: string | null) => void;
	/** The legend's filter text: lines whose label does not hold it are faded. */
	filter: string;
	setFilter: (filter: string) => void;
	window: ChartWindow | null;
	/** The window `reset` returns to: the whole period unless set. */
	home: ChartWindow | null;
	/** Null is the whole period. */
	zoom: (window: ChartWindow | null) => void;
	reset: () => void;
	shareY: boolean;
	setShareY: (shareY: boolean) => void;
}

export type ChartStore = ReturnType<typeof createChartStore>;

export const sameWindow = (a: ChartWindow | null, b: ChartWindow | null) =>
	a?.offset === b?.offset && a?.length === b?.length;

export const createChartStore = (
	window: ChartWindow | null = null,
	home: ChartWindow | null = null,
) =>
	createStore<ChartState>()((set) => ({
		hidden: new Set(),
		hovered: null,
		highlighted: null,
		toggle: (id) =>
			set(({ hidden }) => {
				const next = new Set(hidden);
				if (!next.delete(id)) next.add(id);
				return { hidden: next };
			}),
		only: (id, ids) =>
			set({ hidden: new Set(ids.filter((other) => other !== id)) }),
		setHidden: (ids) => set({ hidden: new Set(ids) }),
		showAll: () => set({ hidden: new Set() }),
		hover: (hovered) => set({ hovered }),
		highlight: (highlighted) => set({ highlighted }),
		filter: "",
		setFilter: (filter) => set({ filter }),
		window,
		home,
		zoom: (window) =>
			set((state) =>
				sameWindow(state.window, window) ? state : { window, hovered: null },
			),
		reset: () =>
			set((state) =>
				sameWindow(state.window, state.home)
					? state
					: { window: state.home, hovered: null },
			),
		shareY: true,
		setShareY: (shareY) => set({ shareY }),
	}));

/**
 * A store shared by every `Chart` under it. The window and the hovered position are
 * indices into positions, so those charts must share one set of positions: a chart with
 * fewer clears a hover past its last one.
 */
export const ChartStoreContext = createContext<ChartStore | null>(null);

export function useChartStore<T>(selector: (state: ChartState) => T): T {
	const store = useContext(ChartStoreContext);
	if (!store) throw new Error("useChartStore needs a Chart above it");
	return useStore(store, selector);
}
