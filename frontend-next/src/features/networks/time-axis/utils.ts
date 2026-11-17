import {
	type AxisSpan,
	defaultSpan,
	everyProblem,
	generateTimesteps,
	lengthProblem,
	limitProblem,
	type StepChoice,
	startProblem,
	stepChoiceOf,
	untilProblem,
} from "@/features/networks/time-axis/timesteps";

export type AxisMode = "none" | "define";

export interface TimeAxisValue extends AxisSpan {
	mode: AxisMode;
	preset: StepChoice;
}

export function defaultTimeAxis(mode: AxisMode = "none"): TimeAxisValue {
	const span = defaultSpan();
	return { mode, ...span, preset: stepChoiceOf(span.every, span.unit) };
}

export function axisProblem(span: AxisSpan): string | undefined {
	return (
		startProblem(span) ??
		lengthProblem(span) ??
		untilProblem(span) ??
		everyProblem(span.every, span.unit) ??
		limitProblem(span)
	);
}

/** The labels to send as `timesteps`, or undefined for no time axis. */
export function timeAxisTimesteps(value: TimeAxisValue): string[] | undefined {
	return value.mode === "define" ? generateTimesteps(value) : undefined;
}

export function timeAxisProblem(value: TimeAxisValue): string | undefined {
	return value.mode === "define" ? axisProblem(value) : undefined;
}
