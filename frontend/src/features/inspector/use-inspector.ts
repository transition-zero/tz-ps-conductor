import { create } from "zustand";
import type { DraftRecord } from "@/features/drafts/record";
import { track } from "@/features/product-tips/track";

export type InspectorTarget = {
	framework: string;
	type: string;
	component: string;
	project: string;
	name: string;
	version: string;
	pinned?: string;
	// The draft the map still draws while a save lands; shown read-only in place of the
	// live one, which the save has cleared.
	held?: DraftRecord;
	container: HTMLElement;
	returnFocus: HTMLElement;
	onClose: () => void;
};

export const useInspector = create<{
	target: InspectorTarget | null;
	shown: InspectorTarget | null;
	// The panel holds input that leaving edit mode would lose.
	unsaved: boolean;
	// What waits on Discard your input?.
	asking: (() => void) | null;
	open: (target: InspectorTarget) => void;
	close: () => void;
	closed: () => void;
	setUnsaved: (unsaved: boolean) => void;
	// Runs `action` now, or once Discard your input? is answered Discard.
	guard: (action: () => void) => void;
	discard: () => void;
	keep: () => void;
}>((set, get) => ({
	target: null,
	shown: null,
	unsaved: false,
	asking: null,
	open: (target) => {
		if (get().target === null)
			track("panel_toggled", { panel: "inspector", open: "yes" });
		set({ target, shown: target });
	},
	close: () => {
		if (get().target !== null)
			track("panel_toggled", { panel: "inspector", open: "no" });
		set({ target: null, unsaved: false, asking: null });
	},
	closed: () => set((state) => (state.target === null ? { shown: null } : {})),
	setUnsaved: (unsaved) => set({ unsaved }),
	guard: (action) => {
		if (get().unsaved) set({ asking: action });
		else action();
	},
	discard: () => {
		const { asking } = get();
		set({ unsaved: false, asking: null });
		asking?.();
	},
	keep: () => set({ asking: null }),
}));
