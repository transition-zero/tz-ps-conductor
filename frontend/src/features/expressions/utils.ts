import {
	underlined,
	utf16Range,
} from "@tz-ps-conductor/sdk/expressions/position";
import type { AttributeWords } from "@tz-ps-conductor/sdk/expressions/reference";
import type {
	ComponentBody,
	ConstraintCheckProblem,
	FieldDescription,
	FrameworkMeasures,
	MeasureDescription,
} from "@tz-ps-conductor/sdk/generated/model";

/** The field a filter key reads: a type with no `bus` is filtered by its `bus0`, as the API reads the key. */
export function fieldOfFilterKey(
	fields: readonly FieldDescription[],
	key: string,
): FieldDescription | undefined {
	const named = fields.find(({ name }) => name === key);
	return (
		named ??
		(key === "bus" ? fields.find(({ name }) => name === "bus0") : undefined)
	);
}

/** The one component type a field references, which a step through it reaches, as the server's check reads it. */
export function targetOf(
	field: FieldDescription | undefined,
): string | undefined {
	const references = field?.references;
	if (
		references == null ||
		references.kind !== "component" ||
		references.type_from_field !== null ||
		references.component_types.length !== 1
	) {
		return undefined;
	}
	return references.component_types[0];
}

export const isNumeric = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

/** The published measures, then the built-ins; none while they are unread. */
export const measuresOf = (
	published: FrameworkMeasures | undefined,
): MeasureDescription[] =>
	published === undefined
		? []
		: [...published.measures, ...published.built_ins];

/** The values `key` holds across `rows`, once each, sorted; `bus` falls back to `bus0` as the API reads it. */
export function heldValues(
	rows: readonly ComponentBody[],
	key: string,
): string[] {
	const held = rows.flatMap((row) => {
		const value =
			key === "name"
				? row.name
				: key === "bus"
					? (row.bus ?? row.bus0)
					: row[key];
		return typeof value === "string" && value !== "" ? [value] : [];
	});
	return [...new Set(held)].sort((a, b) => a.localeCompare(b));
}

export function wordsOf(
	field: FieldDescription | undefined,
): AttributeWords | undefined {
	if (field === undefined) {
		return undefined;
	}
	return {
		label: field.display_name,
		unit: field.unit,
		kind: field.kind,
		overTime: field.series_support !== "none",
		references: targetOf(field),
		pairedInput: field.paired_input ?? undefined,
	};
}

/** The span a problem names, in UTF-16 units; none for a problem that names no place. */
export function spanOf(
	text: string,
	{ position, end }: Pick<ConstraintCheckProblem, "position" | "end">,
) {
	if (position === null) return undefined;
	return end === null
		? underlined(text, position)
		: utf16Range(text, position, end);
}

// How long the text holds still before the server is asked to check it.
export const CHECK_PAUSE_MS = 350;
