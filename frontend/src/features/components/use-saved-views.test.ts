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

beforeEach(async () => {
	localStorage.clear();
	await useSavedViews.persist.rehydrate();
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
		window.dispatchEvent(new StorageEvent("storage", { key: null }));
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
