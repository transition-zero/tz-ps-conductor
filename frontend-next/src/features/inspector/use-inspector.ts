import { create } from "zustand";

export type InspectorTarget = {
	project: string;
	name: string;
	version: string;
	pinned?: string;
	type: string;
	component: string;
	container: HTMLElement;
	returnFocus: HTMLElement;
	onClose: () => void;
};

export const useInspector = create<{
	target: InspectorTarget | null;
	open: (target: InspectorTarget) => void;
	close: () => void;
}>((set) => ({
	target: null,
	open: (target) => set({ target }),
	close: () => set({ target: null }),
}));
