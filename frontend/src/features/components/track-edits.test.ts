import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	trackAdded,
	trackCellsEdited,
	trackRemoved,
	trackSummed,
} from "@/features/components/track-edits";
import { startUserpilot } from "@/test/usage-events";

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.runOnlyPendingTimers();
	vi.useRealTimers();
});

test("a burst is sent once it settles, its count summed", () => {
	// Arrange
	const track = startUserpilot();

	// Act
	trackSummed("edit_undone", { via: "undo_shortcut", count: 1 });
	vi.advanceTimersByTime(900);
	trackSummed("edit_undone", { via: "undo_shortcut", count: 2 });
	vi.advanceTimersByTime(900);

	// Assert
	expect(track).not.toHaveBeenCalled();
	vi.advanceTimersByTime(100);
	expect(track.mock.calls).toEqual([
		["edit_undone", { via: "undo_shortcut", count: 3 }],
	]);
});

test("one with other properties sends the burst before it at once", () => {
	// Arrange
	const track = startUserpilot();
	trackCellsEdited("generators", "grid_cell", 1, "components");

	// Act
	trackCellsEdited("generators", "paste", 4, "components");

	// Assert
	expect(track.mock.calls).toEqual([
		[
			"components_edited",
			{
				via: "grid_cell",
				grid: "components",
				component_type: "generators",
				cells: 1,
			},
		],
	]);
	vi.advanceTimersByTime(1000);
	expect(track).toHaveBeenLastCalledWith("components_edited", {
		via: "paste",
		grid: "components",
		component_type: "generators",
		cells: 4,
	});
});

test("a count of none sends nothing", () => {
	// Arrange
	const track = startUserpilot();

	// Act
	trackAdded("generators", "csv_import", 0, "components");
	vi.advanceTimersByTime(1000);

	// Assert
	expect(track).not.toHaveBeenCalled();
});

test("custom constraints are sent as their own events", () => {
	// Arrange
	const track = startUserpilot();

	// Act
	trackAdded("custom_constraints", "duplicate", 1, "components");
	trackCellsEdited("custom_constraints", "fill_down", 2, "components");
	trackRemoved("custom_constraints", 3);
	vi.advanceTimersByTime(1000);

	// Assert
	expect(track.mock.calls).toEqual([
		["custom_constraints_added", { via: "duplicate", count: 1 }],
		["custom_constraints_removed", { count: 3 }],
	]);
});

test("an edit to custom constraints sends nothing", () => {
	// Arrange
	const track = startUserpilot();

	// Act
	trackCellsEdited("custom_constraints", "tick", 2, "components");
	vi.advanceTimersByTime(1000);

	// Assert
	expect(track).not.toHaveBeenCalled();
});
