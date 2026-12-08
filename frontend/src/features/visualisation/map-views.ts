import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { GroupedValues } from "@tz-ps-conductor/sdk/generated/model";
import type {
	BranchView,
	BusView,
	MapBuses,
	MapCard,
	MapValue,
} from "@/features/visualisation/model";
import { answeredNumber } from "@/features/visualisation/utils";

/** Line loading against the usable limit; a line with no limit is left without a value. */
export const LINE_LOADING =
	"where(Line.s_nom_opt * Line.s_max_pu > 0, abs(Line.p0) / (Line.s_nom_opt * Line.s_max_pu))";

/** Link loading against the usable limit in the direction it flows. */
export const LINK_LOADING =
	"where(Link.p0 >= 0, where(Link.p_nom_opt * Link.p_max_pu > 0, Link.p0 / (Link.p_nom_opt * Link.p_max_pu)), where(Link.p_nom_opt * Link.p_min_pu < 0, Link.p0 / (Link.p_nom_opt * Link.p_min_pu)))";

const LIMITS = {
	line: "where(Line.s_nom_opt * Line.s_max_pu > 0, Line.s_nom_opt * Line.s_max_pu)",
	forward:
		"where(Link.p_nom_opt * Link.p_max_pu > 0, Link.p_nom_opt * Link.p_max_pu)",
	backward:
		"where(Link.p_nom_opt * Link.p_min_pu < 0, Link.p_nom_opt * Link.p_min_pu)",
};

/**
 * Whether a read varies over time: `yes` reads by time at once, `no` never, and `check`
 * reads without time first and again by time only where the answer varies.
 */
export type Plays = "yes" | "no" | "check";

export type ReadRole = "value" | "flow" | "limit" | "backward" | "rating";

export interface MapRead {
	/** The component type whose components or buses the answer names. */
	type: string;
	expression: string;
	by: "component" | "bus";
	plays: Plays;
	role: ReadRole;
	aggregate?: NonNullable<MapBuses["aggregate"]>;
}

interface ViewSpec {
	layer: "branches" | "buses";
	name: MessageDescriptor;
	/** The component type a bus view reads; branch views read lines and links. */
	type?: string;
	loading: boolean;
	/** How a merged line or a bubble combines what it holds. */
	merge: "total" | "highest";
	plays: Plays;
	unit: string | null;
	/** Whether it reads what only a solve writes; Demand alone reads an input. */
	results: boolean;
	reads: (aggregate: MapBuses["aggregate"]) => MapRead[];
}

const branchReads = (line: string, link: string, plays: Plays): MapRead[] => [
	{ type: "Line", expression: line, by: "component", plays, role: "value" },
	{ type: "Link", expression: link, by: "component", plays, role: "value" },
];

const busRead =
	(type: string, expression: string, plays: Plays) =>
	(aggregate: MapBuses["aggregate"]): MapRead[] => [
		{
			type,
			expression,
			by: type === "Bus" ? "component" : "bus",
			plays,
			role: "value",
			...(type !== "Bus" && { aggregate: aggregate ?? "sum" }),
		},
	];

const atLimit = (loading: string) =>
	`sum(where(${loading} >= 0.99, 1, 0), over=time)`;

const ratings: MapRead[] = [
	{
		type: "Line",
		expression: "Line.s_nom_opt",
		by: "component",
		plays: "no",
		role: "rating",
	},
	{
		type: "Link",
		expression: "Link.p_nom_opt",
		by: "component",
		plays: "no",
		role: "rating",
	},
];

