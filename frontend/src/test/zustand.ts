import { act } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import type * as Zustand from "zustand";

const actual = await vi.importActual<typeof Zustand>("zustand");
const resets = new Set<() => void>();

const createUncurried = <T>(creator: Zustand.StateCreator<T>) => {
	const store = actual.create(creator);
	resets.add(() => store.setState(store.getInitialState(), true));
	return store;
};

export const create = (<T>(creator?: Zustand.StateCreator<T>) =>
	creator ? createUncurried(creator) : createUncurried) as typeof actual.create;

const createStoreUncurried = <T>(creator: Zustand.StateCreator<T>) => {
	const store = actual.createStore(creator);
	resets.add(() => store.setState(store.getInitialState(), true));
	return store;
};

export const createStore = (<T>(creator?: Zustand.StateCreator<T>) =>
	creator
		? createStoreUncurried(creator)
		: createStoreUncurried) as typeof actual.createStore;

afterEach(() => {
	act(() => {
		for (const reset of resets) {
			try {
				reset();
			} catch (error) {
				// A persisted store's reset writes to storage, which a test may still block.
				if (!(error instanceof DOMException)) throw error;
			}
		}
	});
});
