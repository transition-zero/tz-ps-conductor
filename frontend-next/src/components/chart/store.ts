import { createContext, useContext } from "react";
import { createStore, useStore } from "zustand";
import type { ChartWindow } from "@/components/chart/types";

export interface ChartState {
	hidden: ReadonlySet<string>;
	hovered: number | null;
	highlighted: string | null;
	toggle: (label: string) => void;
	only: (label: string, labels: readonly string[]) => void;
	showAll: () => void;
	hover: (position: number | null) => void;
	highlight: (label: string | null) => void;
	window: ChartWindow | null;
	zoom: (window: ChartWindow | null) => void;
	shareY: boolean;
	setShareY: (shareY: boolean) => void;
}

export type ChartStore = ReturnType<typeof createChartStore>;

export const createChartStore = () =>
	createStore<ChartState>()((set) => ({
		hidden: new Set(),
		hovered: null,
		highlighted: null,
		toggle: (label) =>
			set(({ hidden }) => {
				const next = new Set(hidden);
				if (!next.delete(label)) next.add(label);
				return { hidden: next };
			}),
		only: (label, labels) =>
			set({ hidden: new Set(labels.filter((other) => other !== label)) }),
		showAll: () => set({ hidden: new Set() }),
		hover: (hovered) => set({ hovered }),
		highlight: (highlighted) => set({ highlighted }),
		window: null,
		zoom: (window) =>
			set((state) =>
				state.window?.offset === window?.offset &&
				state.window?.length === window?.length
					? state
					: { window, hovered: null },
			),
		shareY: true,
		setShareY: (shareY) => set({ shareY }),
	}));

export const ChartStoreContext = createContext<ChartStore | null>(null);

export function useChartStore<T>(selector: (state: ChartState) => T): T {
	const store = useContext(ChartStoreContext);
	if (!store) throw new Error("useChartStore needs a Chart above it");
	return useStore(store, selector);
}