export const MAP_VIEWS: Record<BranchView | BusView, ViewSpec> = {
	"power-flow": {
		layer: "branches",
		name: msg`Power flow`,
		loading: true,
		merge: "highest",
		plays: "yes",
		unit: "%",
		results: true,
		reads: () => [
			...branchReads(LINE_LOADING, LINK_LOADING, "yes"),
			{
				type: "Line",
				expression: "Line.p0",
				by: "component",
				plays: "yes",
				role: "flow",
			},
			{
				type: "Link",
				expression: "Link.p0",
				by: "component",
				plays: "yes",
				role: "flow",
			},
			{
				type: "Line",
				expression: LIMITS.line,
				by: "component",
				plays: "check",
				role: "limit",
			},
			{
				type: "Link",
				expression: LIMITS.forward,
				by: "component",
				plays: "check",
				role: "limit",
			},
			{
				type: "Link",
				expression: LIMITS.backward,
				by: "component",
				plays: "check",
				role: "backward",
			},
			...ratings,
		],
	},
	"peak-loading": {
		layer: "branches",
		name: msg`Peak loading`,
		loading: true,
		merge: "highest",
		plays: "no",
		unit: "%",
		results: true,
		reads: () => [
			...branchReads(
				`max(${LINE_LOADING}, over=time)`,
				`max(${LINK_LOADING}, over=time)`,
				"no",
			),
			...ratings,
		],
	},
	"average-loading": {
		layer: "branches",
		name: msg`Average loading`,
		loading: true,
		merge: "highest",
		plays: "no",
		unit: "%",
		results: true,
		reads: () => [
			...branchReads(
				`mean(${LINE_LOADING}, over=time)`,
				`mean(${LINK_LOADING}, over=time)`,
				"no",
			),
			...ratings,
		],
	},
	"hours-at-limit": {
		layer: "branches",
		name: msg`Hours at limit`,
		loading: false,
		merge: "highest",
		plays: "no",
		unit: "h",
		results: true,
		reads: () => [
			...branchReads(atLimit(LINE_LOADING), atLimit(LINK_LOADING), "no"),
			...ratings,
		],
	},
	"energy-moved": {
		layer: "branches",
		name: msg`Energy moved`,
		loading: false,
		merge: "total",
		plays: "no",
		unit: "MWh",
		results: true,
		reads: () =>
			branchReads(
				"sum(abs(Line.p0), over=time)",
				"sum(abs(Link.p0), over=time)",
				"no",
			),
	},
	"capacity-added": {
		layer: "branches",
		name: msg`Capacity added`,
		loading: false,
		merge: "total",
		plays: "no",
		unit: null,
		results: true,
		reads: () =>
			branchReads(
				"Line.s_nom_opt - Line.s_nom",
				"Link.p_nom_opt - Link.p_nom",
				"no",
			),
	},
	price: {
		layer: "buses",
		name: msg`Price`,
		type: "Bus",
		loading: false,
		merge: "highest",
		plays: "yes",
		unit: null,
		results: true,
		reads: busRead("Bus", "Bus.marginal_price", "yes"),
	},
	"average-price": {
		layer: "buses",
		name: msg`Average price`,
		type: "Bus",
		loading: false,
		merge: "highest",
		plays: "no",
		unit: null,
		results: true,
		reads: busRead("Bus", "mean(Bus.marginal_price, over=time)", "no"),
	},
	"net-import-export": {
		layer: "buses",
		name: msg`Net import / export`,
		type: "Bus",
		loading: false,
		merge: "highest",
		plays: "yes",
		unit: "MW",
		results: true,
		reads: busRead("Bus", "Bus.p", "yes"),
	},
	generation: {
		layer: "buses",
		name: msg`Generation`,
		type: "Generator",
		loading: false,
		merge: "highest",
		plays: "yes",
		unit: "MW",
		results: true,
		reads: busRead("Generator", "Generator.p", "yes"),
	},
	"installed-capacity": {
		layer: "buses",
		name: msg`Installed capacity`,
		type: "Generator",
		loading: false,
		merge: "highest",
		plays: "no",
		unit: "MW",
		results: true,
		reads: busRead("Generator", "Generator.p_nom_opt", "no"),
	},
	demand: {
		layer: "buses",
		name: msg`Demand`,
		type: "Load",
		loading: false,
		merge: "highest",
		plays: "check",
		unit: "MW",
		results: false,
		reads: busRead("Load", "Load.p_set", "check"),
	},
	"storage-level": {
		layer: "buses",
		name: msg`Storage level`,
		type: "StorageUnit",
		loading: false,
		merge: "highest",
		plays: "yes",
		unit: "MWh",
		results: true,
		reads: busRead("StorageUnit", "StorageUnit.state_of_charge", "yes"),
	},
};

