import {
	type ComponentBody,
	type FieldDescription,
	ParameterGroup,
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
	unitCommitment: ({ fields }: ViewSource) =>
		fields.some((field) => field.group === ParameterGroup.unit_commitment)
			? namesOf(
					fields,
					(field) =>
						field.default_rank !== null ||
						field.group === ParameterGroup.unit_commitment,
				)
			: undefined,
	modified: ({ fields, rows, series }: ViewSource) =>
		namesOf(
			fields,
			(field) =>
				// A removed series can leave its attribute behind, holding none.
				Object.keys(series[field.name] ?? {}).length > 0 ||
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
 * Each of `views`, then `defaults`, whose input columns are those `shown`; outputs and
 * statistics never count. With no choice stored, `defaults` comes first, and a column
 * revealed beside the defaults matches nothing.
 */
export function matchingViews<View extends string>(
	chosen: ReadonlySet<string> | undefined,
	shown: ReadonlySet<string>,
	inputs: ReadonlySet<string>,
	views: readonly (readonly [View, ReadonlySet<string>])[],
	defaults: readonly [View, ReadonlySet<string>],
): View[] {
	const within = (columns: ReadonlySet<string>) =>
		new Set([...columns].filter((name) => inputs.has(name)));
	const now = within(shown);
	const matches = ([, columns]: readonly [View, ReadonlySet<string>]) => {
		const each = within(columns);
		return each.size === now.size && [...each].every((name) => now.has(name));
	};
	const found = views.filter(matches).map(([view]) => view);
	if (!matches(defaults)) return chosen === undefined ? [] : found;
	return chosen === undefined
		? [defaults[0], ...found]
		: [...found, defaults[0]];
}
