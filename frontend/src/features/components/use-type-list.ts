import { create } from "zustand";

export const useTypeList = create<{
	hidden: boolean;
	advanced: boolean;
	toggleHidden: () => void;
	toggleAdvanced: () => void;
}>((set) => ({
	hidden: false,
	advanced: false,
	toggleHidden: () => set(({ hidden }) => ({ hidden: !hidden })),
	toggleAdvanced: () => set(({ advanced }) => ({ advanced: !advanced })),
}));
