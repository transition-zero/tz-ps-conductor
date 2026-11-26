import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { calledFunctions } from "@tz-ps-conductor/sdk/expressions/calls";
import { listLanguageFunctions } from "@tz-ps-conductor/sdk/expressions/functions";
import { namedReferences } from "@tz-ps-conductor/sdk/expressions/names";
import type {
	ComponentBody,
	ComponentTypeDescription,
	GroupedValues,
	GroupKey,
	TimeWindow,
	ValueQuery,
	ValueQueryAggregate,
	ValueQueryLimits,
	ValueQueryOverTime,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type ChartEntry,
	type ChartProps,
	entryColours,
	type Resolution,
	STACKED,
} from "@/components/chart";
import { calmColour, cssColour } from "@/features/networks/utils";
import {
	COLOUR_LIMIT,
	FACET_LIMIT,
	X_LIMIT,
} from "@/features/visualisation/constants";

export interface Formula {
	name: string;
	expression: string;
	unit: string | null;
	over_time?: ValueQueryOverTime;
}

/**
 * A card's options. `x`, `colour` and `facet` are keys of the route's `group_by`:
 * `time`, `component`, or an attribute such as `carrier`.
 */
export interface ChartSettings {
	id: string;
	title: MessageDescriptor;
	result: boolean;
	componentType: string;
	value: Formula;
	x: string;
	colour: string | null;
	facet: string | null;
	aggregate: ValueQueryAggregate;
	resolution: Resolution | "automatic";
	type: ChartProps["type"];
	width: "full" | "half";
}

export function valueQuery(
	settings: ChartSettings,
	time?: TimeWindow,
	panels = FACET_LIMIT,
): ValueQuery {
	const { x, colour, facet, aggregate, value, type } = settings;
	const limits: ValueQueryLimits = {};
	if (x !== "time") limits[x] = { count: X_LIMIT };
	if (colour !== null) limits[colour] = { count: COLOUR_LIMIT, other: true };
	if (facet !== null) limits[facet] = { count: panels };
	return {
		expression: value.expression,
		group_by: [x, colour, facet].filter((key) => key !== null),
		aggregate,
		...(value.over_time && { over_time: value.over_time }),
		...(time && { time }),
		limits,
		split_by_sign: STACKED.has(type) && aggregate === "sum",
	};
}

const AGGREGATES: Record<ValueQueryAggregate, MessageDescriptor> = {
	sum: msg`Sum`,
	mean: msg`Average`,
	max: msg`Maximum`,
	min: msg`Minimum`,
};

const RESOLUTIONS: Record<Resolution, MessageDescriptor> = {
	"as-modelled": msg`as modelled`,
	daily: msg`daily`,
	weekly: msg`weekly`,
	monthly: msg`monthly`,
};

// The attribute of a formula that is one plain reference, such as `Generator.p_nom`.
function plainAttribute(expression: string): string | undefined {
	const references = namedReferences(expression);
	const [reference] = references;
	return references.length === 1 &&
		reference?.step === undefined &&
		reference?.type.position === 0 &&
		reference.attribute?.end === [...expression].length
		? reference.attribute.name
		: undefined;
}

/**
 * The method under a chart, in words; a formula that is not one plain reference after
 * an ƒ.
 *
 * @example captionOf(i18n, installedCapacity) // "Sum of p_nom by carrier"
 */
export function captionOf(
	i18n: I18n,
	settings: ChartSettings,
	resolution: Resolution,
): string {
	const { value, x, colour, facet } = settings;
	const what = plainAttribute(value.expression) ?? `ƒ ${value.expression}`;
	const aggregate = i18n._(AGGREGATES[settings.aggregate]);
	const shown = i18n._(RESOLUTIONS[resolution]);
	let caption =
		x === "time"
			? i18n._(msg`${aggregate} of ${what} across components, ${shown}`)
			: i18n._(msg`${aggregate} of ${what} by ${x}`);
	if (colour !== null) caption += i18n._(msg`, coloured by ${colour}`);
	if (facet !== null) caption += i18n._(msg`, per ${facet}`);
	return caption;
}

/** One line for each key the answer holds fewer groups of than there are. */
export function limitTexts(i18n: I18n, keys: readonly GroupKey[]): string[] {
	return keys
		.filter((key) => key.values.length < key.total)
		.map((key) => {
			const shown = i18n.number(key.values.length);
			const total = i18n.number(key.total);
			const by = key.by;
			return i18n._(msg`Largest ${shown} of ${total} by ${by}`);
		});
}

