import { create } from "zustand";
import type { AddCustomStatisticPlace } from "@/features/statistics/utils";

type Target = { project: string; name: string; editing?: string };

export const useCustomStatisticPanel = create<{
	target: Target | null;
	// Kept once the panel closes, as the focus goes back to it after.
	opener: AddCustomStatisticPlace | null;
	// Counts each opening, so a save that ends after its panel closed leaves a later one.
	session: number;
	open: (target: Target, opener: AddCustomStatisticPlace) => void;
	// Closes only the opening `session` names, when given.
	close: (session?: number) => void;
}>((set) => ({
	target: null,
	opener: null,
	session: 0,
	open: (target, opener) =>
		set(({ session }) => ({ target, opener, session: session + 1 })),
	close: (session) =>
		set((state) =>
			session === undefined || session === state.session
				? { target: null }
				: {},
		),
}));
