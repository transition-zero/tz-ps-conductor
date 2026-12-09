import { useEffect, useState } from "react";

const STEP_MS = 250;

/**
 * A map card's timeline over `steps` steps. A new `window` pauses at once; a new `frame`,
 * the window once its answers show, pauses and goes back to the first step. It advances
 * only while `seen` and the page is visible, and pauses at the last step.
 */
export function useMapPlayback({
	steps,
	window,
	frame,
	seen,
}: {
	steps: number;
	window: unknown;
	frame: unknown;
	seen: boolean;
}) {
	const [step, setStep] = useState(0);
	const [running, setRunning] = useState(false);
	const windowKey = JSON.stringify(window);
	const [askedKey, setAskedKey] = useState(windowKey);
	if (askedKey !== windowKey) {
		setAskedKey(windowKey);
		setRunning(false);
	}
	const frameKey = JSON.stringify(frame);
	const [stepKey, setStepKey] = useState(frameKey);
	if (stepKey !== frameKey) {
		setStepKey(frameKey);
		setStep(0);
		setRunning(false);
	}
	const shown = Math.min(step, Math.max(0, steps - 1));
	const [hidden, setHidden] = useState(
		() => typeof document !== "undefined" && document.hidden,
	);
	useEffect(() => {
		const changed = () => setHidden(document.hidden);
		document.addEventListener("visibilitychange", changed);
		return () => document.removeEventListener("visibilitychange", changed);
	}, []);
	const advancing = running && seen && !hidden && steps > 1;
	useEffect(() => {
		if (!advancing) return;
		const timer = setInterval(
			() =>
				setStep((held) => {
					const next = Math.min(held + 1, steps - 1);
					if (next === steps - 1) setRunning(false);
					return next;
				}),
			STEP_MS,
		);
		return () => clearInterval(timer);
	}, [advancing, steps]);
	return {
		step: shown,
		running,
		advancing,
		toggle: () => {
			if (!running && shown >= steps - 1) setStep(0);
			setRunning(!running);
		},
		goTo: (next: number) => {
			setRunning(false);
			setStep(Math.max(0, Math.min(steps - 1, next)));
		},
	};
}
