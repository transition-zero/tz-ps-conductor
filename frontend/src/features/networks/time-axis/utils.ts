import { t } from "@lingui/core/macro";
import {
	type AxisSpan,
	defaultSpan,
	everyProblem,
	generateTimesteps,
	labelsProblem,
	lengthProblem,
	limitProblem,
	type StepChoice,
	startProblem,
	stepChoiceOf,
	untilProblem,
} from "@/features/networks/time-axis/timesteps";
import { i18n } from "@/i18n";
import type { CsvTable, LabelsRead } from "@/lib/csv";

export type AxisMode = "none" | "define" | "csv";

export interface TimeAxisValue extends AxisSpan {
	mode: AxisMode;
	preset: StepChoice;
	file: File | undefined;
	table: CsvTable | undefined;
	column: number;
	labels: LabelsRead | undefined;
}

export function defaultTimeAxis(mode: AxisMode = "define"): TimeAxisValue {
	const span = defaultSpan();
	return {
		mode,
		...span,
		preset: stepChoiceOf(span.every, span.unit),
		file: undefined,
		table: undefined,
		column: 0,
		labels: undefined,
	};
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
	if (value.mode === "define") return generateTimesteps(value);
	if (value.mode === "csv" && value.labels && "labels" in value.labels)
		return value.labels.labels;
	return undefined;
}

export function labelsFileProblem(
	value: Pick<TimeAxisValue, "file" | "labels">,
): string | undefined {
	if (value.file === undefined)
		return t(i18n)`Choose a CSV file of timestep labels.`;
	if (value.labels === undefined) return t(i18n)`Reading the file.`;
	return "problem" in value.labels
		? value.labels.problem
		: labelsProblem(value.labels.labels);
}

export function timeAxisProblem(value: TimeAxisValue): string | undefined {
	if (value.mode === "define") return axisProblem(value);
	return value.mode === "csv" ? labelsFileProblem(value) : undefined;
}
