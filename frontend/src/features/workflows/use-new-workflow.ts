import { create } from "zustand";

export const useNewWorkflow = create<{
	project?: string;
	// Changes on every open and close, so a Create still reading can tell it was cancelled.
	session: number;
	open: (project: string) => void;
	close: () => void;
}>((set) => ({
	project: undefined,
	session: 0,
	open: (project) => set(({ session }) => ({ project, session: session + 1 })),
	close: () =>
		set(({ session }) => ({ project: undefined, session: session + 1 })),
}));
