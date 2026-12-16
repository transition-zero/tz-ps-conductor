import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	saveView,
	useSavedViews,
	useTypeViews,
} from "@/features/components/use-saved-views";
import { act, renderHook } from "@/test/render";

const STORE = "conductor:column-views";

type Saved = Record<string, { name: string; columns: string[] }[]>;

const setStored = Storage.prototype.setItem;

const otherTab = (views: Saved) =>
	setStored.call(
		localStorage,
		STORE,
		JSON.stringify({ state: { views }, version: 1 }),
	);

const stored = (): Saved =>
	JSON.parse(localStorage.getItem(STORE) ?? "{}").state.views;

function refuse() {
	return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
		this: Storage,
		key,
		value,
	) {
		if (key === STORE) throw new DOMException("Full", "QuotaExceededError");
		setStored.call(this, key, value);
	});
}

afterEach(() => {
	vi.restoreAllMocks();
});

beforeEach(() => {
	localStorage.clear();
	// As another tab's clear, which also lets go of what this tab could not store.
	window.dispatchEvent(
		new StorageEvent("storage", { storageArea: localStorage, key: null }),
	);
});

test("a view this tab could not store rides on no later write, so another tab's views of that type stay", () => {
	// Arrange
	const refusing = refuse();
	saveView("pypsa", "generators", "Refused", ["bus"]);
	refusing.mockRestore();
	otherTab({ "pypsa:generators": [{ name: "B", columns: ["x"] }] });

	// Act
	saveView("pypsa", "buses", "Of buses", ["y"]);

	// Assert
	expect(stored()).toEqual({
		"pypsa:generators": [{ name: "B", columns: ["x"] }],
		"pypsa:buses": [{ name: "Of buses", columns: ["y"] }],
	});
	const { result } = renderHook(() => useTypeViews("pypsa", "generators"));
	expect(result.current).toEqual([{ name: "B", columns: ["x"] }]);
});

test("a view this tab could not store is not written by a later save of another type, and stays shown here", () => {
	// Arrange
	const refusing = refuse();
	saveView("pypsa", "generators", "Refused", ["bus"]);
	refusing.mockRestore();

	// Act
	saveView("pypsa", "buses", "Of buses", ["y"]);

	// Assert
	expect(stored()).toEqual({
		"pypsa:buses": [{ name: "Of buses", columns: ["y"] }],
	});
	const { result } = renderHook(() => useTypeViews("pypsa", "generators"));
	expect(result.current).toEqual([{ name: "Refused", columns: ["bus"] }]);
});

test("a store cleared in another tab drops the views this tab could not store", () => {
	// Arrange
	const refusing = refuse();
	saveView("pypsa", "generators", "Refused", ["bus"]);
	refusing.mockRestore();
	const { result } = renderHook(() => useTypeViews("pypsa", "generators"));
	expect(result.current).toEqual([{ name: "Refused", columns: ["bus"] }]);

	// Act
	localStorage.clear();
	act(() => {
		window.dispatchEvent(
			new StorageEvent("storage", { storageArea: localStorage, key: null }),
		);
	});
	saveView("pypsa", "buses", "Of buses", ["y"]);

	// Assert
	expect(result.current).toEqual([]);
	expect(stored()).toEqual({
		"pypsa:buses": [{ name: "Of buses", columns: ["y"] }],
	});
});

test("a change is one write to storage", () => {
	// Arrange
	const writes = vi.spyOn(Storage.prototype, "setItem");

	// Act
	saveView("pypsa", "generators", "Mine", ["bus"]);

	// Assert
	expect(writes.mock.calls.filter(([key]) => key === STORE)).toHaveLength(1);
});

test("where the browser blocks storage from the start, a save warns that it was not saved and says nothing of a save", async () => {
	// Arrange
	vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
		throw new DOMException("Blocked", "SecurityError");
	});
	vi.resetModules();
	const { toast } = await import("@/ui/toast");
	const added = vi.spyOn(toast, "add");
	const store = await import("@/features/components/use-saved-views");

	// Act
	store.saveView("pypsa", "generators", "Mine", ["bus"]);

	// Assert
	expect(added.mock.calls.map(([options]) => options.title)).toEqual([
		"This browser did not save the view.",
	]);
});

test("a view saved here and deleted in another tab stays deleted here, and a later save does not bring it back", () => {
	// Arrange
	otherTab({ "pypsa:generators": [] });
	saveView("pypsa", "generators", "Mine", ["bus"]);
	const { result } = renderHook(() => useTypeViews("pypsa", "generators"));

	// Act
	otherTab({ "pypsa:generators": [] });
	act(() => {
		window.dispatchEvent(
			new StorageEvent("storage", {
				storageArea: localStorage,
				key: STORE,
				newValue: localStorage.getItem(STORE),
			}),
		);
	});
	act(() => {
		saveView("pypsa", "generators", "Other", ["carrier"]);
	});

	// Assert
	expect(result.current).toEqual([{ name: "Other", columns: ["carrier"] }]);
	expect(stored()).toEqual({
		"pypsa:generators": [{ name: "Other", columns: ["carrier"] }],
	});
});

test("after a refused save this tab holds what storage holds, and shows the refused view over it", () => {
	// Arrange
	otherTab({ "pypsa:generators": [{ name: "Kept", columns: ["bus"] }] });
	const refusing = refuse();

	// Act
	saveView("pypsa", "generators", "Refused", ["carrier"]);

	// Assert
	refusing.mockRestore();
	expect(useSavedViews.getState().stored).toEqual(stored());
	const { result } = renderHook(() => useTypeViews("pypsa", "generators"));
	expect(result.current.map(({ name }) => name)).toEqual(["Kept", "Refused"]);
});

test("a change to session storage under the same key changes nothing here", () => {
	// Arrange
	const refusing = refuse();
	saveView("pypsa", "generators", "Refused", ["bus"]);
	refusing.mockRestore();
	const { result } = renderHook(() => useTypeViews("pypsa", "generators"));

	// Act
	act(() => {
		window.dispatchEvent(
			new StorageEvent("storage", {
				storageArea: sessionStorage,
				key: STORE,
				newValue: null,
			}),
		);
	});

	// Assert
	expect(result.current).toEqual([{ name: "Refused", columns: ["bus"] }]);
});

test("a refused save is the one write it tries", () => {
	// Arrange
	otherTab({ "pypsa:generators": [{ name: "Kept", columns: ["bus"] }] });
	const refusing = refuse();

	// Act
	saveView("pypsa", "generators", "Refused", ["carrier"]);

	// Assert
	expect(refusing.mock.calls.filter(([key]) => key === STORE)).toHaveLength(1);
});

test("a storage event while the browser blocks storage changes nothing here", () => {
	// Arrange
	const refusing = refuse();
	saveView("pypsa", "generators", "Refused", ["bus"]);
	refusing.mockRestore();
	const { result } = renderHook(() => useTypeViews("pypsa", "generators"));
	const event = new StorageEvent("storage", {
		storageArea: sessionStorage,
		key: STORE,
		newValue: null,
	});
	vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
		throw new DOMException("Blocked", "SecurityError");
	});
	const errors: unknown[] = [];
	const onError = (error: ErrorEvent) => {
		errors.push(error.error);
		error.preventDefault();
	};
	window.addEventListener("error", onError);

	// Act
	act(() => {
		window.dispatchEvent(event);
	});

	// Assert
	window.removeEventListener("error", onError);
	expect(errors).toEqual([]);
	expect(result.current).toEqual([{ name: "Refused", columns: ["bus"] }]);
});
