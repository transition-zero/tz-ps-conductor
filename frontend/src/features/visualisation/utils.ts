import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { calledFunctions as parseCalls } from "@tz-ps-conductor/sdk/expressions/calls";
import {
	checkDerived,
	type Shape,
} from "@tz-ps-conductor/sdk/expressions/check";
import {
	listLanguageFunctions,
	OBJECTIVE,
	resolveAlias,
} from "@tz-ps-conductor/sdk/expressions/functions";
import { highlight } from "@tz-ps-conductor/sdk/expressions/highlight";
import { namedReferences as parseReferences } from "@tz-ps-conductor/sdk/expressions/names";
import type {
	ComponentBody,
	ComponentTypeDescription,
	DerivedValue,
	ExtendedFloat,
	FieldDescription,
	GroupedValues,
	GroupKey,
	MeasureDescription,
	TimeWindow,
	ValueQuery,
	ValueQueryAggregate,
	ValueQueryLimits,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	bucketStarts,
	type ChartEntry,
	type ChartProps,
	type ChartWindow,
	entryColours,
	openingWindow,
	PART_OF_WHOLE,
	type Resolution,
	STACKED,
	timeQuery,
} from "@/components/chart";
import { familyMember } from "@/features/components/utils";
import { calmColour, cssColour } from "@/features/networks/utils";
import { isOffered, measureLabel } from "@/features/statistics/utils";
import type { ChartPreset } from "@/features/visualisation/cards";
import { FACET_LIMIT, X_LIMIT } from "@/features/visualisation/constants";
import {
	type ChartFilter,
	type FilterWords,
	filterTitle,
	valueFilter,
} from "@/features/visualisation/filters";
import type { ChartCardCols } from "@/features/visualisation/model";

// Every card checks and captions its formula on every render, and a dashboard draws every
// card again on each change: each formula is parsed once.
// shortcut: a formula typed letter by letter adds one entry per letter, so the cache
// empties at 500; make it least-recently-used if typing ever evicts the dashboard's.
const PARSED_LIMIT = 500;
function parsedOnce<T>(parse: (expression: string) => T) {
	const held = new Map<string, T>();
	return (expression: string): T => {
		if (held.has(expression)) return held.get(expression) as T;
		if (held.size >= PARSED_LIMIT) held.clear();
		const parsed = parse(expression);
		held.set(expression, parsed);
		return parsed;
	};
}
const namedReferences = parsedOnce(parseReferences);
const calledFunctions = parsedOnce(parseCalls);

export interface Formula {
	// Which Value list entry it is: two entries can share an expression.
	id: string;
	name: string;
	expression: string;
	unit: string | null;
}

type ChartAggregate = Exclude<ValueQueryAggregate, "count">;

/**
 * `x`, `colour` and `facet` are keys of the route's `group_by`: `time`, `component`,
 * `component_type`, or an attribute such as `carrier`; an `x` of `""` groups nothing.
 * `value` is null until one is picked.
 */
export interface ChartSettings {
	id: string;
	preset: string | null;
	result: boolean;
	componentType: string;
	value: Formula | null;
	x: string;
	colour: string | null;
	facet: string | null;
	aggregate: ChartAggregate;
	resolution: Resolution;
	type: ChartProps["type"];
	cols: ChartCardCols;
	rows: number;
	xLimit: "largest" | "all";
	filter: ChartFilter;
}

/**
 * The three parts a saved panel must carry as well as send: the server reads them back to
 * work out the digest its stored answer is filed under, so a panel saves what it sends.
 */
export interface WindowedQuery {
	time?: TimeWindow;
	limits: ValueQueryLimits;
	split_by_sign: boolean;
}

export function windowedQuery(
	settings: ChartSettings,
	time?: TimeWindow,
	panels = FACET_LIMIT,
	groups = X_LIMIT,
): WindowedQuery {
	const { x, facet, aggregate, type, xLimit } = settings;
	const limits: ValueQueryLimits = {};
	if (x !== "time" && x !== "" && xLimit !== "all")
		limits[x] = { count: groups };
	if (facet !== null) limits[facet] = { count: panels };
	return {
		...(time && { time }),
		limits,
		split_by_sign: STACKED.has(type) && aggregate === "sum",
	};
}