export function carrierLooks(
	carriers: readonly ComponentBody[],
): Map<string, { label?: string; colour?: string }> {
	return new Map(
		carriers.map((carrier) => {
			const colour = cssColour(carrier.color);
			const label = carrier.nice_name;
			return [
				carrier.name,
				{
					label: typeof label === "string" && label !== "" ? label : undefined,
					colour: colour === undefined ? undefined : calmColour(colour),
				},
			];
		}),
	);
}

export interface ChartView {
	props: Pick<ChartProps, "entries" | "positions" | "unit" | "facets">;
	keys: GroupKey[];
	time: GroupedValues["time"];
	silhouette: number[];
	empty: boolean;
}

/**
 * The route's answer as the chart system's props: the only place that knows which key
 * is the x axis, which the colour and which the panel. A pie's slices are its x axis.
 */
export function chartView(
	i18n: I18n,
	answer: GroupedValues,
	settings: ChartSettings,
	period: readonly string[],
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>,
): ChartView {
	const overTime = settings.x === "time";
	const along = overTime ? undefined : answer.keys[0];
	const rest = overTime ? answer.keys : answer.keys.slice(1);
	const colourKey = settings.colour === null ? undefined : rest[0];
	const facetKey =
		settings.facet === null ? undefined : rest[colourKey ? 1 : 0];
	const groupIndex = (key: GroupKey | undefined, groups: number[]) =>
		key === undefined ? 0 : (groups[rest.indexOf(key)] ?? 0);
	// The legend toggles entries by label, so a label two groups share names its group.
	const other = i18n._(msg`Other`);
	const labelsOf = (key: GroupKey) => {
		const labels = key.values.map((value) =>
			value === null
				? "—"
				: ((key.by === "carrier" ? carriers.get(value)?.label : undefined) ??
					value),
		);
		return [
			...labels.map((label, index) => {
				const value = key.values[index];
				return value != null &&
					((key.has_other && label === other) ||
						labels.indexOf(label) !== labels.lastIndexOf(label))
					? `${label} (${value})`
					: label;
			}),
			...(key.has_other ? [other] : []),
		];
	};
	const coloursOf = (key: GroupKey | undefined) => {
		const count = key ? key.values.length + (key.has_other ? 1 : 0) : 1;
		const palette = entryColours(count, key?.has_other ?? false);
		return palette.map(
			(colour, index) =>
				(key?.by === "carrier" && index < key.values.length
					? carriers.get(key.values[index] ?? "")?.colour
					: undefined) ?? colour,
		);
	};
	const numbers = (values: readonly (number | null)[] | null, length: number) =>
		values?.map((value) => value ?? 0) ?? Array.from({ length }, () => 0);

	const positions: ChartView["props"]["positions"] =
		overTime && answer.time?.starts
			? {
					kind: "time",
					snapshots: answer.time.starts.map((index) => ({
						index,
						label: period[index] ?? String(index),
					})),
				}
			: { kind: "groups", names: along ? labelsOf(along) : [""] };
	const empty = !answer.series.some((series) =>
		series.values.some((value) => value !== null),
	);
	const silhouette: number[] = [];
	for (const series of answer.series)
		series.values.forEach((value, index) => {
			silhouette[index] =
				(silhouette[index] ?? 0) +
				(value ?? 0) +
				(series.negative?.[index] ?? 0);
		});

	if (settings.type === "pie" && along) {
		const labels = labelsOf(along);
		const colours = coloursOf(along);
		const values = numbers(answer.series[0]?.values ?? [], labels.length);
		return {
			props: {
				entries: labels.map((label, index) => ({
					label,
					colour: colours[index] ?? "",
					values: [values[index] ?? 0],
					negative: [0],
				})),
				positions: { kind: "groups", names: [""] },
				unit: answer.unit ?? settings.value.unit,
			},
			keys: answer.keys,
			time: answer.time,
			silhouette,
			empty,
		};
	}

	const entryLabels = colourKey ? labelsOf(colourKey) : [""];
	const colours = coloursOf(colourKey);
	const panelLabels = facetKey ? labelsOf(facetKey) : [""];
	const panels = panelLabels.map(() => new Map<number, ChartEntry>());
	const legend = new Map<number, ChartEntry>();
	for (const series of answer.series) {
		const colour = groupIndex(colourKey, series.groups);
		const facet = groupIndex(facetKey, series.groups);
		const length = series.values.length;
		const entry = {
			label: entryLabels[colour] ?? "",
			colour: colours[colour] ?? "",
			values: numbers(series.values, length),
			negative: numbers(series.negative, length),
		};
		panels[facet]?.set(colour, entry);
		const held = legend.get(colour);
		legend.set(
			colour,
			held
				? {
						...held,
						values: held.values.map(
							(value, at) => value + (entry.values[at] ?? 0),
						),
						negative: held.negative.map(
							(value, at) => value + (entry.negative[at] ?? 0),
						),
					}
				: entry,
		);
	}
	const inOrder = (entries: Map<number, ChartEntry>) =>
		[...entries].sort(([a], [b]) => a - b).map(([, entry]) => entry);
	return {
		props: {
			entries: inOrder(legend),
			positions,
			unit: answer.unit ?? settings.value.unit,
			facets: facetKey
				? {
						panels: panelLabels.flatMap((title, index) => {
							const entries = panels[index];
							return entries && entries.size > 0
								? [{ title, entries: inOrder(entries) }]
								: [];
						}),
						total: facetKey.total,
					}
				: undefined,
		},
		keys: answer.keys,
		time: answer.time,
		silhouette,
		empty,
	};
}

