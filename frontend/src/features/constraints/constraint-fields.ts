import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type {
	ComponentTypeDescription,
	FieldDescription,
	TypeGlyph,
} from "@tz-ps-conductor/sdk/generated/model";
import type { FilterColumn } from "@/features/components/column-filters";
import {
	CUSTOM_CONSTRAINTS,
	EXPRESSION_FIELDS,
	MULTILINE_FIELDS,
} from "@/features/constraints/constants";
import type { Figures } from "@/features/constraints/constraint-results";
import type { DraftRow } from "@/features/drafts/draft";

export const resultFigureHints = (): Record<keyof Figures, string> => ({
	value: t`Value`,
	slack: t`Slack`,
	dual: t`Dual`,
	binding: t`Binding`,
});

/** The number filter over a results column; "cells" is neither a number nor Empty. */
export const figureFilter = (
	label: string,
	figureOf: (row: DraftRow) => number | boolean | "cells" | null,
	unread: boolean,
): FilterColumn => ({
	label,
	unread,
	numbers: { unit: null, kinds: false },
	cell: (row) => {
		const figure = figureOf(row);
		if (figure === null) return { kind: "empty" };
		return {
			kind: "set",
			...(typeof figure === "number" && { number: figure }),
		};
	},
	valueLabel: (value) => value,
});

/** The checklist over `binding`: whether a row binds, or how many of its cells do. */
export const bindingFilter = (
	bindingOf: (
		row: DraftRow,
	) => boolean | readonly [binds: number, of: number] | null,
	unread: boolean,
): FilterColumn => ({
	label: "binding",
	unread,
	cell: (row) => {
		const binding = bindingOf(row);
		return binding === null
			? { kind: "empty" }
			: {
					kind: "value",
					value:
						typeof binding === "boolean" ? String(binding) : binding.join("/"),
				};
	},
	valueLabel: (value) => {
		if (value === "true") return t`Yes`;
		if (value === "false") return t`No`;
		const [binds, of] = value
			.split("/")
			.map((each) => i18n.number(Number(each)));
		return binds === undefined || of === undefined
			? value
			: t`${binds} of ${of}`;
	},
});

/** Whether a type's field holds an expression, which the SDK's `ValueType` cannot say. */
export const isExpressionField = (type: string, field: string) =>
	EXPRESSION_FIELDS[type]?.includes(field) ?? false;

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

/** `breaksInCell` for clipboard text, whose trailing break a copied cell carries. */
export const breaksInPaste = (type: string, field: string, text: string) =>
	breaksInCell(type, field, text.replace(/[\r\n]+$/, ""));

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
	allowed_values: null,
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
