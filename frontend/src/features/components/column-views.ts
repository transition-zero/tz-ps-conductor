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
	statisticKind,
	type TypeSeries,
} from "@/features/components/utils";

export interface ViewSource {
	// The type's input fields as the grid lists them.
	fields: readonly FieldDescription[];
	rows: readonly ComponentBody[];
	series: TypeSeries;
	// The output and statistic columns the grid lists once the version has a solve.
	outputs: readonly FieldDescription[];
	statistics: readonly FieldDescription[];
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
 * `nodes` section, such as a Bus or a Node: what Results and Statistics keep beside
 * their own columns. Until the types are read, every field that names a component.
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
	statistics: (source: ViewSource) =>
		source.statistics.length === 0
			? undefined
			: beside(source, source.statistics),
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

export interface KnownStatistics {
	// The measure columns the type is offered, once the framework's measures are read.
	measures: ReadonlySet<string> | undefined;
	// The custom statistic columns of the network, once it is read at the rows' version.
	custom: ReadonlySet<string> | undefined;
}

export const mayOffer = (name: string, known: KnownStatistics) =>
	(statisticKind(name) === "measure" ? known.measures : known.custom)?.has(
		name,
	) ?? true;

/**
 * The columns of a saved view the type still has. A port family's member is judged by
 * its family, as it is listed only while a row or series holds it; a statistic is kept
 * until `known` says it is not offered.
 */
export function savedColumns(
	description: ComponentTypeDescription,
	columns: readonly string[],
	known: KnownStatistics,
): ReadonlySet<string> {
	const kept = (name: string) => {
		if (statisticKind(name) !== undefined) return mayOffer(name, known);
		return (
			description.fields.some((each) => each.name === name) ||
			familyMember(description, name) !== undefined
		);
	};
	return new Set(columns.filter(kept));
}
