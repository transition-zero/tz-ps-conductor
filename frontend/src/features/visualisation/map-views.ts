import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { GroupedValues } from "@tz-ps-conductor/sdk/generated/model";
import {
	type BranchView,
	BUS_VIEWS,
	type BusView,
	type MapBuses,
	type MapCard,
	type MapValue,
} from "@/features/visualisation/model";
import { answeredNumber } from "@/features/visualisation/utils";

/** Line loading against the usable limit; a line with no limit is left without a value. */
const LINE_LOADING =
	"where(Line.s_nom_opt * Line.s_max_pu > 0, abs(Line.p0) / (Line.s_nom_opt * Line.s_max_pu))";

/** Link loading against the usable limit in the direction it flows. */
const LINK_LOADING =
	"where(Link.p0 >= 0, where(Link.p_nom_opt * Link.p_max_pu > 0, Link.p0 / (Link.p_nom_opt * Link.p_max_pu)), where(Link.p_nom_opt * Link.p_min_pu < 0, Link.p0 / (Link.p_nom_opt * Link.p_min_pu)))";

/**
 * Whether a read varies over time: `yes` reads by time at once, `no` never, and `check`
 * reads without time first and again by time only where the answer varies.
 */
export type Plays = "yes" | "no" | "check";

export interface MapRead {
	/** The component type whose components or buses the answer names. */
	type: string;
	expression: string;
	by: "component" | "bus";
	plays: Plays;
	role: "value" | "flow" | "limit" | "backward" | "rating";
	aggregate?: NonNullable<MapBuses["aggregate"]>;
}

interface ViewSpec {
	name: MessageDescriptor;
	/** Loading runs on a fixed 0–100 % scale and prints as a percentage. */
	loading?: true;
	/** A merged line or a bubble takes the highest of what it holds unless this totals it. */
	merge?: "total";
	/** Demand alone reads an input rather than what a solve writes. */
	input?: true;
	unit?: string;
	reads: (aggregate: MapBuses["aggregate"]) => MapRead[];
}

const read = (
	type: string,
	expression: string,
	plays: Plays = "no",
	role: MapRead["role"] = "value",
): MapRead => ({ type, expression, by: "component", plays, role });

const branchReads = (line: string, link: string) => [
	read("Line", line),
	read("Link", link),
];

const busRead =
	(type: string, expression: string, plays: Plays = "no") =>
	(aggregate: MapBuses["aggregate"]): MapRead[] => [
		type === "Bus"
			? read(type, expression, plays)
			: {
					...read(type, expression, plays),
					by: "bus",
					aggregate: aggregate ?? "sum",
				},
	];

const ratings = [
	read("Line", "Line.s_nom_opt", "no", "rating"),
	read("Link", "Link.p_nom_opt", "no", "rating"),
];

const over = (how: string) => () => [
	...branchReads(
		`${how}(${LINE_LOADING}, over=time)`,
		`${how}(${LINK_LOADING}, over=time)`,
	),
	...ratings,
];

const atLimit = (loading: string) =>
	`sum(where(${loading} >= 0.99, 1, 0), over=time)`;

export const MAP_VIEWS: Record<BranchView | BusView, ViewSpec> = {
	"power-flow": {
		name: msg`Power flow`,
		loading: true,
		reads: () => [
			read("Line", LINE_LOADING, "yes"),
			read("Link", LINK_LOADING, "yes"),
			read("Line", "Line.p0", "yes", "flow"),
			read("Link", "Link.p0", "yes", "flow"),
			read(
				"Line",
				"where(Line.s_nom_opt * Line.s_max_pu > 0, Line.s_nom_opt * Line.s_max_pu)",
				"check",
				"limit",
			),
			read(
				"Link",
				"where(Link.p_nom_opt * Link.p_max_pu > 0, Link.p_nom_opt * Link.p_max_pu)",
				"check",
				"limit",
			),
			read(
				"Link",
				"where(Link.p_nom_opt * Link.p_min_pu < 0, Link.p_nom_opt * Link.p_min_pu)",
				"check",
				"backward",
			),
			...ratings,
		],
	},
	"peak-loading": {
		name: msg`Peak loading`,
		loading: true,
		reads: over("max"),
	},
	"average-loading": {
		name: msg`Average loading`,
		loading: true,
		reads: over("mean"),
	},
	"hours-at-limit": {
		name: msg`Hours at limit`,
		unit: "h",
		reads: () => [
			...branchReads(atLimit(LINE_LOADING), atLimit(LINK_LOADING)),
			...ratings,
		],
	},
	"energy-moved": {
		name: msg`Energy moved`,
		merge: "total",
		unit: "MWh",
		reads: () =>
			branchReads(
				"sum(abs(Line.p0), over=time)",
				"sum(abs(Link.p0), over=time)",
			),
	},
	"capacity-added": {
		name: msg`Capacity added`,
		merge: "total",
		reads: () =>
			branchReads("Line.s_nom_opt - Line.s_nom", "Link.p_nom_opt - Link.p_nom"),
	},
	price: {
		name: msg`Price`,
		reads: busRead("Bus", "Bus.marginal_price", "yes"),
	},
	"average-price": {
		name: msg`Average price`,
		reads: busRead("Bus", "mean(Bus.marginal_price, over=time)"),
	},
	"net-import-export": {
		name: msg`Net import / export`,
		unit: "MW",
		reads: busRead("Bus", "Bus.p", "yes"),
	},
	generation: {
		name: msg`Generation`,
		unit: "MW",
		reads: busRead("Generator", "Generator.p", "yes"),
	},
	"installed-capacity": {
		name: msg`Installed capacity`,
		unit: "MW",
		reads: busRead("Generator", "Generator.p_nom_opt"),
	},
	demand: {
		name: msg`Demand`,
		input: true,
		unit: "MW",
		reads: busRead("Load", "Load.p_set", "check"),
	},
	"storage-level": {
		name: msg`Storage level`,
		unit: "MWh",
		reads: busRead("StorageUnit", "StorageUnit.state_of_charge", "yes"),
	},
};

