import { afterEach, expect, test, vi } from "vitest";
import { useDismissedRuns } from "@/features/runs/use-dismissed-runs";

const stored = () =>
	JSON.parse(localStorage.getItem("conductor.dismissed-runs") ?? "[]");

afterEach(() => {
	vi.restoreAllMocks();
});

test("a dismissed run is remembered and stored, once", () => {
	// Act
	useDismissedRuns.getState().dismiss(["run-1"]);
	useDismissedRuns.getState().dismiss(["run-1", "run-2"]);

	// Assert
	expect(useDismissedRuns.getState().ids).toEqual(["run-1", "run-2"]);
	expect(stored()).toEqual(["run-1", "run-2"]);
});

test("the sweep drops an id whose run is no longer returned as finished", () => {
	// Arrange
	useDismissedRuns.getState().dismiss(["gone", "kept"]);

	// Act
	useDismissedRuns.getState().sweep(["kept", "never-dismissed"]);

	// Assert
	expect(useDismissedRuns.getState().ids).toEqual(["kept"]);
	expect(stored()).toEqual(["kept"]);
});

test("the sweep keeps the list another tab stored, even one as long as this tab's", () => {
	// Arrange
	useDismissedRuns.getState().dismiss(["mine"]);
	localStorage.setItem("conductor.dismissed-runs", '["theirs"]');

	// Act
	useDismissedRuns.getState().sweep(["theirs"]);

	// Assert
	expect(useDismissedRuns.getState().ids).toEqual(["theirs"]);
});

test("a run another tab dismisses reaches this tab", () => {
	// Arrange
	localStorage.setItem("conductor.dismissed-runs", '["elsewhere"]');

	// Act
	window.dispatchEvent(
		new StorageEvent("storage", { key: "conductor.dismissed-runs" }),
	);

	// Assert
	expect(useDismissedRuns.getState().ids).toEqual(["elsewhere"]);
});

test("a dismissal starts from the list another tab stored, not this tab's copy", () => {
	// Arrange
	localStorage.setItem("conductor.dismissed-runs", '["elsewhere"]');

	// Act
	useDismissedRuns.getState().dismiss(["run-1"]);

	// Assert
	expect(useDismissedRuns.getState().ids).toEqual(["elsewhere", "run-1"]);
});

test("storage that refuses writes keeps the dismissed runs in memory", () => {
	// Arrange
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new DOMException("blocked", "SecurityError");
	});

	// Act
	useDismissedRuns.getState().dismiss(["run-1"]);
	useDismissedRuns.getState().dismiss(["run-2"]);

	// Assert
	expect(useDismissedRuns.getState().ids).toEqual(["run-1", "run-2"]);
	expect(stored()).toEqual([]);
});

test("storage that cannot be read keeps the dismissed runs in memory", () => {
	// Arrange
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
		throw new DOMException("blocked", "SecurityError");
	});

	// Act
	useDismissedRuns.getState().dismiss(["run-1"]);
	useDismissedRuns.getState().dismiss(["run-2"]);

	// Assert
	expect(useDismissedRuns.getState().ids).toEqual(["run-1", "run-2"]);
});
