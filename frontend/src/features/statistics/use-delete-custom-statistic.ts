import { create } from "zustand";

// `path` is the page it was opened from; leaving it dismisses the confirm.
type Target = {
	project: string;
	name: string;
	statistic: string;
	path: string;
};

export const useDeleteCustomStatistic = create<{
	target: Target | null;
	// Counts each opening, so a delete that ends after its confirm closed leaves a later one.
	session: number;
	open: (target: Target) => void;
	// Closes only the opening `session` names, when given.
	close: (session?: number) => void;
}>((set) => ({
	target: null,
	session: 0,
	open: (target) => set(({ session }) => ({ target, session: session + 1 })),
	close: (session) =>
		set((state) =>
			session === undefined || session === state.session
				? { target: null }
				: {},
		),
}));
