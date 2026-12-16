import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	hasNoValue,
	isSet,
	type OutputValues,
	requiredEmpty,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";

const NO_SERIES: TypeSeries = {};

export const isNumeric = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

/** A row the draft changes has no results of its own. */
export const seriesShownOn = (
	series: TypeSeries,
	field: FieldDescription,
	row: DraftRow,
) => (field.is_output && row.status !== undefined ? NO_SERIES : series);

/**
 * A row the draft adds shows a dash, not the default, in a required field it leaves
 * empty.
 */
export const isMissing = (
	field: FieldDescription,
	row: DraftRow,
	series: TypeSeries,
) =>
	row.status === "created" &&
	requiredEmpty(field, row.body) &&
	stepsOf(series, field.name, row.key) === undefined;

/** What a cell holds: its series, its own value, the field's default, or nothing. */
export type HeldCell =
	| { kind: "series"; steps: number }
	| { kind: "value" | "default"; value: unknown }
	| { kind: "none" };

/** An output reads the solve, and is never its field's default. */
export function heldCell(
	field: FieldDescription,
	row: ComponentBody,
	key: string,
	series: TypeSeries,
): HeldCell {
	const steps = stepsOf(series, field.name, key);
	if (steps !== undefined) return { kind: "series", steps };
	const own = isSet(row, field.name);
	const value = own ? row[field.name] : field.is_output ? null : field.default;
	if (hasNoValue(field, value)) return { kind: "none" };
	return { kind: own ? "value" : "default", value };
}

/** Each row with the solve's values in its body, as its cells show them. */
export const withOutputValues = (
	rows: readonly DraftRow[],
	outputs: OutputValues,
): DraftRow[] =>
	rows.map((row) =>
		outputs[row.key] === undefined
			? row
			: { ...row, body: { ...row.body, ...outputs[row.key] } },
	);
