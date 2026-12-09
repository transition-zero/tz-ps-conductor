import { create } from "zustand";

type Network = { project: string; name: string };

export const useDiscardDraft = create<{
	network: Network | null;
	// By draft key, how many discards this tab has stored.
	discards: Readonly<Record<string, number>>;
	discarded: (key: string) => void;
	open: (network: Network) => void;
	close: (only?: Network) => void;
}>((set) => ({
	network: null,
	discards: {},
	discarded: (key) =>
		set(({ discards }) => ({
			discards: { ...discards, [key]: (discards[key] ?? 0) + 1 },
		})),
	open: (network) => set({ network: { ...network } }),
	close: (only) =>
		set((state) =>
			only === undefined || state.network === only ? { network: null } : state,
		),
}));
