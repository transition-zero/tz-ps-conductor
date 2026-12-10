import { useEffect, useState } from "react";
import {
	type SharedTimeline,
	useLinkedMaps,
	useSharedTimeline,
} from "@/features/visualisation/use-linked-map";

// One step at 1x.
const STEP_MS = 250;

export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

/** The step a snapshot falls in: the last whose first snapshot is at or before it. */
export function stepAt(starts: readonly number[], snapshot: number): number {
	let found = 0;
	for (let at = 0; at < starts.length; at += 1) {
		if ((starts[at] ?? 0) > snapshot) break;
		found = at;
	}
	return found;
}

/**
 * A map card's timeline over `steps` steps, whose first snapshots are `starts`. A new
 * `window` pauses at once; a new `frame`, the window once its answers show, pauses and
 * goes back to the first step. It advances only while `seen` and the page is visible,
 * `speed` times as fast as at 1x, and pauses at the last step.
 *
 * With `link` and its network's timeline linked, the step, the running and the speed are
 * the shared timeline's: the map last played or moved leads it, and the rest show the
 * step its snapshot falls in.
 */
export function useMapPlayback({
	steps,
	starts,
	window,
	frame,
	seen,
	link,
}: {
	steps: number;
	starts: readonly number[];
	window: unknown;
	frame: unknown;
	seen: boolean;
	link: { key: string; id: string } | null;
}) {
	const [ownStep, setOwnStep] = useState(0);
	const [ownRunning, setOwnRunning] = useState(false);
	const [ownSpeed, setOwnSpeed] = useState(1);
	const shared = useSharedTimeline(link?.key ?? "");
	const setTimeline = useLinkedMaps((state) => state.setTimeline);
	const linked = link !== null && shared.linked;
	const key = link?.key ?? "";
	const id = link?.id ?? "";
	const share = (change: Partial<SharedTimeline>) => setTimeline(key, change);

	// How often the window or the frame has changed, which a shared timeline's leader
	// answers by pausing it.
	const [moves, setMoves] = useState(0);
	const windowKey = JSON.stringify(window);
	const [askedKey, setAskedKey] = useState(windowKey);
	if (askedKey !== windowKey) {
		setAskedKey(windowKey);
		setOwnRunning(false);
		setMoves((held) => held + 1);
	}
	const frameKey = JSON.stringify(frame);
	const [stepKey, setStepKey] = useState(frameKey);
	if (stepKey !== frameKey) {
		setStepKey(frameKey);
		setOwnStep(0);
		setOwnRunning(false);
		setMoves((held) => held + 1);
	}
	const leading = linked && shared.leader === id;
	useEffect(() => {
		if (moves === 0) return;
		const held = useLinkedMaps.getState().timelines[key];
		if (held?.linked && held.leader === id && held.running)
			setTimeline(key, { running: false });
	}, [moves, key, id, setTimeline]);
	// A leader that goes leaves the timeline paused, as no one moves it on.
	useEffect(
		() => () => {
			const held = useLinkedMaps.getState().timelines[key];
			if (held?.leader === id)
				setTimeline(key, { running: false, leader: null });
		},
		[key, id, setTimeline],
	);

	const last = Math.max(0, steps - 1);
	const step = linked
		? shared.snapshot === null
			? 0
			: stepAt(starts, shared.snapshot)
		: ownStep;
	const shown = Math.min(step, last);
	const running = linked ? shared.running : ownRunning;
	const speed = linked ? shared.speed : ownSpeed;

	const [hidden, setHidden] = useState(
		() => typeof document !== "undefined" && document.hidden,
	);
	useEffect(() => {
		const changed = () => setHidden(document.hidden);
		document.addEventListener("visibilitychange", changed);
		return () => document.removeEventListener("visibilitychange", changed);
	}, []);
	const advancing = running && seen && !hidden && steps > 1;
	const ticking = advancing && (!linked || leading);
	useEffect(() => {
		if (!ticking) return;
		const timer = setInterval(() => {
			if (linked) {
				const held = useLinkedMaps.getState().timelines[key];
				const at = held?.snapshot == null ? 0 : stepAt(starts, held.snapshot);
				const next = Math.min(last, at + 1);
				setTimeline(key, {
					snapshot: starts[next] ?? null,
					...(next === last && { running: false }),
				});
				return;
			}
			setOwnStep((held) => {
				const next = Math.min(last, held + 1);
				if (next === last) setOwnRunning(false);
				return next;
			});
		}, STEP_MS / speed);
		return () => clearInterval(timer);
	}, [ticking, speed, linked, key, starts, last, setTimeline]);

	return {
		step: shown,
		running,
		advancing,
		speed,
		toggle: () => {
			// Played again from the last step, it starts over.
			const from = !running && shown >= last ? 0 : shown;
			if (linked)
				share({
					leader: id,
					running: !running,
					snapshot: starts[from] ?? null,
				});
			else {
				setOwnStep(from);
				setOwnRunning(!running);
			}
		},
		goTo: (next: number) => {
			const to = Math.max(0, Math.min(last, next));
			if (linked)
				share({ leader: id, running: false, snapshot: starts[to] ?? null });
			else {
				setOwnRunning(false);
				setOwnStep(to);
			}
		},
		setSpeed: (next: number) => {
			if (linked) share({ speed: next });
			else setOwnSpeed(next);
		},
	};
}