/** The window a chart over time opens on, and null for the whole period. */
export function openingChartWindow(
	settings: ChartSettings,
	period: readonly string[],
): ChartWindow | null {
	return settings.x === "time" && settings.resolution === "as-modelled"
		? openingWindow(period)
		: null;
}

/**
 * The window a chart's first request carries, which the panel saves. A chart by a category
 * takes the page's window instead, and the page's window is never saved.
 */
export function openingTime(
	settings: ChartSettings,
	period: readonly string[],
): TimeWindow | undefined {
	if (settings.x !== "time" || period.length === 0) return undefined;
	return timeQuery(
		period,
		settings.resolution,
		openingChartWindow(settings, period),
		Number.POSITIVE_INFINITY,
	);
}

export function valueQuery(
	settings: ChartSettings,
	framework: string,
	time?: TimeWindow,
	panels = FACET_LIMIT,
	groups = X_LIMIT,
): ValueQuery {
	const { x, colour, facet, value } = settings;
	const filter = valueFilter(settings, framework);
	return {
		expression: value?.expression ?? "",
		group_by: [x, colour, facet].filter(
			(key): key is string => key !== null && key !== "",
		),
		aggregate: settings.aggregate,
		...windowedQuery(settings, time, panels, groups),
		...(filter && { filter }),
	};
}

