import { create } from "zustand";

type Target = { project: string; name: string; editing?: string };

export const useCustomStatisticPanel = create<{
	target: Target | null;
	// Counts each opening, so a save that ends after its panel closed leaves a later one.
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
