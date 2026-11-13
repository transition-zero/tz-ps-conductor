import { act } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import type * as Zustand from "zustand";

export * from "zustand";

const actual = await vi.importActual<typeof Zustand>("zustand");
const resets = new Set<() => void>();

const createUncurried = <T>(creator: Zustand.StateCreator<T>) => {
	const store = actual.create(creator);
	resets.add(() => store.setState(store.getInitialState(), true));
	return store;
};

export const create = (<T>(creator?: Zustand.StateCreator<T>) =>
	creator ? createUncurried(creator) : createUncurried) as typeof actual.create;

afterEach(() => {
	act(() => {
		for (const reset of resets) reset();
	});
});
