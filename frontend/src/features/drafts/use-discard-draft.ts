import { create } from "zustand";

type Network = { project: string; name: string };

export const useDiscardDraft = create<{
	network: Network | null;
	open: (network: Network) => void;
	close: (only?: Network) => void;
}>((set) => ({
	network: null,
	open: (network) => set({ network: { ...network } }),
	close: (only) =>
		set((state) =>
			only === undefined || state.network === only ? { network: null } : state,
		),
}));
