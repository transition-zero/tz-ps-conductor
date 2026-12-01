import type { I18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import type { SetCellsColumn } from "@/components/set-cells-dialog";
import type { ReferenceNames } from "@/features/component-panel/use-reference-names";
import {
	isTrueFalse,
	parseTyped,
	referenceTargets,
	shownDefault,
} from "@/features/components/utils";

type Kind = Exclude<SetCellsColumn["kind"], "mixed">;

// A column the type description does not describe, such as a name or a statistic,
// takes typed text.
function kindOf(
	field: FieldDescription | undefined,
	tokens: ReadonlyMap<string, string>,
): Kind {
	if (field === undefined) return "text";
	if (isTrueFalse(field)) return "bool";
	if (referenceTargets(field.references, tokens).length > 0) return "choices";
	return field.value_type === "float" || field.value_type === "int"
		? "number"
		: "text";
}

// Two fields share a menu only when they name the same types and both take, or both
// leave out, the framework's standard names.
const targetKey = (
	field: FieldDescription,
	tokens: ReadonlyMap<string, string>,
) =>
	[
		field.references?.also_catalogue === true,
		...referenceTargets(field.references, tokens)
			.map((target) => target.token)
			.sort(),
	].join("\n");

const refusalOf = (field: FieldDescription) => (text: string) => {
	const checked = parseTyped(field, text);
	return "error" in checked ? checked.error : undefined;
};

// Text any selected column refuses, because a write says nothing of a cell it skips
// while it changes another.
const refusalOfAny =
	(fields: readonly FieldDescription[]) => (text: string) => {
		for (const field of fields) {
			const checked = parseTyped(field, text);
			if ("error" in checked) return checked.error;
		}
		return undefined;
	};

// Named as the single-cell editor names it, so both share one message.
const defaultPlaceholder = (i18n: I18n, field: FieldDescription) => {
	const defaultText = shownDefault(i18n, field);
	return defaultText === undefined ? undefined : t`default ${defaultText}`;
};

// A save refuses a required reference that names nothing, and only warns for an
// advisory one, so only a required reference binds the value to the menu.
const isNameRequiredOf = (fields: readonly FieldDescription[]) =>
	fields.some((field) => field.references?.strength === "required");

function choicesColumn(
	label: string,
	placeholder: string | undefined,
	names: ReferenceNames,
	fields: readonly FieldDescription[],
): SetCellsColumn {
	const { kinds, sorted } = names;
	// A read that failed knows only some of the names, so they bind nothing.
	const read = names.names !== undefined;
	return {
		kind: "choices",
		label,
		choices: read || names.failed ? sorted : undefined,
		placeholder: placeholder ?? t`Choose a ${kinds}`,
		isNameRequired: !names.failed && isNameRequiredOf(fields),
	};
}

function oneColumn(
	kind: Kind,
	field: FieldDescription,
	i18n: I18n,
	names: ReferenceNames | undefined,
): SetCellsColumn {
	const label = field.display_name;
	if (kind === "bool")
		return { kind: "bool", label, initial: field.default === true };
	const placeholder = defaultPlaceholder(i18n, field);
	if (kind === "choices" && names !== undefined)
		return choicesColumn(label, placeholder, names, [field]);
	if (kind === "number")
		return { kind: "number", label, placeholder, check: refusalOf(field) };
	return { kind: "text", label, placeholder };
}

function manyColumns(
	kind: Kind,
	fields: readonly FieldDescription[],
	names: ReferenceNames | undefined,
): SetCellsColumn {
	const label = t`Value`;
	if (kind === "bool") return { kind: "bool", label, initial: false };
	// Columns with the same targets share one menu; columns with different targets
	// have none.
	if (kind === "choices")
		return names === undefined
			? { kind: "mixed" }
			: choicesColumn(label, undefined, names, fields);
	if (kind === "number")
		return { kind: "number", label, check: refusalOfAny(fields) };
	return { kind: "text", label };
}

/**
 * The control the selected columns need. One column takes its own type's control, and
 * several columns of one type share it, without the default of any one of them; columns
 * of more than one type take typed text.
 */
export function rangeColumn(
	colIds: readonly string[],
	fields: readonly FieldDescription[],
	tokens: ReadonlyMap<string, string>,
	i18n: I18n,
	names: ReferenceNames | undefined,
): SetCellsColumn {
	const selected = colIds.map((colId) =>
		fields.find((each) => each.name === colId),
	);
	const kinds = new Set(selected.map((field) => kindOf(field, tokens)));
	if (kinds.size !== 1) return { kind: "mixed" };
	const kind: Kind = [...kinds][0] ?? "text";
	// A column the type description does not describe has no field to read.
	const described = selected.filter(
		(field): field is FieldDescription => field !== undefined,
	);
	if (described.length !== selected.length)
		return { kind: "text", label: t`Value` };
	const only = described.length === 1 ? described[0] : undefined;
	return only === undefined
		? manyColumns(kind, described, names)
		: oneColumn(kind, only, i18n, names);
}

/**
 * The field whose names the menu reads, when every selected column names the same
 * component types. None for any other selection, which reads nothing.
 */
export function referencedColumn(
	colIds: readonly string[],
	fields: readonly FieldDescription[],
	tokens: ReadonlyMap<string, string>,
): FieldDescription | undefined {
	const selected = colIds.map((colId) =>
		fields.find((each) => each.name === colId),
	);
	const described = selected.filter(
		(field): field is FieldDescription => field !== undefined,
	);
	if (described.length === 0 || described.length !== selected.length)
		return undefined;
	const keys = new Set(described.map((field) => targetKey(field, tokens)));
	const [key] = [...keys];
	return keys.size === 1 && key !== undefined && key !== ""
		? described[0]
		: undefined;
}