export const busViewsOf = (type: string) =>
	BUS_VIEWS.filter((id) => MAP_VIEWS[id].reads(null)[0]?.type === type);

export const viewPlays = (view: BranchView | BusView) =>
	MAP_VIEWS[view].reads(null).some(({ plays }) => plays !== "no");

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

// A unit key over lines and links together, which Capacity added gives in both units.
export const BOTH = "both";

/** A layer's answers by the key the map draws it under, one value per step. */
export interface LayerData {
	value: MapValue<BranchView | BusView>;
	plays: boolean;
	starts: number[] | null;
	values: Map<string, (number | null)[]>;
	flows: Map<string, (number | null)[]> | null;
	limits: Map<string, (number | null)[]>;
	backward: Map<string, (number | null)[]>;
	ratings: Map<string, number | null>;
	scale: Scale | null;
	loading: boolean;
	merge: "total" | "highest";
	unit: (key: string) => string | null;
	ignored: string[];
	largestFlow: number;
	answers: Answered[];
}

const keyOf = (read: MapRead, name: string) =>
	read.type === "Line"
		? `line ${name}`
		: read.type === "Link"
			? `link ${name}`
			: name;

/** `unitOf` turns the unit the answer gives into the one shown. */
export function layerData(
	value: MapValue<BranchView | BusView>,
	reads: readonly { read: MapRead; answer: Answered }[],
	plays: boolean,
	unitOf: (answered: string | null) => string | null,
): LayerData {
	const by = (role: MapRead["role"]) => {
		const held = new Map<string, (number | null)[]>();
		for (const { read, answer } of reads)
			if (read.role === role)
				for (const [name, series] of answer.values)
					held.set(keyOf(read, name), series);
		return held;
	};
	const values = by("value");
	const flows = by("flow");
	const view = "view" in value ? MAP_VIEWS[value.view] : undefined;
	const loading = view?.loading ?? false;
	const answers = reads.flatMap(({ read, answer }) =>
		read.role === "value" ? [answer] : [],
	);
	let largestFlow = 0;
	for (const series of flows.values())
		for (const flow of series)
			if (flow !== null) largestFlow = Math.max(largestFlow, Math.abs(flow));
	const answeredUnit = answers.find(({ unit }) => unit !== null)?.unit ?? null;
	const capacity = "view" in value && value.view === "capacity-added";
	return {
		value,
		plays,
		starts:
			reads.find(({ answer }) => answer.starts !== null)?.answer.starts ?? null,
		values,
		flows: "view" in value && value.view === "power-flow" ? flows : null,
		limits: by("limit"),
		backward: by("backward"),
		ratings: new Map(
			[...by("rating")].map(([key, series]) => [key, series[0] ?? null]),
		),
		scale: scaleOf(loading, values.values()),
		loading,
		merge: view?.merge ?? "highest",
		unit: (key) =>
			capacity
				? key === BOTH
					? "MVA / MW"
					: key.startsWith("line ")
						? "MVA"
						: "MW"
				: (view?.unit ?? unitOf(answeredUnit)),
		ignored: [...new Set(reads.flatMap(({ answer }) => answer.ignored))],
		largestFlow,
		answers,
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
