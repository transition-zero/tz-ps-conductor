import type { I18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import type { SetCellsColumn } from "@/components/set-cells-dialog";
import type { ReferenceChoices } from "@/features/components/use-reference-choices";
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

const refusalOf = (field: FieldDescription) => (text: string) => {
	const checked = parseTyped(field, text);
	return "error" in checked ? checked.error : undefined;
};

// Named as the single-cell editor names it, so both share one message.
const defaultPlaceholder = (i18n: I18n, field: FieldDescription) => {
	const defaultText = shownDefault(i18n, field);
	return defaultText === undefined ? undefined : t`default ${defaultText}`;
};

function oneColumn(
	kind: Kind,
	field: FieldDescription | undefined,
	i18n: I18n,
	references: ReferenceChoices | undefined,
): SetCellsColumn {
	const label = field?.display_name ?? t`Value`;
	if (field === undefined) return { kind: "text", label };
	if (kind === "bool") return { kind: "bool", label };
	const placeholder = defaultPlaceholder(i18n, field);
	if (kind === "choices" && references !== undefined) {
		const { choices, kinds } = references;
		return {
			kind: "choices",
			label,
			choices,
			placeholder: placeholder ?? t`Choose a ${kinds}`,
		};
	}
	if (kind === "number")
		return { kind: "number", label, placeholder, check: refusalOf(field) };
	return { kind: "text", label, placeholder };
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
	references: ReferenceChoices | undefined,
): SetCellsColumn {
	const named = colIds.map((colId) =>
		fields.find((each) => each.name === colId),
	);
	const kinds = new Set(named.map((field) => kindOf(field, tokens)));
	if (kinds.size !== 1) return { kind: "mixed" };
	const kind: Kind = [...kinds][0] ?? "text";
	if (colIds.length === 1) return oneColumn(kind, named[0], i18n, references);
	// A menu of one column's names does not fit another's cells.
	if (kind === "choices") return { kind: "mixed" };
	const label = t`Value`;
	if (kind === "bool") return { kind: "bool", label };
	if (kind === "number") return { kind: "number", label };
	return { kind: "text", label };
}

/** The column a reference menu would read its names from, if the range holds one. */
export function referencedColumn(
	colIds: readonly string[],
	fields: readonly FieldDescription[],
	tokens: ReadonlyMap<string, string>,
): FieldDescription | undefined {
	if (colIds.length !== 1) return undefined;
	const field = fields.find((each) => each.name === colIds[0]);
	return field !== undefined && kindOf(field, tokens) === "choices"
		? field
		: undefined;
}
