import type { I18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import type { SetCellsColumn } from "@/components/set-cells-dialog";
import type { ReferenceNames } from "@/features/component-panel/use-reference-names";
import {
	choiceLabel,
	isTrueFalse,
	parseTyped,
	referenceTargets,
	requiredMessage,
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
	if (field.allowed_values != null) return "choices";
	if (referenceTargets(field.references, tokens).length > 0) return "choices";
	return field.value_type === "float" || field.value_type === "int"
		? "number"
		: "text";
}

// Two fields share a menu only when they name the same types and both take, or both
// leave out, the framework's standard names. None for a field that names nothing.
const targetKey = (
	field: FieldDescription,
	tokens: ReadonlyMap<string, string>,
): string | undefined => {
	const targets = referenceTargets(field.references, tokens);
	return targets.length === 0
		? undefined
		: [
				field.references?.also_catalogue === true,
				...targets.map((target) => target.token).sort(),
			].join("\n");
};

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

// A save refuses a required reference that names nothing, and only warns for an
// advisory one, so only a required reference binds the value to the menu. An empty
// value names nothing, so the field's own `required` decides it.
function refusalOfName(
	fields: readonly FieldDescription[],
	known: ReadonlySet<string> | undefined,
): ((text: string) => string | undefined) | undefined {
	const needed = fields.find((field) => field.required === true);
	const binds = fields.some(
		(field) => field.references?.strength === "required",
	);
	if (needed === undefined && !binds) return undefined;
	return (text) => {
		const trimmed = text.trim();
		if (trimmed === "")
			return needed === undefined ? undefined : requiredMessage(needed);
		if (!binds || known === undefined || known.has(trimmed)) return undefined;
		return t`No name matches.`;
	};
}

// The names a required reference binds the value to; Set waits for them.
const isNameRequiredOf = (fields: readonly FieldDescription[]) =>
	fields.some((field) => field.references?.strength === "required");

function choicesColumn(
	label: string | undefined,
	defaultText: string | undefined,
	names: ReferenceNames | undefined,
	fields: readonly FieldDescription[],
): SetCellsColumn {
	// A read that failed knows only some of the names, so they bind nothing.
	const known = names?.failed === true ? undefined : names?.names;
	const check = refusalOfName(fields, known);
	return {
		kind: "choices",
		...(label !== undefined && { label }),
		...(defaultText !== undefined && { defaultText }),
		...(names !== undefined && { kinds: names.kinds }),
		...((known !== undefined || names?.failed === true) && {
			choices: names?.sorted,
		}),
		isNameRequired: names?.failed !== true && isNameRequiredOf(fields),
		...(check !== undefined && { check }),
	};
}

// Columns share a menu of allowed values only when they allow the same values.
const allowedKey = (field: FieldDescription) =>
	field.allowed_values?.map((each) => each.value).join("\n");

function allowedColumn(
	fields: readonly FieldDescription[],
	i18n: I18n,
): SetCellsColumn {
	const allowed = fields[0]?.allowed_values ?? [];
	const values = new Set(allowed.map((each) => each.value));
	const needed = fields.find((field) => field.required === true);
	const only = fields.length === 1 ? fields[0] : undefined;
	const defaultText = only === undefined ? undefined : shownDefault(i18n, only);
	return {
		kind: "choices",
		...(only !== undefined && { label: only.display_name }),
		...(defaultText !== undefined && { defaultText }),
		choices: allowed.map((each) => each.value),
		labels: new Map(allowed.map((each) => [each.value, choiceLabel(each)])),
		check: (text) => {
			const trimmed = text.trim();
			if (trimmed === "")
				return needed === undefined ? undefined : requiredMessage(needed);
			return values.has(trimmed) ? undefined : t`No value matches.`;
		},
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
	const defaultText = shownDefault(i18n, field);
	if (kind === "choices")
		return choicesColumn(label, defaultText, names, [field]);
	if (kind === "number")
		return { kind: "number", label, defaultText, check: refusalOf(field) };
	return { kind: "text", label, defaultText };
}

// Several columns have no one name, so the dialog names the control itself.
function manyColumns(
	kind: Kind,
	fields: readonly FieldDescription[],
	names: ReferenceNames | undefined,
): SetCellsColumn {
	if (kind === "bool") return { kind: "bool", initial: false };
	if (kind === "choices")
		return choicesColumn(undefined, undefined, names, fields);
	if (kind === "number") return { kind: "number", check: refusalOfAny(fields) };
	return { kind: "text" };
}

/**
 * The control the selected columns need. One column takes its own type's control, and
 * several columns of one type share it, without the default of any one of them. None
 * where no one control fits, which stops the range being set at all: columns of more
 * than one type, reference columns that name different types, and columns that allow
 * different values.
 */
export function rangeColumn(
	colIds: readonly string[],
	fields: readonly FieldDescription[],
	tokens: ReadonlyMap<string, string>,
	i18n: I18n,
	names: ReferenceNames | undefined,
): SetCellsColumn | undefined {
	const selected = colIds.map((colId) =>
		fields.find((each) => each.name === colId),
	);
	if (selected.length === 0) return undefined;
	const kinds = new Set(selected.map((field) => kindOf(field, tokens)));
	if (kinds.size !== 1) return undefined;
	const kind: Kind = [...kinds][0] ?? "text";
	// A column the type description does not describe has no field to read.
	const described = selected.filter(
		(field): field is FieldDescription => field !== undefined,
	);
	if (described.length !== selected.length) return { kind: "text" };
	if (kind === "choices" && described.some((field) => field.allowed_values)) {
		const keys = new Set(described.map(allowedKey));
		return keys.size === 1 && !keys.has(undefined)
			? allowedColumn(described, i18n)
			: undefined;
	}
	if (
		kind === "choices" &&
		referencedColumn(colIds, fields, tokens) === undefined
	) {
		return undefined;
	}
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
	return keys.size === 1 && !keys.has(undefined) ? described[0] : undefined;
}
