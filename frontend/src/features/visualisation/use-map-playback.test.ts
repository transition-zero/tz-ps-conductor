import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useLinkedMaps } from "@/features/visualisation/use-linked-map";
import {
	stepAt,
	useMapPlayback,
} from "@/features/visualisation/use-map-playback";
import { useTimelineClock } from "@/features/visualisation/use-timeline-clock";
import { act, renderHook } from "@/test/render";

const STARTS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90];

const playback = (
	link: { key: string } | null = null,
	starts: readonly number[] = STARTS,
) =>
	renderHook(() =>
		useMapPlayback({
			steps: starts.length,
			starts,
			window: null,
			frame: null,
			seen: true,
			link,
		}),
	);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	useLinkedMaps.setState({ timelines: {}, frames: {} });
});

afterEach(() => {
	vi.useRealTimers();
});

test("at 2x the timeline moves twice as many steps as at 1x", () => {
	// Arrange
	const { result } = playback();
	act(() => result.current.setSpeed(2));

	// Act
	act(() => result.current.toggle());
	act(() => vi.advanceTimersByTime(1000));

	// Assert
	expect(result.current.step).toBe(8);
});

test("at 0.5x the timeline moves half as many steps and stops at the last", () => {
	// Arrange
	const { result } = playback();
	act(() => result.current.setSpeed(0.5));

	// Act
	act(() => result.current.toggle());
	act(() => vi.advanceTimersByTime(1000));

	// Assert
	expect(result.current.step).toBe(2);
	act(() => vi.advanceTimersByTime(10_000));
	expect(result.current.step).toBe(9);
	expect(result.current.running).toBe(false);
});

test("with linked timelines, the dock's Play moves every map to the step its time falls in", () => {
	// Arrange: one map plays hourly steps of 10 snapshots, the other daily steps of 20
	const key = "gb/zonal";
	useLinkedMaps.getState().setTimeline(key, { linked: true });
	useLinkedMaps.getState().publish("hourly", { plays: true, starts: STARTS });
	useLinkedMaps
		.getState()
		.publish("daily", { plays: true, starts: [0, 20, 40, 60, 80] });
	const hourly = playback({ key });
	const daily = playback({ key }, [0, 20, 40, 60, 80]);
	const dock = renderHook(() => useTimelineClock(key));

	// Act
	act(() => dock.result.current.toggle());
	act(() => vi.advanceTimersByTime(750));

	// Assert
	expect(dock.result.current.step).toBe(3);
	expect(hourly.result.current.step).toBe(3);
	expect(daily.result.current.step).toBe(1);
	expect(daily.result.current.running).toBe(true);
});

test("a linked map leaves the clock to the dock", () => {
	// Arrange
	const key = "gb/zonal";
	useLinkedMaps.getState().setTimeline(key, { linked: true });
	const map = playback({ key });

	// Act
	act(() => map.result.current.toggle());
	act(() => vi.advanceTimersByTime(1000));

	// Assert
	expect(map.result.current.running).toBe(true);
	expect(map.result.current.step).toBe(0);
});

test("a snapshot falls in the last step that starts at or before it", () => {
	expect(stepAt([0, 24, 48], 30)).toBe(1);
	expect(stepAt([0, 24, 48], 48)).toBe(2);
});
