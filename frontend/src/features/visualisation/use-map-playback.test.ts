import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useLinkedMaps } from "@/features/visualisation/use-linked-map";
import {
	stepAt,
	useMapPlayback,
} from "@/features/visualisation/use-map-playback";
import { act, renderHook } from "@/test/render";

const STARTS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90];

const playback = (
	link: { key: string; id: string } | null = null,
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
	useLinkedMaps.setState({ timelines: {} });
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

test("with linked timelines, Play on one map moves another to the step its time falls in", () => {
	// Arrange: the other map plays daily steps of 20 snapshots
	const key = "gb/zonal";
	useLinkedMaps.getState().setTimeline(key, { linked: true });
	const leader = playback({ key, id: "hourly" });
	const follower = playback({ key, id: "daily" }, [0, 20, 40, 60, 80]);

	// Act
	act(() => leader.result.current.toggle());
	act(() => vi.advanceTimersByTime(750));

	// Assert
	expect(leader.result.current.step).toBe(3);
	expect(follower.result.current.step).toBe(1);
	expect(follower.result.current.running).toBe(true);
});

test("a snapshot falls in the last step that starts at or before it", () => {
	expect(stepAt([0, 24, 48], 30)).toBe(1);
	expect(stepAt([0, 24, 48], 48)).toBe(2);
});
