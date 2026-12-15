import { create } from "zustand";
import {
	createJSONStorage,
	persist,
	type StateStorage,
} from "zustand/middleware";
import { track } from "@/features/product-tips/track";

// A browser that refuses a write (a full quota) still keeps the way in memory.
const bestEffort: StateStorage = {
	getItem: (name) => {
		try {
			return localStorage.getItem(name);
		} catch {
			return null;
		}
	},
	setItem: (name, value) => {
		try {
			localStorage.setItem(name, value);
		} catch {
			// Kept in memory only.
		}
	},
	removeItem: (name) => {
		try {
			localStorage.removeItem(name);
		} catch {
			// Kept in memory only.
		}
	},
};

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
		(set, get) => {
			const switchTo = (way: AddWay) => {
				if (get().way !== way) track("add_method_switched", { method: way });
			};
			return {
				way: "row",
				begun: 0,
				setWay: (way) => {
					switchTo(way);
					set(({ begun }) => ({ way, begun: begun + 1 }));
				},
				begin: (way) => {
					const begun = get().begun + 1;
					set({ begun });
					return () => {
						if (get().begun !== begun) return;
						switchTo(way);
						set({ way });
					};
				},
			};
		},
		{
			name: "conductor:add-way",
			storage: createJSONStorage(() => bestEffort),
			partialize: ({ way }) => ({ way }),
		},
	),
);