export const AGGREGATES: Record<ChartAggregate, MessageDescriptor> = {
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

/** The attribute of a formula that is one plain reference, such as `Generator.p_nom`. */
export function plainAttribute(expression: string): string | undefined {
	const references = namedReferences(expression);
	const [reference] = references;
	return references.length === 1 &&
		reference?.step === undefined &&
		reference?.type.position === 0 &&
		reference.attribute?.position === reference.type.end + 1 &&
		reference.attribute.end === [...expression].length
		? reference.attribute.name
		: undefined;
}

/**
 * The method under a chart, in words; a formula that is not one plain reference after
 * an ƒ.
 *
 * @example captionOf(i18n, installedCapacity, pNom, "as-modelled") // "Sum of p_nom by carrier"
 */
export function captionOf(
	i18n: I18n,
	settings: ChartSettings,
	value: Formula,
	resolution: Resolution,
): string {
	const { x, colour, facet } = settings;
	const what = plainAttribute(value.expression) ?? `ƒ ${value.expression}`;
	const aggregate = i18n._(AGGREGATES[settings.aggregate]);
	const shown = i18n._(RESOLUTIONS[resolution]);
	let caption =
		x === ""
			? i18n._(msg`${aggregate} of ${what}`)
			: x !== "time"
				? i18n._(msg`${aggregate} of ${what} by ${x}`)
				: colour === "component"
					? i18n._(msg`${aggregate} of ${what}, ${shown}`)
					: i18n._(msg`${aggregate} of ${what} across components, ${shown}`);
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

type Looks = ReadonlyMap<string, { label?: string; colour?: string }>;

/** Each group key whose values have a label or a colour of their own, with those. */
export type LooksByKey = ReadonlyMap<string, Looks>;

export function lookOf(color: unknown, label: unknown) {
	const colour = cssColour(color);
	return {
		label: typeof label === "string" && label !== "" ? label : undefined,
		colour: colour === undefined ? undefined : calmColour(colour),
	};
}

export function carrierLooks(
	carriers: readonly ComponentBody[],
): Map<string, { label?: string; colour?: string }> {
	return new Map(
		carriers.map((carrier) => [
			carrier.name,
			lookOf(carrier.color, carrier.nice_name),
		]),
	);
}

export const byCarrier = (carriers: Looks): LooksByKey =>
	new Map([["carrier", carriers]]);

/** The resolution an answer's buckets are at; as modelled for one point per snapshot. */
export function answeredResolution(
	period: readonly string[],
	time: GroupedValues["time"] | undefined,
): Resolution {
	if (!time?.starts || time.starts.length === time.limit) return "as-modelled";
	const window = { offset: time.offset, length: time.limit };
	const starts = JSON.stringify(time.starts);
	return (
		(["daily", "weekly", "monthly"] as const).find(
			(resolution) =>
				JSON.stringify(bucketStarts(period, window, resolution)) === starts,
		) ?? "as-modelled"
	);
}

export interface ChartView {
	props: Pick<ChartProps, "entries" | "positions" | "unit" | "facets">;
	keys: GroupKey[];
	time: GroupedValues["time"];
	silhouette: number[];
	empty: boolean;
}

// With no X axis the first key still runs along each series' values; give each of its
// groups a series of its own, so that every key is read from `groups`.
function laidOut(
	answer: GroupedValues,
	settings: ChartSettings,
): GroupedValues {
	if (settings.x !== "" || answer.keys.length === 0) return answer;
	return {
		...answer,
		series: answer.series.flatMap((series) =>
			series.values.flatMap((value, at) => {
				const negative = series.negative?.[at] ?? null;
				return value === null && negative === null
					? []
					: [
							{
								groups: [at, ...series.groups],
								values: [value],
								negative: series.negative ? [negative] : null,
							},
						];
			}),
		),
	};
}

// The answer's keys by role; over time or with no X axis, no key is the X axis.
function keyRoles(answer: GroupedValues, settings: ChartSettings) {
	const grouped = settings.x !== "time" && settings.x !== "";
	const rest = grouped ? answer.keys.slice(1) : answer.keys;
	const colour = settings.colour === null ? undefined : rest[0];
	return {
		along: grouped ? answer.keys[0] : undefined,
		colour,
		facet: settings.facet === null ? undefined : rest[colour ? 1 : 0],
		index: (key: GroupKey | undefined, groups: readonly number[]) =>
			key === undefined ? 0 : (groups[rest.indexOf(key)] ?? 0),
	};
}

// The legend toggles entries by label, so a label two groups share names its group.
/** A grouping's values as a chart labels them: by their own label, no value as "—". */
export function groupLabels(
	i18n: I18n,
	key: GroupKey,
	looks: LooksByKey,
): string[] {
	const other = i18n._(msg`Other`);
	const labels = key.values.map((value) =>
		value === null ? "—" : (looks.get(key.by)?.get(value)?.label ?? value),
	);
	const counts = new Map<string, number>();
	for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
	const named = [
		...labels.map((label, index) => {
			const value = key.values[index];
			return value != null &&
				((key.has_other && label === other) || (counts.get(label) ?? 0) > 1)
				? `${label} (${value})`
				: label;
		}),
		...(key.has_other ? [other] : []),
	];
	const taken = new Set<string>(key.has_other ? [other] : []);
	return named.map((label, index) => {
		if (key.has_other && index === named.length - 1) return label;
		let unique = label;
		for (let count = 2; taken.has(unique); count++)
			unique = `${label} (${count})`;
		taken.add(unique);
		return unique;
	});
}

const BARS = new Set<ChartSettings["type"]>([
	"bar",
	"column",
	"stacked-column",
]);

/**
 * The route's answer as the chart system's props: the only place that knows which key
 * is the x axis, which the colour and which the panel. A pie's slices, or a treemap's
 * tiles, are its x axis.
 */
export function chartView(
	i18n: I18n,
	given: GroupedValues,
	settings: ChartSettings,
	period: readonly string[],
	looks: LooksByKey,
): ChartView {
	const answer = laidOut(given, settings);
	const overTime = settings.x === "time";
	const {
		along,
		colour: colourKey,
		facet: facetKey,
		index: groupIndex,
	} = keyRoles(answer, settings);
	const labelsOf = (key: GroupKey) => groupLabels(i18n, key, looks);
	const coloursOf = (key: GroupKey | undefined) => {
		const count = key ? key.values.length + (key.has_other ? 1 : 0) : 1;
		const palette = entryColours(count, key?.has_other ?? false);
		return palette.map(
			(colour, index) =>
				(key && index < key.values.length
					? looks.get(key.by)?.get(key.values[index] ?? "")?.colour
					: undefined) ?? colour,
		);
	};
	const numbers = (
		values: readonly (ExtendedFloat | null)[] | null,
		length: number,
	) => values?.map(drawn) ?? Array.from({ length }, () => 0);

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
				drawn(value) +
				drawn(series.negative?.[index]);
		});

	if (PART_OF_WHOLE.has(settings.type) && along) {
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
				unit: settings.value?.unit ?? answer.unit ?? null,
			},
			keys: answer.keys,
			time: answer.time,
			silhouette,
			empty,
		};
	}

	const entryLabels = colourKey ? labelsOf(colourKey) : [""];
	const colours = coloursOf(colourKey);
	// With no colour key, each bar takes its own group's colour, where its key gives one.
	const alongLooks = along && looks.get(along.by);
	const ownColours =
		!colourKey && alongLooks && BARS.has(settings.type)
			? along.values.map((value) => alongLooks.get(value ?? "")?.colour)
			: undefined;
	const panelLabels = facetKey ? labelsOf(facetKey) : [""];
	const panels = panelLabels.map(() => new Map<number, ChartEntry>());
	const legend = new Map<number, ChartEntry>();
	for (const series of answer.series) {
		const colour = groupIndex(colourKey, series.groups);
		const facet = groupIndex(facetKey, series.groups);
		const length = series.values.length;
		const values = numbers(series.values, length);
		// A chart entry holds its values below zero apart, which an unsplit answer does not.
		const entry: ChartEntry = {
			label: entryLabels[colour] ?? "",
			colour: colours[colour] ?? "",
			...(ownColours && {
				colours: ownColours.map((each) => each ?? colours[colour] ?? ""),
			}),
			values: series.negative
				? values
				: values.map((value) => Math.max(value, 0)),
			negative: series.negative
				? numbers(series.negative, length)
				: values.map((value) => Math.min(value, 0)),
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
			unit: settings.value?.unit ?? answer.unit ?? null,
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

/** An answer's value as a number; "NaN" reads as no value. */
export const answeredNumber = (value: ExtendedFloat | null): number | null =>
	value === "NaN" ? null : typeof value === "string" ? Number(value) : value;

// A bar cannot reach infinity, so a value that is not finite draws as 0, as null does.
const drawn = (value: ExtendedFloat | null | undefined) => {
	const number = answeredNumber(value ?? null);
	return number !== null && Number.isFinite(number) ? number : 0;
};

export interface DataTable {
	columns: string[];
	rows: { labels: string[]; values: (number | null)[] }[];
}

/** Rows whose bucket overlaps the window, none left all empty, values net of `negative`. */
export function dataTable(
	i18n: I18n,
	given: GroupedValues,
	settings: ChartSettings,
	period: readonly string[],
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>,
	window: ChartWindow | null = null,
): DataTable {
	const answer = laidOut(given, settings);
	const { along, colour, facet, index } = keyRoles(answer, settings);
	const looks = byCarrier(carriers);
	const time = answer.time;
	const starts = time?.starts;
	const end = window ? window.offset + window.length : Infinity;
	const positions = starts
		? starts.flatMap((start, at) =>
				window === null ||
				(start < end &&
					(starts[at + 1] ?? (time?.offset ?? 0) + (time?.limit ?? 0)) >
						window.offset)
					? [{ at, name: period[start] ?? String(start) }]
					: [],
			)
		: (along ? groupLabels(i18n, along, looks) : [""]).map((name, at) => ({
				at,
				name,
			}));
	const colourLabels = colour ? groupLabels(i18n, colour, looks) : [""];
	const facetLabels = facet ? groupLabels(i18n, facet, looks) : [""];
	const cells = new Map<string, (number | null)[]>();
	for (const series of answer.series)
		cells.set(
			`${index(facet, series.groups)}/${index(colour, series.groups)}`,
			series.values.map((value, at) => {
				const number = answeredNumber(value);
				return number === null
					? null
					: number + (answeredNumber(series.negative?.[at] ?? null) ?? 0);
			}),
		);
	const used = (key: GroupKey | undefined) =>
		[...new Set(answer.series.map(({ groups }) => index(key, groups)))].sort(
			(a, b) => a - b,
		);
	const shown = used(colour);
	const aggregate = i18n._(AGGREGATES[settings.aggregate]);
	const name = settings.value ? nameOf(i18n, settings.value) : "";
	const unit = settings.value?.unit ?? answer.unit ?? null;
	const heads = colour
		? shown.map((group) => colourLabels[group] ?? "")
		: [i18n._(msg`${aggregate} ${name}`)];
	return {
		columns: [
			...(facet ? [facet.by] : []),
			...(settings.x === "time"
				? [i18n._(msg`Time`)]
				: settings.x === ""
					? []
					: [settings.x]),
			...heads.map((head) =>
				unit === null ? head : i18n._(msg`${head} ${unit}`),
			),
		],
		rows: used(facet).flatMap((group) =>
			positions.flatMap(({ at, name }) => {
				const values = shown.map(
					(entry) => cells.get(`${group}/${entry}`)?.[at] ?? null,
				);
				return values.every((value) => value === null)
					? []
					: [
							{
								labels: [
									...(facet ? [facetLabels[group] ?? ""] : []),
									...(settings.x === "" ? [] : [name]),
								],
								values,
							},
						];
			}),
		),
	};
}

// Whether every type, attribute and function a formula reads is one the network's
// registry holds.
function readsKnown(
	expression: string,
	descriptions: readonly ComponentTypeDescription[],
	measures: readonly string[],
) {
	const holds = (type: string, attribute: string | undefined) =>
		fieldIn(descriptions, type, attribute) !== undefined;
	const language = new Set(listLanguageFunctions());
	return (
		namedReferences(expression).every(({ type, step, attribute }) => {
			if (!descriptions.some((held) => held.component_type === type.name))
				return false;
			if (step === undefined)
				return attribute === undefined || holds(type.name, attribute.name);
			const targets =
				fieldIn(descriptions, type.name, step.name)?.references
					?.component_types ?? [];
			return (
				targets.length > 0 &&
				targets.every((target) => holds(target, attribute?.name))
			);
		}) &&
		calledFunctions(expression).every(
			(name) => language.has(resolveAlias(name)) || measures.includes(name),
		)
	);
}

/** Whether a formula was written in the formula panel rather than picked from a list. */
export const authored = (formula: Formula) => formula.id.startsWith("formula:");

/** The statistic picked, unless it was edited since the card saved it: the card's own formula is then the one to read. */
export const currentChoice = (
	picked: ValueChoice | undefined,
	value: Formula | null,
) => (picked?.formula.expression === value?.expression ? picked : undefined);

/** A formula written in the formula panel, named by its text where it is given no name. */
export function writtenFormula(
	expression: string,
	named: string,
	unit = "",
): Formula {
	// Line breaks only: spaces inside a quoted name tell components apart.
	const text = expression.replace(/\s*\n\s*/g, " ").trim();
	return {
		id: `formula:${text}`,
		name: named.trim() || text,
		expression,
		unit: unit.trim() || null,
	};
}

/**
 * The charts a version can draw: each needs results when it reads them, and every
 * attribute and measure it reads in the registry, and a solve for any grouping only a
 * solve writes. `descriptions` are of the types the network holds components of, so a
 * chart reading any other type is left out, except a written formula, which shows its
 * own empty or refused state.
 */
export function availableCharts<T extends ChartSettings>(
	charts: readonly T[],
	solved: boolean,
	descriptions: readonly ComponentTypeDescription[],
	measures: readonly string[],
): T[] {
	// A grouping is the chart's own types' field, so only their outputs count.
	const written = (types: readonly string[]) =>
		new Set(
			descriptions
				.filter(({ component_type }) => types.includes(component_type))
				.flatMap(({ fields }) =>
					fields.filter(({ is_output }) => is_output).map(({ name }) => name),
				),
		);
	return charts.filter(({ result, value, x, colour, facet, componentType }) => {
		const read = value ? typesRead(value.expression) : [];
		const outputs = written(read.length > 0 ? read : [componentType]);
		return (
			(solved ||
				(!result &&
					[x, colour, facet].every((key) => !outputs.has(key ?? "")))) &&
			(value === null ||
				authored(value) ||
				readsKnown(value.expression, descriptions, measures))
		);
	});
}

const OPTIONS = [
	"componentType",
	"x",
	"colour",
	"facet",
	"aggregate",
	"resolution",
	"type",
] as const;

/** A formula's name in the reader's language; a measure's is the app's own words. */
export function nameOf(i18n: I18n, formula: Formula): string {
	return formula.id.startsWith("measure:")
		? measureLabel(i18n, formula.expression.split("(")[0] ?? "")
		: formula.name;
}

/** Whether a preset chart's options differ from its preset's; its window does not count. */
export function isCustomised(
	settings: ChartSettings,
	presets: readonly ChartPreset[],
): boolean {
	const preset = presets.find(({ id }) => id === settings.preset);
	if (preset === undefined) return false;
	return (
		settings.value?.id !== preset.value?.id ||
		OPTIONS.some((option) => settings[option] !== preset[option])
	);
}

/**
 * Whether Reset to preset changes a preset chart: its options, its long x axis, or its
 * filter rows.
 */
export function canReset(
	settings: ChartSettings,
	presets: readonly ChartPreset[],
): boolean {
	const preset = presets.find(({ id }) => id === settings.preset);
	return (
		preset !== undefined &&
		(isCustomised(settings, presets) ||
			settings.xLimit !== preset.xLimit ||
			settings.filter.conditions.length > 0)
	);
}

/**
 * A card's title: a preset chart's own until it is customised, then written from the
 * options; then a clause for each filter row applied.
 *
 * @example titleOf(i18n, dispatchPerBus, words) // "p over time, coloured by carrier, per bus"
 */
export function titleOf(
	i18n: I18n,
	settings: ChartSettings,
	words: FilterWords,
): string {
	return filterTitle(
		i18n,
		baseTitle(i18n, settings, words.presets),
		settings,
		words,
	);
}

function baseTitle(
	i18n: I18n,
	settings: ChartSettings,
	presets: readonly ChartPreset[],
) {
	const own = presets.find(({ id }) => id === settings.preset)?.title;
	if (own && !isCustomised(settings, presets)) return own;
	if (settings.value === null) return i18n._(msg`New chart`);
	const words = (key: string) =>
		key === "component_type"
			? i18n._(msg`component type`)
			: key.replaceAll("_", " ");
	const what = nameOf(i18n, settings.value);
	const x = words(settings.x);
	let title =
		settings.x === "time"
			? i18n._(msg`${what} over time`)
			: settings.x === ""
				? what
				: i18n._(msg`${what} by ${x}`);
	if (settings.colour !== null) {
		const colour = words(settings.colour);
		title += i18n._(msg`, coloured by ${colour}`);
	}
	if (settings.facet !== null) {
		const facet = words(settings.facet);
		title += i18n._(msg`, per ${facet}`);
	}
	return title;
}

/** Whether a formula divides, outside its text values. */
export const divides = (expression: string) =>
	highlight(expression).some(
		({ kind, text }) => kind === undefined && text.includes("/"),
	);

export interface ValueChoice {
	label: string;
	formula: Formula;
	result: boolean;
	types: string[];
	shape: Shape;
	/** Why the choice is listed but cannot be picked. */
	refused?: string;
}

export interface ValueGroup {
	value: string;
	items: ValueChoice[];
}

// A declared field, or a port-family member such as `Link.p2`, which follows its base.
function fieldIn(
	descriptions: readonly ComponentTypeDescription[],
	type: string,
	attribute: string | undefined,
): FieldDescription | undefined {
	const description = descriptions.find(
		({ component_type }) => component_type === type,
	);
	if (description === undefined || attribute === undefined) return undefined;
	return (
		description.fields.find(({ name }) => name === attribute) ??
		familyMember(description, attribute)?.field
	);
}

// shapeOf keeps the shape alone, so a refusal's framework name is never read.
const UNREAD_FRAMEWORK = "";

/** Whether a formula reads what only a solve writes: an output attribute or a measure. */
export function readsResults(
	expression: string,
	descriptions: readonly ComponentTypeDescription[],
): boolean {
	const language = new Set(listLanguageFunctions());
	return (
		calledFunctions(expression).some((name) => {
			const resolved = resolveAlias(name);
			return !language.has(resolved) || resolved === OBJECTIVE;
		}) ||
		namedReferences(expression).some(({ type, step, attribute }) =>
			(step === undefined
				? [type.name]
				: (fieldIn(descriptions, type.name, step.name)?.references
						?.component_types ?? [])
			).some(
				(target) =>
					fieldIn(descriptions, target, attribute?.name)?.is_output === true,
			),
		)
	);
}

/** The measures a formula calls with no type, such as `congestion_rent()`. */
export function unscopedMeasures(expression: string): string[] {
	const language = new Set(listLanguageFunctions());
	return calledFunctions(expression).filter(
		(name) =>
			!language.has(resolveAlias(name)) &&
			new RegExp(`(^|[^\\w.])${name}\\s*\\(\\s*\\)`).test(expression),
	);
}

/** The component types a formula's references name, once each; none it cannot tell. */
export function typesRead(expression: string): string[] {
	// A measure called with no type reads types only an answer names.
	return unscopedMeasures(expression).length > 0
		? []
		: [...new Set(namedReferences(expression).map(({ type }) => type.name))];
}

/** The shape of a formula, or undefined where the language or the registry refuses it. */
export function shapeOf(
	expression: string,
	descriptions: readonly ComponentTypeDescription[],
	measures: readonly MeasureDescription[],
	builtIns: ReadonlySet<string>,
): Shape | undefined {
	const checked = checkDerived(
		expression,
		(type, attribute) => {
			const field = fieldIn(descriptions, type, attribute);
			const targets = field?.references?.component_types ?? [];
			return (
				field && {
					kind: field.kind,
					overTime: field.series_support !== "none",
					references: targets.length === 1 ? targets[0] : undefined,
				}
			);
		},
		(name) => {
			const measure = measures.find((each) => each.name === name);
			return (
				measure && {
					overTime: measure.dimensions.includes("time"),
					componentTypes: measure.component_types ?? undefined,
					isBuiltIn: builtIns.has(name),
				}
			);
		},
		UNREAD_FRAMEWORK,
	);
	return "shape" in checked ? checked.shape : undefined;
}

// What a built-in's formula reads of a component, as tz_ps_pypsa declares it. A Map, so a
// framework's measure named like an inherited property reads nothing.
const BUILT_IN_READS: ReadonlyMap<string, readonly string[]> = new Map([
	["curtailment", ["p_max_pu", "p_nom_opt", "p"]],
]);

/**
 * A formula as a Value list entry: the types it reads, whether it reads results, and its
 * shape; undefined where the language or the registry refuses it.
 */
export function formulaChoice(
	formula: Formula,
	descriptions: readonly ComponentTypeDescription[],
	measures: readonly MeasureDescription[],
	builtIns: ReadonlySet<string>,
): ValueChoice | undefined {
	const shape = shapeOf(formula.expression, descriptions, measures, builtIns);
	return (
		shape && {
			label: formula.name,
			formula,
			result: readsResults(formula.expression, descriptions),
			types: typesRead(formula.expression),
			shape,
		}
	);
}

/**
 * The Value list of a component type: its numeric attributes under their groups, then
 * its measures, the formulas of `presets` and the network's custom statistics. What only a
 * solve writes is offered only when `solved`; `measures` are those the server keeps.
 */
export function valueChoices(
	i18n: I18n,
	groupLabels: Readonly<Record<string, string>>,
	type: string,
	descriptions: readonly ComponentTypeDescription[],
	measures: readonly MeasureDescription[],
	builtIns: ReadonlySet<string>,
	custom: readonly DerivedValue[],
	solved: boolean,
	presets: readonly ChartPreset[],
): ValueGroup[] {
	const fields =
		descriptions.find(({ component_type }) => component_type === type)
			?.fields ?? [];
	const numeric = fields
		.filter(
			(field) =>
				(field.value_type === "int" || field.value_type === "float") &&
				(solved || !field.is_output),
		)
		.sort(
			(a, b) =>
				Number(a.is_output) - Number(b.is_output) ||
				(a.default_rank ?? Number.POSITIVE_INFINITY) -
					(b.default_rank ?? Number.POSITIVE_INFINITY),
		);
	const attributes = Object.entries(groupLabels).map(([group, label]) => ({
		value: label,
		items: numeric
			.filter((field) => (field.group ?? "other") === group)
			.map((field) => ({
				label: `${field.display_name} (${field.name})`,
				formula: {
					id: `attribute:${type}.${field.name}`,
					name: field.display_name,
					expression: `${type}.${field.name}`,
					unit: field.unit,
				},
				result: field.is_output,
				types: [type],
				shape: { components: true, time: field.series_support !== "none" },
			})),
	}));
	const offered = solved
		? measures
				.filter(
					(measure) =>
						measure.dimensions.includes("components") &&
						isOffered(measure.name, type) &&
						(BUILT_IN_READS.get(measure.name) ?? []).every((attribute) =>
							fields.some(({ name }) => name === attribute),
						) &&
						(measure.component_types === null ||
							measure.component_types.includes(type)),
				)
				.map((measure) => {
					const label = measureLabel(i18n, measure.name);
					return {
						label,
						formula: {
							id: `measure:${measure.name}(${type})`,
							name: label,
							expression: `${measure.name}(${type})`,
							unit: measure.unit,
						},
						result: true,
						types: [type],
						shape: {
							components: true,
							time: measure.dimensions.includes("time"),
						},
					};
				})
		: [];
	const listed = new Set(offered.map(({ formula }) => formula.expression));
	const names = measures.map(({ name }) => name);
	const checked = (label: string, formula: Formula, result: boolean) => {
		const choice = formulaChoice(formula, descriptions, measures, builtIns);
		return choice &&
			(solved || !result) &&
			readsKnown(formula.expression, descriptions, names)
			? [{ ...choice, label, result }]
			: [];
	};
	const calculated = presets.flatMap(({ componentType, value, result }) =>
		value !== null &&
		componentType === type &&
		plainAttribute(value.expression) === undefined &&
		!listed.has(value.expression)
			? checked(nameOf(i18n, value), value, result)
			: [],
	);
	const statistics = custom.flatMap((statistic) =>
		checked(
			statistic.name,
			{
				id: `statistic:${statistic.name}`,
				name: statistic.name,
				expression: statistic.expression,
				unit: statistic.unit || null,
			},
			readsResults(statistic.expression, descriptions),
		),
	);
	return [
		...attributes,
		{ value: i18n._(msg`Statistics`), items: offered },
		{ value: i18n._(msg`Calculated`), items: calculated },
		{ value: i18n._(msg`Custom statistics`), items: statistics },
	].filter(({ items }) => items.length > 0);
}

// The stored measures a built-in is worked out from, as the backend describes each.
const BUILT_IN_MEASURES: ReadonlyMap<string, readonly string[]> = new Map([
	["capacity_factor", ["supply"]],
	["market_value", ["revenue", "supply"]],
]);

/** The measures the server can read: those it keeps, and each built-in whose measures it keeps. */
export function readableMeasures(
	kept: readonly MeasureDescription[],
	builtIns: readonly MeasureDescription[],
): MeasureDescription[] {
	const names = new Set(kept.map(({ name }) => name));
	return [
		...kept,
		...builtIns.filter(({ name }) =>
			(BUILT_IN_MEASURES.get(name) ?? []).every((measure) =>
				names.has(measure),
			),
		),
	];
}

export interface Grouping {
	key: string;
	label: string;
}

/**
 * What a chart can group by besides time: each text or yes/no attribute that holds one
 * value per component, then Each component. Over several types, only the attributes
 * every type holds, after Component type.
 */
export function groupingsOf(
	i18n: I18n,
	types: readonly string[],
	descriptions: readonly ComponentTypeDescription[],
	solved: boolean,
): Grouping[] {
	const [first = [], ...rest] = types.map(
		(type) =>
			descriptions
				.find(({ component_type }) => component_type === type)
				?.fields.filter(
					(field) =>
						(field.value_type === "string" || field.value_type === "bool") &&
						field.series_support === "none" &&
						(solved || !field.is_output),
				) ?? [],
	);
	return [
		...(types.length > 1
			? [{ key: "component_type", label: i18n._(msg`Component type`) }]
			: []),
		...first
			.filter(({ name }) =>
				rest.every((fields) => fields.some((field) => field.name === name)),
			)
			.map(({ name, display_name }) => ({ key: name, label: display_name })),
		{ key: "component", label: i18n._(msg`Each component`) },
	];
}

export function exportName(
	network: string,
	title: string,
	today: Date,
): string {
	const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
		.map((part) => String(part).padStart(2, "0"))
		.join("-");
	return `${network} - ${title} - ${date}`.replace(/[\\/:*?"<>|\p{Cc}]/gu, "");
}

/**
 * A Markdown card's name: the text of its first heading, else of its first non-blank
 * line, without its Markdown and cut to 80 characters.
 * @example markdownName("Intro\n\n## **Key** findings") // "Key findings"
 */
export function markdownName(markdown: string) {
	const lines = markdown.split("\n").filter((line) => line.trim() !== "");
	const line =
		lines.find((each) => /^\s{0,3}#{1,6}\s/.test(each)) ?? lines[0] ?? "";
	const text = line
		.replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/(\*\*|__|~~|\*|_|`)(.+?)\1/g, "$2")
		.replace(/\\(.)/g, "$1")
		.trim();
	return [...text].length > 80 ? `${[...text].slice(0, 79).join("")}…` : text;
}

/**
 * Where tab `id` shows the drop line while `dragged` would land at `at`: on the tab before
 * that place, at its end, or on the one after it when the place is the first.
 */
export function dropLineSide(
	ids: readonly string[],
	dragged: { id: string; at: number } | undefined,
	id: string,
): "start" | "end" | undefined {
	if (dragged === undefined) return undefined;
	const others = ids.filter((each) => each !== dragged.id);
	const before = others[dragged.at - 1];
	if (before !== undefined) return id === before ? "end" : undefined;
	return id === others[dragged.at] ? "start" : undefined;
}