export const busViewsOf = (type: string) =>
	(Object.keys(MAP_VIEWS) as (BranchView | BusView)[]).filter(
		(id) => MAP_VIEWS[id].layer === "buses" && MAP_VIEWS[id].type === type,
	) as BusView[];

export const viewReadsResults = (view: BranchView | BusView) =>
	MAP_VIEWS[view].results;

/** The mean of every series with a value at each step, unweighted. */
export function meanPerStep(answers: readonly Answered[]): number[] {
	const sums: number[] = [];
	const counts: number[] = [];
	for (const { values } of answers)
		for (const series of values.values())
			series.forEach((value, step) => {
				if (value === null) return;
				sums[step] = (sums[step] ?? 0) + value;
				counts[step] = (counts[step] ?? 0) + 1;
			});
	return Array.from(sums, (sum, step) => (sum ?? 0) / (counts[step] || 1));
}

const formulaPlays = (varies: boolean): Plays => (varies ? "check" : "no");

/**
 * The reads a layer makes. A formula reads its one type, grouped by component on lines,
 * links and buses, and by bus with the layer's aggregation on any other type.
 */
export function layerReads(
	layer: "branches" | "buses",
	value: MapValue<BranchView | BusView> | null,
	buses: MapBuses | null,
	varies: (expression: string) => boolean,
	typeOf: (expression: string) => string | undefined,
): MapRead[] {
	if (value === null) return [];
	if ("view" in value)
		return MAP_VIEWS[value.view].reads(buses?.aggregate ?? null);
	const { expression } = value.formula;
	const type =
		layer === "buses" ? (buses?.component_type ?? "Bus") : typeOf(expression);
	if (type === undefined) return [];
	const byBus = layer === "buses" && type !== "Bus";
	return [
		{
			type,
			expression,
			by: byBus ? "bus" : "component",
			plays: formulaPlays(varies(expression)),
			role: "value",
			...(byBus && { aggregate: buses?.aggregate ?? "sum" }),
		},
	];
}

export interface Answered {
	/** The first snapshot of each step, or null for a still answer. */
	starts: number[] | null;
	/** Each component's or bus's values, one per step, or one for a still answer. */
	values: Map<string, (number | null)[]>;
	unit: string | null;
	ignored: string[];
}

/**
 * An answer by name. Grouped by time, each series is one component or bus; without
 * time, one series runs along the names in `keys[0].values`.
 */
export function answered(answer: GroupedValues): Answered {
	const held = ANSWERED.get(answer);
	if (held) return held;
	const made = readAnswer(answer);
	ANSWERED.set(answer, made);
	return made;
}

// An answer is read once however often the card draws, so a step only restyles the map.
const ANSWERED = new WeakMap<GroupedValues, Answered>();

function readAnswer(answer: GroupedValues): Answered {
	const names = answer.keys[0]?.values ?? [];
	const values = new Map<string, (number | null)[]>();
	const starts = answer.time?.starts ?? null;
	if (starts === null) {
		const [series] = answer.series;
		names.forEach((name, at) => {
			if (name !== null)
				values.set(name, [answeredNumber(series?.values[at] ?? null)]);
		});
	} else
		for (const series of answer.series) {
			const name = names[series.groups[0] ?? -1];
			if (name != null) values.set(name, series.values.map(answeredNumber));
		}
	return {
		starts,
		values,
		unit: answer.unit,
		ignored: answer.ignored_page_keys,
	};
}

