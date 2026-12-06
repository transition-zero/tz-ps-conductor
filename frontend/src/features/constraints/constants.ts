import { t } from "@lingui/core/macro";
import type {
	ComponentTypeDescription,
	FieldDescription,
	TypeGlyph,
} from "@tz-ps-conductor/sdk/generated/model";
import type { Figures } from "@/features/constraints/constraint-results";

// The Components tab's url token for a network's custom constraints, which are not a
// component type and are listed beside them.
export const CUSTOM_CONSTRAINTS = "custom_constraints";

// The framework's own constraint components' url token, whose results the network's
// results read holds beside the custom constraints'.
export const GLOBAL_CONSTRAINTS = "global_constraints";

const EXPRESSION_FIELDS: Readonly<Record<string, readonly string[]>> = {
	[CUSTOM_CONSTRAINTS]: ["expression"],
};

export const RESULT_FIGURES: readonly (keyof Figures)[] = [
	"value",
	"slack",
	"dual",
	"binding",
];

export const resultFigureHints = (): Record<keyof Figures, string> => ({
	value: t`Value`,
	slack: t`Slack`,
	dual: t`Dual`,
	binding: t`Binding`,
});

/** Whether a type's field holds an expression, which the SDK's `ValueType` cannot say. */
export const isExpressionField = (type: string, field: string) =>
	EXPRESSION_FIELDS[type]?.includes(field) ?? false;

const MULTILINE_FIELDS: Readonly<Record<string, readonly string[]>> = {
	[CUSTOM_CONSTRAINTS]: ["description"],
};

/** A field whose line breaks a one-line input would drop. */
export const isMultilineField = (type: string, field: string) =>
	MULTILINE_FIELDS[type]?.includes(field) ?? false;

/**
 * Whether `value` is an expression over several lines, which the grid's one-line editor
 * would rewrite, so only the form edits it.
 */
export const spansLines = (type: string, field: string, value: unknown) =>
	isExpressionField(type, field) &&
	typeof value === "string" &&
	/[\n\r]/.test(value);

/**
 * Whether the grid's one-line cell editor would drop `value`'s line breaks, because the
 * field is an expression or a multi-line field. A range write keeps them, so it asks
 * `spansLines` instead.
 */
export const breaksInCell = (type: string, field: string, value: unknown) =>
	(isExpressionField(type, field) || isMultilineField(type, field)) &&
	typeof value === "string" &&
	/[\n\r]/.test(value);

const text = (
	name: string,
	display_name: string,
	rank: number,
	required: boolean,
): FieldDescription => ({
	name,
	display_name,
	value_type: "string",
	unit: null,
	default: null,
	required,
	series_support: "none",
	is_output: false,
	kind: "input",
	curve: null,
	references: null,
	default_rank: rank,
	group: "constraint",
	paired_input: null,
});

/**
 * Custom constraints as a type the components page can show: the server describes no
 * such type, and answers 404 for its token. It declares no output fields.
 */
export const customConstraintsType = (): ComponentTypeDescription => ({
	component_type: "",
	url_token: CUSTOM_CONSTRAINTS,
	display: {
		// The frontend's own glyph, which `ComponentGlyph` draws; the SDK lists only the
		// server's.
		glyph: "custom_constraint" as TypeGlyph,
		rank: 0,
		visibility: "always",
		section: { slug: "network", rank: 0 },
		parent: null,
	},
	fields: [
		text("expression", t`Expression`, 1, true),
		text("description", t`Description`, 2, false),
	],
	port_families: [],
	referenced_by: [],
});
