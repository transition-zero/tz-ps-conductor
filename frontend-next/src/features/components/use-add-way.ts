import { create } from "zustand";
import { persist } from "zustand/middleware";

// Import CSV… is never remembered.
export type AddWay = "row" | "panel";

export const useAddWay = create<{
	way: AddWay;
	// The adds begun since the page loaded; not remembered.
	begun: number;
	setWay: (way: AddWay) => void;
	// For an add that lands later: answers what records its way once it has landed,
	// which does nothing if another add began meanwhile.
	begin: (way: AddWay) => () => void;
}>()(
	persist(
		(set, get) => ({
			way: "row",
			begun: 0,
			setWay: (way) => set(({ begun }) => ({ way, begun: begun + 1 })),
			begin: (way) => {
				const begun = get().begun + 1;
				set({ begun });
				return () => {
					if (get().begun === begun) set({ way });
				};
			},
		}),
		{ name: "conductor:add-way", partialize: ({ way }) => ({ way }) },
	),
);
