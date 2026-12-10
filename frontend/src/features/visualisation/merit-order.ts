import type { MapData } from "@/features/map/map-reads";
import type { Network as DrawnNetwork } from "@/features/map/network";
import type { MapBounds } from "@/features/visualisation/use-linked-map";

/** Two columns of facets, so a new row adds two. */
export const MERIT_COLUMNS = 2;
export const MERIT_DEFAULT_COUNT = 4;
export const MERIT_LEAST_ROWS = 6;
// The most buses a search can pin at once; each is a facet and a share of every read.
export const MAX_PINNED = 48;
// Waits for the map to stop moving before the buses, and so the reads, change.
export const PAN_PAUSE = 400;
// Not a carrier name a network can hold, so imports never take a carrier's colour.
export const IMPORTS = "\u0000imports";
// Over a network's own carrier colours, by lower-cased carrier name.
export const CARRIER_COLOURS: Readonly<Record<string, string>> = {
	geothermal: "#8b5a2b",
	biomass: "#d4a017",
};
export const IMPORTS_COLOUR = "#f28c28";
// Kept clear of brown, gold and orange, so no other carrier reads as one of those.
export const FALLBACK_COLOURS = [
	"#4e79a7",
	"#76b7b2",
	"#59a14f",
	"#b07aa1",
	"#ff9da7",
	"#bab0ac",
];

interface Unit {
	name: string;
	carrier: string;
}

export interface BusUnits {
	bus: string;
	units: Unit[];
}

/** Each bus that holds a generator, with its generators and their total capacity. */
export function busesWithUnits(data: MapData) {
	const unitsOf = new Map<string, Unit[]>();
	const capacityOf = new Map<string, number>();
	data.generators.name.forEach((name, at) => {
		const bus = data.generators.bus[at];
		if (bus == null) return;
		const units = unitsOf.get(bus) ?? [];
		units.push({ name, carrier: data.generators.carrier[at] ?? "" });
		unitsOf.set(bus, units);
		capacityOf.set(
			bus,
			(capacityOf.get(bus) ?? 0) + (data.generators.p_nom[at] ?? 0),
		);
	});
	return { unitsOf, capacityOf };
}

/** Sorts buses by load, then generating capacity, then name. */
export function rankBuses(
	buses: string[],
	network: DrawnNetwork,
	capacityOf: Map<string, number>,
) {
	const loadOf = (bus: string) => network.details.get(bus)?.load ?? 0;
	return [...buses].sort(
		(a, b) =>
			loadOf(b) - loadOf(a) ||
			(capacityOf.get(b) ?? 0) - (capacityOf.get(a) ?? 0) ||
			a.localeCompare(b),
	);
}

/**
 * The buses a merit order shows when it follows the map: of the buses inside `bounds`
 * that hold a generator and are not `hidden`, the `count` with the most load, then the
 * most generating capacity.
 */
export function pickMeritBuses(
	network: DrawnNetwork,
	data: MapData,
	bounds: MapBounds | null,
	count = MERIT_DEFAULT_COUNT,
	hidden: readonly string[] = [],
): BusUnits[] {
	const { unitsOf, capacityOf } = busesWithUnits(data);
	const inside = ([x, y]: readonly number[]) =>
		bounds === null ||
		((x ?? 0) >= bounds[0][0] &&
			(x ?? 0) <= bounds[1][0] &&
			(y ?? 0) >= bounds[0][1] &&
			(y ?? 0) <= bounds[1][1]);
	const seen = network.spots
		.filter(({ at }) => inside(at))
		.flatMap(({ names }) => names)
		.filter((bus) => unitsOf.has(bus) && !hidden.includes(bus));
	return rankBuses(seen, network, capacityOf)
		.slice(0, count)
		.map((bus) => ({ bus, units: unitsOf.get(bus) ?? [] }));
}

export interface Block {
	name: string;
	carrier: string;
	cost: number;
	available: number;
	dispatch: number;
}

export interface Facet {
	bus: string;
	blocks: Block[];
	price: number | null;
	load: number | null;
	exports: number;
}

/** A bus's generators, from the map's data, as a merit order reads them. */
export function unitsAt(data: MapData, bus: string): BusUnits | undefined {
	const units = busesWithUnits(data).unitsOf.get(bus);
	return units && { bus, units };
}

export const at = (
	series: readonly (number | null)[] | undefined,
	step: number,
) =>
	series === undefined
		? undefined
		: series.length === 1
			? series[0]
			: series[Math.min(step, series.length - 1)];

/** About `count` round values from `low` to `high`, 0 among them when the range holds it. */
export function niceTicks(low: number, high: number, count = 4): number[] {
	const span = high - low;
	if (!(span > 0)) return [low];
	const rough = span / count;
	const power = 10 ** Math.floor(Math.log10(rough));
	const step = [1, 2, 2.5, 5, 10]
		.map((factor) => factor * power)
		.reduce((best, each) =>
			Math.abs(each - rough) < Math.abs(best - rough) ? each : best,
		);
	const ticks: number[] = [];
	for (
		let tick = Math.ceil(low / step) * step;
		tick <= high + step * 1e-9;
		tick += step
	)
		ticks.push(Number((Math.round(tick / step) * step).toPrecision(12)));
	return ticks;
}

/** The fewest decimal places that tell `ticks` apart, as the axis prints them. */
export function tickDigits(ticks: readonly number[]): number {
	for (let digits = 0; digits < 8; digits += 1) {
		const scale = 10 ** digits;
		if (
			ticks.every(
				(tick) => Math.abs(tick * scale - Math.round(tick * scale)) < 1e-6,
			)
		)
			return digits;
	}
	return 8;
}
