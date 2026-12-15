import { create } from "zustand";
import type { Gap } from "@/features/workflows/form";

interface WorkflowPicker {
	// The gap whose step picker is open, by `gapKey`.
	openAt: string | undefined;
	setOpenAt: (key: string | undefined) => void;
}

/** Which gap's step picker is open: its (+) and a node's "Add a step after" both open it. */
export const useWorkflowPicker = create<WorkflowPicker>()((set) => ({
	openAt: undefined,
	setOpenAt: (openAt) => set({ openAt }),
}));

// A gap's own identity, which holds while steps come and go around it; `prefix` is the
// path of the calls around its block, since each use of a function draws its gaps.
export const gapKey = (gap: Gap, prefix = "") =>
	JSON.stringify(
		gap.block.function === undefined && prefix === ""
			? [gap.block.owner, gap.block.branch, gap.after]
			: [
					gap.block.owner,
					gap.block.branch,
					gap.after,
					gap.block.function,
					prefix,
				],
	);
