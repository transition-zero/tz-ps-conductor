import { useEffect, useMemo } from "react";
import {
	useLinkedMaps,
	useSharedTimeline,
} from "@/features/visualisation/use-linked-map";
import {
	STEP_MS,
	stepAt,
	usePageShown,
} from "@/features/visualisation/use-map-playback";

/**
 * The dock's clock over a network's shared timeline. It steps through the first snapshot
 * of every step any playing map shows, so the finest map moves at each step and a coarser
 * one when its own step changes, and pauses at the last.
 */
export function useTimelineClock(key: string) {
	const shared = useSharedTimeline(key);
	const setTimeline = useLinkedMaps((state) => state.setTimeline);
	const frames = useLinkedMaps((state) => state.frames);
	const startsKey = JSON.stringify(
		[
			...new Set(
				Object.values(frames).flatMap((frame) =>
					frame.plays ? frame.starts : [],
				),
			),
		].sort((a, b) => a - b),
	);
	const starts = useMemo(() => JSON.parse(startsKey) as number[], [startsKey]);
	const last = Math.max(0, starts.length - 1);
	const step =
		shared.snapshot === null
			? 0
			: Math.min(last, stepAt(starts, shared.snapshot));
	const pageShown = usePageShown();
	const ticking = shared.running && pageShown && starts.length > 1;
	useEffect(() => {
		if (!ticking) return;
		const timer = setInterval(() => {
			const held = useLinkedMaps.getState().timelines[key];
			const at = held?.snapshot == null ? 0 : stepAt(starts, held.snapshot);
			const next = Math.min(last, at + 1);
			setTimeline(key, {
				snapshot: starts[next] ?? null,
				...(next === last && { running: false }),
			});
		}, STEP_MS / shared.speed);
		return () => clearInterval(timer);
	}, [ticking, shared.speed, key, starts, last, setTimeline]);

	return {
		starts,
		step,
		running: shared.running,
		speed: shared.speed,
		toggle: () => {
			const from = !shared.running && step >= last ? 0 : step;
			setTimeline(key, {
				running: !shared.running,
				snapshot: starts[from] ?? null,
			});
		},
		goTo: (next: number) =>
			setTimeline(key, {
				running: false,
				snapshot: starts[Math.max(0, Math.min(last, next))] ?? null,
			}),
		setSpeed: (speed: number) => setTimeline(key, { speed }),
	};
}
