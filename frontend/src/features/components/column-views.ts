import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { isSet, type TypeSeries } from "@/features/components/utils";

export interface ViewSource {
	// The type's input fields as the grid lists them.
	fields: readonly FieldDescription[];
	rows: readonly ComponentBody[];
	series: TypeSeries;
}

const namesOf = (
	fields: readonly FieldDescription[],
	keep: (field: FieldDescription) => boolean,
) =>
	new Set(
		fields
			.filter((field) => field.required === true || keep(field))
			.map((field) => field.name),
	);

// A view that a type cannot offer answers undefined, and the menu leaves it out.
const VIEWS = {
	essential: ({ fields }: ViewSource) =>
		namesOf(fields, (field) => field.default_rank !== null),
	modified: ({ fields, rows, series }: ViewSource) =>
		namesOf(
			fields,
			(field) =>
				Object.hasOwn(series, field.name) ||
				rows.some((row) => isSet(row, field.name)),
		),
} satisfies Record<
	string,
	(source: ViewSource) => ReadonlySet<string> | undefined
>;

export type ColumnView = keyof typeof VIEWS;

export const COLUMN_VIEWS = Object.keys(VIEWS) as ColumnView[];

/** The columns `view` shows, required fields among them; Name is the grid's own. */
export function viewColumns(
	view: ColumnView,
	source: ViewSource,
): ReadonlySet<string> | undefined {
	return VIEWS[view](source);
}

/**
 * The first of `views` whose columns are those `shown`, compared over the columns the
 * chooser lists; `defaults` when no choice is stored, or as the last match; else
 * "custom".
 */
export function activeView<View extends string>(
	chosen: ReadonlySet<string> | undefined,
	shown: ReadonlySet<string>,
	listed: ReadonlySet<string>,
	views: readonly (readonly [View, ReadonlySet<string>])[],
	defaults: readonly [View, ReadonlySet<string>],
): View | "custom" {
	if (chosen === undefined) return defaults[0];
	const within = (columns: ReadonlySet<string>) =>
		new Set([...columns].filter((name) => listed.has(name)));
	const now = within(shown);
	const found = [...views, defaults].find(([, columns]) => {
		const each = within(columns);
		return each.size === now.size && [...each].every((name) => now.has(name));
	});
	return found?.[0] ?? "custom";
}
