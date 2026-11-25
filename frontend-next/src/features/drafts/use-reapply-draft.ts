import { create } from "zustand";

type Network = { project: string; name: string };

export const useReapplyDraft = create<{
	network: Network | null;
	open: (network: Network) => void;
	close: () => void;
}>((set) => ({
	network: null,
	open: (network) => set({ network }),
	close: () => set({ network: null }),
}));
