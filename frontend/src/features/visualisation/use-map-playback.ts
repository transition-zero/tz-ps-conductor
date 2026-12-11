import { useEffect, useState } from "react";
import {
	type SharedTimeline,
	useLinkedMaps,
	useSharedTimeline,
} from "@/features/visualisation/use-linked-map";

// One step at 1x.
export const STEP_MS = 250;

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

/** Whether the page is shown, so a timeline pauses in a tab out of sight. */
export function usePageShown() {
	const [hidden, setHidden] = useState(
		() => typeof document !== "undefined" && document.hidden,
	);
	useEffect(() => {
		const changed = () => setHidden(document.hidden);
		document.addEventListener("visibilitychange", changed);
		return () => document.removeEventListener("visibilitychange", changed);
	}, []);
	return !hidden;
}

/**
 * A map card's timeline over `steps` steps, whose first snapshots are `starts`. A new
 * `window` pauses at once; a new `frame`, the window once its answers show, pauses and
 * goes back to the first step. It advances only while `seen` and the page is visible,
 * `speed` times as fast as at 1x, and pauses at the last step.
 *
 * With `link` and its network's timeline linked, the step, the running and the speed are
 * the shared timeline's, which the dashboard's dock moves on: the map shows the step its
 * snapshot falls in, and its own controls move the shared timeline.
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
	link: { key: string } | null;
}) {
	const [ownStep, setOwnStep] = useState(0);
	const [ownRunning, setOwnRunning] = useState(false);
	const [ownSpeed, setOwnSpeed] = useState(1);
	const shared = useSharedTimeline(link?.key ?? "");
	const setTimeline = useLinkedMaps((state) => state.setTimeline);
	const linked = link !== null && shared.linked;
	const key = link?.key ?? "";
	const share = (change: Partial<SharedTimeline>) => setTimeline(key, change);

	const windowKey = JSON.stringify(window);
	const [askedKey, setAskedKey] = useState(windowKey);
	if (askedKey !== windowKey) {
		setAskedKey(windowKey);
		setOwnRunning(false);
	}
	const frameKey = JSON.stringify(frame);
	const [stepKey, setStepKey] = useState(frameKey);
	if (stepKey !== frameKey) {
		setStepKey(frameKey);
		setOwnStep(0);
		setOwnRunning(false);
	}

	const last = Math.max(0, steps - 1);
	const step = linked
		? shared.snapshot === null
			? 0
			: stepAt(starts, shared.snapshot)
		: ownStep;
	const shown = Math.min(step, last);
	const running = linked ? shared.running : ownRunning;
	const speed = linked ? shared.speed : ownSpeed;

	const pageShown = usePageShown();
	const advancing = running && seen && pageShown && steps > 1;
	const ticking = advancing && !linked;
	useEffect(() => {
		if (!ticking) return;
		const timer = setInterval(() => {
			setOwnStep((held) => {
				const next = Math.min(last, held + 1);
				if (next === last) setOwnRunning(false);
				return next;
			});
		}, STEP_MS / speed);
		return () => clearInterval(timer);
	}, [ticking, speed, last]);

	return {
		step: shown,
		running,
		advancing,
		speed,
		linked,
		toggle: () => {
			// Played again from the last step, it starts over.
			const from = !running && shown >= last ? 0 : shown;
			if (linked) share({ running: !running, snapshot: starts[from] ?? null });
			else {
				setOwnStep(from);
				setOwnRunning(!running);
			}
		},
		goTo: (next: number) => {
			const to = Math.max(0, Math.min(last, next));
			if (linked) share({ running: false, snapshot: starts[to] ?? null });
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
