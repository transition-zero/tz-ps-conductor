import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { create } from "zustand";

type Target = { project: string; name: string; run: Run };

// The dialog stays on `run`: it closes once that run is read as settled or replaced,
// and the next live run does not reopen it.
export const useCancelSolve = create<{
	target: Target | null;
	open: (target: Target) => void;
	close: () => void;
}>((set) => ({
	target: null,
	open: (target) => set({ target }),
	close: () => set({ target: null }),
}));
