import { afterEach, expect, test, vi } from "vitest";
import { startUserpilot } from "@/test/usage-events";
import { SETTLE_MS, trackSettled } from "./track-settled";

afterEach(() => {
	vi.useRealTimers();
});

test("a run of one event is sent once it pauses, with the last properties", () => {
	// Arrange
	vi.useFakeTimers();
	const track = startUserpilot();

	// Act
	trackSettled("card_resized", { kind: "chart", via: "taller" });
	vi.advanceTimersByTime(SETTLE_MS - 1);
	trackSettled("card_resized", { kind: "chart", via: "shorter" });
	vi.advanceTimersByTime(SETTLE_MS - 1);

	// Assert
	expect(track).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(track.mock.calls).toEqual([
		["card_resized", { kind: "chart", via: "shorter" }],
	]);
});

test("events of different names wait apart", () => {
	// Arrange
	vi.useFakeTimers();
	const track = startUserpilot();

	// Act
	trackSettled("card_resized", { kind: "table", via: "taller" });
	trackSettled("card_edited", { kind: "table", what: "columns" });
	vi.advanceTimersByTime(SETTLE_MS);

	// Assert
	expect(track.mock.calls).toEqual([
		["card_resized", { kind: "table", via: "taller" }],
		["card_edited", { kind: "table", what: "columns" }],
	]);
});
