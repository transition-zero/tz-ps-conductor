import { create } from "zustand";

export const useTypeListHidden = create<{
	hidden: boolean;
	toggle: () => void;
}>((set) => ({
	hidden: false,
	toggle: () => set(({ hidden }) => ({ hidden: !hidden })),
}));
