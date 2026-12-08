import {
	type ComponentBody,
	type ComponentTypeDescription,
	type ComponentTypeSummary,
	type FieldDescription,
	ParameterGroup,
	TypeSection,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	familyMember,
	isSet,
	isStatisticName,
	type TypeSeries,
} from "@/features/components/utils";

export interface ViewSource {
	// The type's input fields as the grid lists them.
	fields: readonly FieldDescription[];
	rows: readonly ComponentBody[];
	series: TypeSeries;
	// The output columns the grid lists once the version has a solve.
	outputs: readonly FieldDescription[];
	identity: ReadonlySet<string>;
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

/**
 * The required fields of `fields`, and each that names a component of a type in the
 * `nodes` section, such as a Bus or a Node: what Results keeps beside its own columns.
 * Until the types are read, every field that names a component.
 */
export function identityColumns(
	fields: readonly FieldDescription[],
	types: readonly ComponentTypeSummary[] | undefined,
): ReadonlySet<string> {
	const places =
		types &&
		new Set(
			types.flatMap((each) =>
				each.display.section.slug === TypeSection.nodes
					? [each.component_type]
					: [],
			),
		);
	return namesOf(fields, ({ references }) =>
		(references?.component_types ?? []).some(
			(type) => places === undefined || places.has(type),
		),
	);
}

const beside = (
	{ identity }: ViewSource,
	columns: readonly FieldDescription[],
) => new Set([...identity, ...columns.map((field) => field.name)]);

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
	results: (source: ViewSource) =>
		source.outputs.length === 0 ? undefined : beside(source, source.outputs),
} satisfies Record<
	string,
	(source: ViewSource) => ReadonlySet<string> | undefined
>;

export type ColumnView = keyof typeof VIEWS;

const SAVED = "saved:";

export type SavedViewId = `${typeof SAVED}${string}`;

export const savedViewId = (name: string): SavedViewId => `${SAVED}${name}`;

export const isSaved = (view: string): view is SavedViewId =>
	view.startsWith(SAVED);

export const savedName = (view: SavedViewId) => view.slice(SAVED.length);

export const COLUMN_VIEWS = Object.keys(VIEWS) as ColumnView[];

/** The columns `view` shows, required fields among them; Name is the grid's own. */
export function viewColumns(
	view: ColumnView,
	source: ViewSource,
): ReadonlySet<string> | undefined {
	return VIEWS[view](source);
}

/**
 * Each of `views`, then `defaults`, whose columns among those the grid `lists` are those
 * `shown`. With no choice stored, `defaults` comes first, and a column revealed beside
 * the defaults matches nothing.
 */
export function matchingViews<View extends string>(
	chosen: ReadonlySet<string> | undefined,
	shown: ReadonlySet<string>,
	lists: ReadonlySet<string>,
	views: readonly (readonly [View, ReadonlySet<string>])[],
	defaults: readonly [View, ReadonlySet<string>],
): View[] {
	const within = (columns: ReadonlySet<string>) =>
		new Set([...columns].filter((name) => lists.has(name)));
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

/**
 * Whether `name` is among `identity`, or, where the grid does not list it, a member of
 * the port family of one: a member no row holds now is not listed, so the grid's identity
 * columns lack it. A listed member is judged as the grid judges it.
 */
export const isIdentity = (
	description: ComponentTypeDescription,
	identity: ReadonlySet<string>,
	listed: ReadonlySet<string>,
	name: string,
) =>
	identity.has(name) ||
	(!listed.has(name) &&
		description.port_families.some(
			(family) =>
				identity.has(family.base) && new RegExp(family.pattern).test(name),
		));

/**
 * The columns of a saved view the type still has. A port family's member is judged by
 * its family, as it is listed only while a row or series holds it.
 */
export function savedColumns(
	description: ComponentTypeDescription,
	columns: readonly string[],
): ReadonlySet<string> {
	return new Set(
		columns.filter(
			(name) =>
				description.fields.some((each) => each.name === name) ||
				familyMember(description, name) !== undefined,
		),
	);
}

/**
 * `view` without its statistic columns, which no grid shows now. Undefined where it
 * named some and `holdsContent` finds no column left that the type still offers beyond
 * its identity columns, so it would show none of what it was saved for.
 */
export function withoutStatistics<View extends { columns: string[] }>(
	view: View,
	holdsContent: (name: string) => boolean,
): View | undefined {
	const columns = view.columns.filter((name) => !isStatisticName(name));
	if (columns.length === view.columns.length) return view;
	return columns.some(holdsContent) ? { ...view, columns } : undefined;
}
