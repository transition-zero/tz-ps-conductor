import { create } from "zustand";
import type { Place } from "@/features/workflows/form";

interface WorkflowPicker {
	// The gap whose step picker is open, by `placeKey`.
	openAt: string | undefined;
	setOpenAt: (key: string | undefined) => void;
}

/** Which gap's step picker is open: its (+) and a node's "Add a step after" both open it. */
export const useWorkflowPicker = create<WorkflowPicker>()((set) => ({
	openAt: undefined,
	setOpenAt: (openAt) => set({ openAt }),
}));

export const placeKey = (place: Place) => JSON.stringify(place);