export interface DataTable {
	columns: string[];
	rows: { labels: string[]; values: number[] }[];
}

/**
 * The answer as Show data's table: the facet and the X axis lead each row, then a
 * column per shown legend entry, or one of the value when nothing colours the chart.
 */
export function dataTable(
	i18n: I18n,
	answer: GroupedValues,
	settings: ChartSettings,
	period: readonly string[],
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>,
	hidden: ReadonlySet<string> = new Set(),
): DataTable {
	// A pie's slices are rows here, as the X axis groups of a column chart.
	const { entries, positions, unit, facets } = chartView(
		i18n,
		answer,
		{ ...settings, type: "column" },
		period,
		carriers,
	).props;
	const names =
		positions.kind === "time"
			? positions.snapshots.map(({ label }) => label)
			: positions.names;
	const coloured = settings.colour !== null;
	const shown = coloured
		? entries.filter(({ label }) => !hidden.has(label))
		: entries;
	const aggregate = i18n._(AGGREGATES[settings.aggregate]);
	const name = settings.value.name;
	const heads = coloured
		? shown.map(({ label }) => label)
		: [i18n._(msg`${aggregate} ${name}`)];
	const panels = facets?.panels ?? [{ title: "", entries }];
	return {
		columns: [
			...(facets && settings.facet !== null ? [settings.facet] : []),
			settings.x === "time" ? i18n._(msg`Time`) : settings.x,
			...heads.map((head) =>
				unit === null ? head : i18n._(msg`${head} ${unit}`),
			),
		],
		rows: panels.flatMap((panel) => {
			const held = new Map(panel.entries.map((entry) => [entry.label, entry]));
			return names.map((position, at) => ({
				labels: facets ? [panel.title, position] : [position],
				values: shown.map(({ label }) => {
					const entry = held.get(label);
					return (entry?.values[at] ?? 0) + (entry?.negative[at] ?? 0);
				}),
			}));
		}),
	};
}

/**
 * The charts a version can draw: each needs results when it reads them, and every
 * attribute and measure it reads in the registry. `descriptions` are of the types the
 * network holds components of, so a chart reading any other type is left out.
 */
export function availableCharts(
	charts: readonly ChartSettings[],
	solved: boolean,
	descriptions: readonly ComponentTypeDescription[],
	measures: readonly string[],
): ChartSettings[] {
	const fields = new Map(
		descriptions.map((description) => [
			description.component_type,
			new Map(description.fields.map((field) => [field.name, field])),
		]),
	);
	const holds = (type: string, attribute: string) =>
		fields.get(type)?.has(attribute) === true;
	const language = new Set(listLanguageFunctions());
	return charts.filter(
		({ result, value: { expression } }) =>
			(solved || !result) &&
			namedReferences(expression).every(({ type, step, attribute }) => {
				if (!fields.has(type.name)) return false;
				if (step === undefined)
					return attribute === undefined || holds(type.name, attribute.name);
				const targets =
					fields.get(type.name)?.get(step.name)?.references?.component_types ??
					[];
				return (
					targets.length > 0 &&
					targets.every((target) => holds(target, attribute?.name ?? ""))
				);
			}) &&
			calledFunctions(expression).every(
				(name) => language.has(name) || measures.includes(name),
			),
	);
}
