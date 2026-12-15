import { create } from "zustand";

interface WorkflowAnnouncer {
	said: string;
	say: (said: string) => void;
}

/** What the canvas's live region says of a node a drag or a move key moves. */
export const useWorkflowAnnouncer = create<WorkflowAnnouncer>()((set) => ({
	said: "",
	say: (said) => set({ said }),
}));
