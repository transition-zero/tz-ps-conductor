import { create } from "zustand";
import { persist } from "zustand/middleware";

// Import CSV… is never remembered.
export type AddWay = "row" | "panel";

export const useAddWay = create<{
	way: AddWay;
	setWay: (way: AddWay) => void;
}>()(
	persist(
		(set) => ({
			way: "row",
			setWay: (way) => set({ way }),
		}),
		{ name: "conductor:add-way", partialize: ({ way }) => ({ way }) },
	),
);
