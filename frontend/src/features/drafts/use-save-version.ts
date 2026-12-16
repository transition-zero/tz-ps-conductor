import { create } from "zustand";
import type { BatchRefusal } from "@/features/drafts/utils";
import type { Chosen } from "@/features/runs/solve-form";

type Network = { project: string; name: string };

export interface CellTarget extends Network {
	// Undefined for the current version.
	version?: string;
	type: string;
	key: string;
	field: string;
	// Going there took Changed or Only off the table it was already on.
	unfiltered?: boolean;
}

export interface SaveSent {
	baseVersion: string;
	moved: readonly { type: string; name: string }[];
}

export interface SaveSettled {
	version: string | null;
	// The current version a save that found nothing to write confirmed.
	kept?: string;
	// What the save sent, as much as a caller needs: its base, and the saved components
	// it renamed or deleted.
	sent?: SaveSent;
}

// `chosen` is the Solve page's options, which the solve takes as they are.
export type OpenedSave = Network & { solve: boolean; chosen?: Chosen };

// `refused` holds the last save's refusals by draft key, until an edit clears them or a
// later save replaces them.
export const useSaveVersion = create<{
	network: OpenedSave | null;
	refused: Readonly<Record<string, readonly BatchRefusal[]>>;
	focus: CellTarget | null;
	// The draft key of a save in flight, which its own new version does not make stale.
	saving: string | null;
	setSaving: (key: string | null) => void;
	// By draft key, the version the last save wrote, null for one that wrote none. A new
	// object each save, so a watcher can tell one save's end from the last.
	wrote: Readonly<Record<string, SaveSettled>>;
	settleSave: (
		key: string,
		version: string | null,
		settled?: Omit<SaveSettled, "version">,
	) => void;
	open: (network: Network, solve: boolean, chosen?: Chosen) => void;
	// Closes only the dialog given, so a save that settles late leaves a later one open.
	close: (opened: OpenedSave) => void;
	refuse: (key: string, refusals: readonly BatchRefusal[]) => void;
	// Without a field, clears every refusal of the entry.
	clearRefusal: (
		key: string,
		type: string,
		name: string,
		field?: string,
	) => void;
	clearRefusals: (
		key: string,
		type: string,
		cells: readonly { name: string; field: string }[],
	) => void;
	goTo: (target: CellTarget) => void;
	// Once the grid has focused the cell, so a later visit does not.
	consumeFocus: () => void;
}>((set) => ({
	network: null,
	refused: {},
	focus: null,
	saving: null,
	setSaving: (saving) => set({ saving }),
	wrote: {},
	settleSave: (key, version, settled) =>
		set(({ wrote }) => ({
			saving: null,
			wrote: { ...wrote, [key]: { version, ...settled } },
		})),
	open: (network, solve, chosen) =>
		set({ network: { ...network, solve, chosen } }),
	close: (opened) =>
		set((state) => (state.network === opened ? { network: null } : {})),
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
	clearRefusals: (key, type, cells) =>
		set(({ refused }) => {
			const held = refused[key];
			if (held === undefined || cells.length === 0) return {};
			const fields = new Map<string, Set<string>>();
			for (const { name, field } of cells) {
				fields.set(name, (fields.get(name) ?? new Set()).add(field));
			}
			return {
				refused: {
					...refused,
					[key]: held.filter(
						(refusal) =>
							refusal.entry.type !== type ||
							fields.get(refusal.entry.name)?.has(refusal.field ?? "name") !==
								true,
					),
				},
			};
		}),
	goTo: (focus) => set({ network: null, focus }),
	consumeFocus: () => set({ focus: null }),
}));
