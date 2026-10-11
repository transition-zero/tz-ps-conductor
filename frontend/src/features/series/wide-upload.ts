import { plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import { readValue, type SeriesHeaderRead, type WideCsv } from "./csv";
import { fillGaps } from "./fill";
import { type AxisMatch, matchTimesteps } from "./match";
import { sameValues } from "./series-save";
import { ignoredWords, type UploadChoices, uploadedFrom } from "./upload-plan";

export type WideColumnState =
	| "changed"
	| "new"
	| "unchanged"
	| "empty"
	| "refused";

export interface WideColumnPlan {
	component: string;
	header: SeriesHeaderRead;
	matched: number;
	gaps: number;
	filled: number;
	state: WideColumnState;
	problem: string | undefined;
}

export interface WidePlan {
	match: AxisMatch<null>;
	matched: number;
	columns: WideColumnPlan[];
	ignored: number;
	/** component -> values for each column that changes what is held; undefined until the file can be saved. */
	patch: Record<string, ExtendedFloat[]> | undefined;
}

export type WidePlanRead = WidePlan | { problem: string };

export interface WideTarget {
	network: string;
	noun: { one: string; many: string };
	components: readonly string[];
	// Only the components holding a series.
	held: Readonly<Record<string, readonly ExtendedFloat[]>>;
}

function listed(names: readonly string[]): string {
	return names.length === 1
		? (names[0] ?? "")
		: `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// The timestep column is matched once; every component column reads its values
// through the same file rows.
export function planWideUpload(
	read: WideCsv,
	axis: readonly string[],
	{ network, noun, components, held }: WideTarget,
	{ fill, constant, ignoreOffAxis }: UploadChoices,
): WidePlanRead {
	const known = new Set(components);
	const unknown = read.columns
		.map(({ header }) => header.name)
		.filter((name) => !known.has(name));
	if (unknown.length > 0) {
		return {
			problem: `${listed(unknown)} ${unknown.length === 1 ? `is not a ${noun.one}` : `are not ${noun.many}`} of ${network}. Each column after the timestep names one.`,
		};
	}
	const match = matchTimesteps(
		axis,
		read.timesteps.map((timestep) => ({ ...timestep, value: null })),
	);
	if ("problem" in match) {
		return match;
	}
	const method =
		fill === "constant"
			? { method: fill, value: readValue(constant, read.delimiter) }
			: { method: fill };
	const patch: Record<string, ExtendedFloat[]> = {};
	const columns = read.columns.map(({ header, values: byRow }) => {
		const component = header.name;
		const values = match.rows.map((row) =>
			row === undefined ? undefined : byRow.get(row),
		);
		const gaps = values.filter((value) => value === undefined).length;
		const column = {
			component,
			header,
			matched: values.length - gaps,
			gaps,
			filled: 0,
			problem: undefined,
		};
		if (gaps === values.length) {
			return { ...column, gaps: 0, state: "empty" as const };
		}
		const filled = fillGaps(values, axis, method);
		if ("problem" in filled) {
			return {
				...column,
				state: "refused" as const,
				problem: `${component}: ${filled.problem}`,
			};
		}
		const before = held[component];
		if (before !== undefined && sameValues(before, filled.values)) {
			return { ...column, state: "unchanged" as const };
		}
		patch[component] = filled.values;
		return {
			...column,
			filled: filled.count,
			state: before === undefined ? ("new" as const) : ("changed" as const),
		};
	});
	const ready =
		(match.offAxis.length === 0 || ignoreOffAxis) &&
		columns.every(({ state }) => state !== "refused");
	return {
		match,
		matched: read.timesteps.length - match.offAxis.length,
		columns,
		ignored: ignoreOffAxis ? match.offAxis.length : 0,
		patch: ready ? patch : undefined,
	};
}

export function wideUploadText(
	attribute: string,
	noun: { one: string; many: string },
	file: File | undefined,
	plan: WidePlanRead | undefined,
	choices: UploadChoices,
): { title: string; description: string } {
	const written =
		plan === undefined || "problem" in plan
			? []
			: plan.columns.filter(
					({ state }) => state === "changed" || state === "new",
				);
	const ignored = plan === undefined || "problem" in plan ? 0 : plan.ignored;
	const title = `Upload ${attribute} for ${written.length === 0 ? `every ${noun.one}` : plural(written.length, noun.one, noun.many)}`;
	return {
		title: ignored > 0 ? `${title} (${ignoredWords(ignored)})` : title,
		description: uploadedFrom(
			file,
			choices,
			written.reduce((count, { filled }) => count + filled, 0),
			ignored,
		),
	};
}
