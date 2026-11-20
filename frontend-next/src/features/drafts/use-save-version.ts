import { create } from "zustand";
import type { BatchRefusal } from "@/features/drafts/utils";

type Network = { project: string; name: string };

export interface CellTarget extends Network {
	type: string;
	key: string;
	field: string;
}

// `refused` holds the last save's refusals by draft key, until an edit clears them.
export const useSaveVersion = create<{
	network: (Network & { solve: boolean }) | null;
	refused: Readonly<Record<string, readonly BatchRefusal[]>>;
	focus: CellTarget | null;
	open: (network: Network, solve: boolean) => void;
	close: () => void;
	refuse: (key: string, refusals: readonly BatchRefusal[]) => void;
	// Without a field, clears every refusal of the entry.
	clearRefusal: (
		key: string,
		type: string,
		name: string,
		field?: string,
	) => void;
	goTo: (target: CellTarget) => void;
	// Once the grid has focused the cell, so a later visit does not.
	consumeFocus: () => void;
}>((set) => ({
	network: null,
	refused: {},
	focus: null,
	open: (network, solve) => set({ network: { ...network, solve } }),
	close: () => set({ network: null }),
	refuse: (key, refusals) =>
		set(({ refused }) => ({ refused: { ...refused, [key]: refusals } })),
	clearRefusal: (key, type, name, field) =>
		set(({ refused }) => {
			const held = refused[key];
			if (held === undefined) return {};
			return {
				refused: {
					...refused,
					[key]: held.filter(
						(refusal) =>
							refusal.entry.type !== type ||
							refusal.entry.name !== name ||
							(field !== undefined && (refusal.field ?? "name") !== field),
					),
				},
			};
		}),
	goTo: (focus) => set({ network: null, focus }),
	consumeFocus: () => set({ focus: null }),
}));
