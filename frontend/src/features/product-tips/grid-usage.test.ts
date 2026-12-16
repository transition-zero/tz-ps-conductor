import { afterEach, expect, test, vi } from "vitest";
import { startUserpilot } from "@/test/usage-events";
import { trackGrid } from "./grid-usage";
import { SETTLE_MS } from "./track-settled";

afterEach(() => {
	vi.useRealTimers();
});

test("each thing done to a grid is sent once it settles, naming the grid", () => {
	// Arrange
	vi.useFakeTimers();
	const track = startUserpilot();
	const usage = trackGrid("table_card");

	// Act
	usage({ event: "sorted", direction: "asc" });
	usage({ event: "sorted", direction: "desc" });
	usage({
		event: "filtered",
		kind: "number",
		filters: 2,
		shown: 7,
		cleared: false,
	});
	usage({ event: "resized" });
	usage({ event: "moved" });
	vi.advanceTimersByTime(SETTLE_MS);

	// Assert
	expect(track.mock.calls).toEqual([
		["grid_sorted", { grid: "table_card", direction: "desc" }],
		[
			"grid_filtered",
			{
				grid: "table_card",
				kind: "number",
				filters: 2,
				rows_shown: 7,
				cleared: "no",
			},
		],
		["column_resized", { grid: "table_card", how: "drag" }],
		["column_moved", { grid: "table_card" }],
	]);
});

test("a filter cleared is sent as cleared", () => {
	// Arrange
	vi.useFakeTimers();
	const track = startUserpilot();

	// Act
	trackGrid("statistics")({
		event: "filtered",
		kind: "search",
		filters: 0,
		shown: 12,
		cleared: true,
	});
	vi.advanceTimersByTime(SETTLE_MS);

	// Assert
	expect(track.mock.calls).toEqual([
		[
			"grid_filtered",
			{
				grid: "statistics",
				kind: "search",
				filters: 0,
				rows_shown: 12,
				cleared: "yes",
			},
		],
	]);
});
