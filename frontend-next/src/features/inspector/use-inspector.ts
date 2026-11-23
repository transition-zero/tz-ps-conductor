import { create } from "zustand";

export type InspectorTarget = {
	framework: string;
	type: string;
	component: string;
	project: string;
	name: string;
	version: string;
	pinned?: string;
	container: HTMLElement;
	returnFocus: HTMLElement;
	onClose: () => void;
};

export const useInspector = create<{
	target: InspectorTarget | null;
	shown: InspectorTarget | null;
	open: (target: InspectorTarget) => void;
	close: () => void;
	closed: () => void;
}>((set) => ({
	target: null,
	shown: null,
	open: (target) => set({ target, shown: target }),
	close: () => set({ target: null }),
	closed: () => set((state) => (state.target === null ? { shown: null } : {})),
}));
