import { plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import {
	readValue,
	type SeriesCsv,
	type SeriesHeaderRead,
	type ValueColumn,
} from "./csv";
import { type FillMethod, type FillRead, fillGaps } from "./fill";
import { type AxisMatch, matchTimesteps } from "./match";

export interface UploadChoices {
	fill: FillMethod;
	constant: string;
	ignoreOffAxis: boolean;
}

export interface TwoColumnPlan {
	columns: 2;
	header: SeriesHeaderRead | undefined;
	match: AxisMatch;
	matched: number;
	/** Axis positions the file gives no value. */
	gaps: number[];
	fill: FillRead;
	ignored: number;
	ready: ExtendedFloat[] | undefined;
}

export type UploadPlan =
	| { columns: 1; column: ValueColumn; ready: ExtendedFloat[] | undefined }
	| TwoColumnPlan
	| { problem: string };

export function planUpload(
	read: SeriesCsv,
	axis: readonly string[],
	{ fill, constant, ignoreOffAxis }: UploadChoices,
): UploadPlan {
	if (read.columns === 1) {
		const { columns: _, ...column } = read;
		return {
			columns: 1,
			column,
			ready: column.values.length === axis.length ? column.values : undefined,
		};
	}
	const match = matchTimesteps(axis, read.pairs);
	if ("problem" in match) {
		return match;
	}
	const gaps = match.values.flatMap((value, index) =>
		value === undefined ? [index] : [],
	);
	const filled = fillGaps(
		match.values,
		axis,
		fill === "constant"
			? { method: fill, value: readValue(constant, read.delimiter) }
			: { method: fill },
	);
	const offAxisAllowed = match.offAxis.length === 0 || ignoreOffAxis;
	return {
		columns: 2,
		header: read.header,
		match,
		matched: read.pairs.length - match.offAxis.length,
		gaps,
		fill: filled,
		ignored: ignoreOffAxis ? match.offAxis.length : 0,
		ready: "values" in filled && offAxisAllowed ? filled.values : undefined,
	};
}

const FILL_WORDS: Record<Exclude<FillMethod, "refuse" | "constant">, string> = {
	forward: "forward fill",
	back: "back fill",
	linear: "linear interpolation",
};

function ignoredWords(count: number): string {
	return `${plural(count, "row")} off the axis ignored`;
}

export function uploadTitle(
	attribute: string,
	component: string,
	plan: UploadPlan | undefined,
): string {
	const title = `Upload ${attribute} for ${component}`;
	return plan !== undefined && "ignored" in plan && plan.ignored > 0
		? `${title} (${ignoredWords(plan.ignored)})`
		: title;
}

export function uploadDescription(
	file: File | undefined,
	plan: UploadPlan | undefined,
	{ fill, constant }: UploadChoices,
): string {
	if (file === undefined) {
		return "";
	}
	const details: string[] = [];
	if (plan !== undefined && "columns" in plan && plan.columns === 2) {
		if ("count" in plan.fill && plan.fill.count > 0 && fill !== "refuse") {
			const method =
				fill === "constant" ? `constant ${constant.trim()}` : FILL_WORDS[fill];
			details.push(`${method}, ${plural(plan.fill.count, "value")} filled`);
		}
		if (plan.ignored > 0) {
			details.push(ignoredWords(plan.ignored));
		}
	}
	return `Uploaded from ${[file.name, ...details].join("; ")}.`;
}