const LIGHT: readonly (readonly [string, number])[] = [
	["#a9cf8f", 0],
	["#5c9e3a", 0.3],
	["#c98a12", 0.6],
	["#c2410c", 0.8],
	["#8f1d12", 1],
];
const DARK: readonly (readonly [string, number])[] = [
	["#8fc078", 0],
	["#5cb83a", 0.3],
	["#e3a52a", 0.6],
	["#f2703a", 0.8],
	["#ff5c52", 1],
];

export const RAMP = { light: LIGHT, dark: DARK };

const channels = (hex: string) =>
	[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** The ramp's colour at `at`, from 0 to 1; past either end takes that end's colour. */
export function rampColour(dark: boolean, at: number): string {
	const stops = dark ? DARK : LIGHT;
	const clamped = Math.min(1, Math.max(0, Number.isFinite(at) ? at : 0));
	const upper = stops.findIndex(([, stop]) => stop >= clamped);
	const [high, to] = stops[Math.max(upper, 0)] ?? ["#000000", 0];
	const [low, from] = stops[Math.max(upper - 1, 0)] ?? [high, to];
	const part = to === from ? 0 : (clamped - from) / (to - from);
	const [a, b] = [channels(low), channels(high)];
	return `#${a
		.map((value, i) =>
			Math.round(value + ((b[i] ?? value) - value) * part)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

export const rampGradient = (dark: boolean) =>
	`linear-gradient(90deg, ${(dark ? DARK : LIGHT)
		.map(([colour, at]) => `${colour} ${at * 100}%`)
		.join(", ")})`;

export interface Scale {
	low: number;
	high: number;
}

/** Loading runs on a fixed 0–100 %; any other value from its lowest to its highest. */
export function scaleOf(
	loading: boolean,
	values: Iterable<readonly (number | null)[]>,
): Scale | null {
	if (loading) return { low: 0, high: 1 };
	let low = Number.POSITIVE_INFINITY;
	let high = Number.NEGATIVE_INFINITY;
	for (const series of values)
		for (const value of series)
			if (value !== null) {
				low = Math.min(low, value);
				high = Math.max(high, value);
			}
	return Number.isFinite(low) ? { low, high } : null;
}

/** Where a value falls on its scale, from 0 to 1: all the same is the lowest colour. */
export const scaled = ({ low, high }: Scale, value: number) =>
	high === low ? 0 : (value - low) / (high - low);

/** The id of a value, as a dashboard stores it and the editor lists it. */
export const valueKey = (value: MapValue<string> | null) =>
	value === null
		? "none"
		: "view" in value
			? `view:${value.view}`
			: value.formula.id;

export const viewName = (i18n: I18n, view: BranchView | BusView) =>
	i18n._(MAP_VIEWS[view].name);

export function valueName(
	i18n: I18n,
	value: MapValue<BranchView | BusView>,
): string {
	return "view" in value ? viewName(i18n, value.view) : value.formula.name;
}

/** The layers a card draws, as its title names them when it holds none. */
export function mapTitle(i18n: I18n, card: MapCard): string {
	if (card.title) return card.title;
	const parts = [
		card.branches && valueName(i18n, card.branches),
		card.buses?.value && busValueName(i18n, card.buses, false),
	].filter((part): part is string => !!part);
	return parts.join(" · ") || i18n._(msg`New map`);
}

const AT_BUS: Record<NonNullable<MapBuses["aggregate"]>, MessageDescriptor> = {
	sum: msg`sum at each bus`,
	mean: msg`mean at each bus`,
	max: msg`max at each bus`,
	min: msg`min at each bus`,
};

/**
 * A bus layer's value with its aggregation: always in a legend, and in a title where it
 * is not a sum.
 */
export function busValueName(
	i18n: I18n,
	buses: MapBuses,
	legend: boolean,
): string {
	const name = buses.value ? valueName(i18n, buses.value) : "";
	const { aggregate } = buses;
	if (aggregate === null || (!legend && aggregate === "sum")) return name;
	const how = i18n._(AT_BUS[aggregate]);
	return i18n._(msg`${name} (${how})`);
}
