import { create } from "zustand";

type Target = { project: string; name: string; runId: string };

type Opened = Target & { at: number };

// The dialog lets go of its target once the run is read as no longer live, so the
// next live run never reopens it.
export const useCancelSolve = create<{
	target: Opened | null;
	open: (target: Target) => void;
	close: () => void;
}>((set) => ({
	target: null,
	open: (target) => set({ target: { ...target, at: Date.now() } }),
	close: () => set({ target: null }),
}));
