import { PARALLEL_GAP_PX } from "@/features/map/constants";
import type { drawZoom } from "@/features/map/draw-zoom";
import {
	collection,
	type Feature,
	feature,
	type LineString,
	type MultiLineString,
	type Point,
	type Position,
} from "@/features/map/geojson";
import { type BranchSymbol, branchSymbol } from "@/features/map/network";

export const FLOW_PX = { min: 2.5, max: 11.5 };
export const RESULT_PX = 5;

/**
 * What a map card shows at one step, keyed as the map draws it: a branch by
 * `"line <name>"` or `"link <name>"`, a bus by its name. `colour` turns a value into its
 * colour on the card's scale, so a merged line past the top takes the darkest.
 */
export interface MapResults {
	branches: {
		values: ReadonlyMap<string, number>;
		/** Power flow's signed flow, which sets width and direction. */
		flows: ReadonlyMap<string, number> | null;
		/** The largest absolute flow in the window, so width holds still while scrubbing. */
		largestFlow: number;
		merge: "total" | "highest";
	} | null;
	buses: ReadonlyMap<string, number> | null;
	branchColour: (value: number) => string;
	busColour: (value: number) => string;
	/** Dots along the lines; off under reduced motion. */
	dots: boolean;
	/** Whether the dots move, which they do only while the timeline plays. */
	moving: boolean;
}

type Drawn = ReturnType<typeof drawZoom>;

// In half-pixel steps: MapLibre keeps each distinct link dash pattern in a 512-row atlas.
const flowWidth = (flow: number, largest: number) =>
	Math.min(
		FLOW_PX.max,
		Math.round(
			2 *
				(FLOW_PX.min +
					(FLOW_PX.max - FLOW_PX.min) *
						Math.sqrt(largest > 0 ? Math.abs(flow) / largest : 0)),
		) / 2,
	);

/** The sign of a flow along a drawing, which runs from `bus0` unless `reversed`. */
const along = (flow: number, reversed: boolean) =>
	flow === 0 ? 0 : Math.sign(flow) * (reversed ? -1 : 1);

function arrowAt(
	name: string,
	from: Position,
	to: Position,
	offset: number,
	direction: number,
): Feature<Point, BranchSymbol> {
	const arrow = branchSymbol("arrow", name, from, to, offset, 1);
	if (direction > 0) return arrow;
	const { properties } = arrow;
	return {
		...arrow,
		properties: {
			...properties,
			rotate: properties.rotate + 180,
			offsetYInIconUnits: -properties.offsetYInIconUnits,
		},
	};
}

/**
 * What does not change from one step to the next: parallel branches spread apart by the
 * widest result, and no component markers, which a card has no tooltip for.
 */
export function spreadForResults(given: Drawn, flows: boolean): Drawn {
	// Parallel branches sit PARALLEL_GAP_PX apart for thin lines; spread them so the widest
	// flows just touch and narrower ones keep a thin gap.
	const spread = (flows ? FLOW_PX.max : RESULT_PX + 3) / PARALLEL_GAP_PX;
	const apart = <F extends { properties: { offsetInPixels: number } }>(
		each: F,
	): F => ({
		...each,
		properties: {
			...each.properties,
			offsetInPixels: each.properties.offsetInPixels * spread,
		},
	});
	return {
		...given,
		branches: {
			...given.branches,
			features: given.branches.features.map(apart),
		},
		links: { ...given.links, features: given.links.features.map(apart) },
		symbols: {
			...given.symbols,
			features: given.symbols.features.map((symbol) => ({
				...symbol,
				properties: {
					...symbol.properties,
					offsetXInIconUnits: symbol.properties.offsetXInIconUnits * spread,
					offsetYInIconUnits: symbol.properties.offsetYInIconUnits * spread,
				},
			})),
		},
		markers: { ...given.markers, features: [] },
		ghostMarkers: { ...given.ghostMarkers, features: [] },
	};
}

/**
 * The drawing with each branch, merged line, bus and bubble given its `colour`, and for
 * Power flow each branch its `flowWidth` and `direction` along its drawing, with one
 * arrow feature at its middle pointing the way power flows. A merged line totals or
 * takes the highest of the branches inside; a bubble the highest bus. `drawn` is
 * `spreadForResults` of `given`, which a caller drawing many steps works out once.
 */
export function withResults(
	given: Drawn,
	results: MapResults,
	drawn = spreadForResults(given, results.branches?.flows != null),
) {
	const { branches, buses } = results;
	const flows = branches?.flows ?? null;
	const arrows: Feature<Point, BranchSymbol>[] = [];
	const flowing = new Set<string>();
	const styled = <G extends LineString | MultiLineString, P extends object>(
		each: Feature<G, P & { name: string; offsetInPixels: number }>,
		key: string,
		reversed: boolean,
	) => {
		const value = branches?.values.get(key);
		if (value === undefined) return each;
		const flow = flows?.get(key);
		const direction = flow === undefined ? 0 : along(flow, reversed);
		const line =
			each.geometry.type === "LineString"
				? each.geometry.coordinates
				: each.geometry.coordinates[0];
		const [from, to] = line ?? [];
		if (flow !== undefined) flowing.add(key);
		if (direction !== 0 && from && to) {
			arrows.push(
				arrowAt(
					each.properties.name,
					from,
					to,
					each.properties.offsetInPixels,
					direction,
				),
			);
		}
		return feature(each.geometry, {
			...each.properties,
			colour: results.branchColour(value),
			resultWidth:
				flow === undefined
					? RESULT_PX
					: flowWidth(flow, branches?.largestFlow ?? 0),
			direction,
		});
	};
	const merged = drawn.merged.features.map((line) => {
		const members = drawn.mergedMembers.get(line.properties.id) ?? [];
		const held = members.flatMap(({ key, forward }) => {
			const value = branches?.values.get(key);
			return value === undefined
				? []
				: [{ value, flow: flows?.get(key), forward }];
		});
		if (held.length === 0 || branches === null) return line;
		const values = held.map(({ value }) => value);
		const value =
			branches.merge === "total"
				? values.reduce((sum, each) => sum + each, 0)
				: Math.max(...values);
		const signs = new Set(
			held.flatMap(({ flow, forward }) =>
				flow ? [along(flow, !forward)] : [],
			),
		);
		const [only] = signs;
		const direction = signs.size === 1 && only !== undefined ? only : 0;
		const total = held.reduce((sum, { flow }) => sum + Math.abs(flow ?? 0), 0);
		const [from, to] = line.geometry.coordinates;
		if (flows && direction !== 0 && from && to)
			arrows.push(arrowAt(line.properties.id, from, to, 0, direction));
		return feature(line.geometry, {
			...line.properties,
			colour: results.branchColour(value),
			resultWidth: flows ? flowWidth(total, branches.largestFlow) : RESULT_PX,
		});
	});
	const busValue = (names: readonly string[]) => {
		const values = names.flatMap((name) => {
			const value = buses?.get(name);
			return value === undefined ? [] : [value];
		});
		return values.length === 0 ? undefined : Math.max(...values);
	};
	const coloured = <G, P extends object>(
		each: Feature<G, P>,
		value: number | undefined,
	) =>
		value === undefined
			? each
			: feature(each.geometry, {
					...each.properties,
					colour: results.busColour(value),
				});
	// A flow arrow replaces the static arrow on the leg it marks, and on any leg drawn
	// over it. Called after the links are styled, which fills `flowing`.
	const unreplaced = () => {
		const legsSeen = new Map<string, number>();
		const replaced = new Map<string, string>();
		for (const { geometry, properties } of drawn.symbols.features) {
			const { glyph, name } = properties;
			if (glyph !== "arrow" || !flowing.has(`link ${name}`)) continue;
			const seen = (legsSeen.get(name) ?? -1) + 1;
			legsSeen.set(name, seen);
			if (seen === drawn.primaryLegs.get(name))
				replaced.set(name, JSON.stringify(geometry));
		}
		return drawn.symbols.features.filter(
			({ geometry, properties: { glyph, name } }) =>
				glyph !== "arrow" ||
				!replaced.has(name) ||
				replaced.get(name) !== JSON.stringify(geometry),
		);
	};
	return {
		...drawn,
		branches: collection(
			drawn.branches.features.map((line) =>
				line.properties.type === "line"
					? styled(
							line,
							`line ${line.properties.name}`,
							line.properties.reversed,
						)
					: line,
			),
		),
		links: collection(
			drawn.links.features.flatMap((link) => {
				const at = drawn.primaryLegs.get(link.properties.name);
				if (at === undefined)
					return [
						{ ...link, properties: { ...link.properties, secondary: true } },
					];
				const key = `link ${link.properties.name}`;
				const valued = branches?.values.get(key) !== undefined;
				const result = (leg: typeof link) =>
					valued ? styled(leg, key, false) : leg;
				if (link.geometry.type === "LineString") return [result(link)];
				const leg = link.geometry.coordinates[at];
				if (leg === undefined) return [link];
				const only = feature(
					{ type: "LineString" as const, coordinates: leg },
					link.properties,
				);
				const rest = feature(
					{
						type: "MultiLineString" as const,
						coordinates: link.geometry.coordinates.filter(
							(_, index) => index !== at,
						),
					},
					{ ...link.properties, secondary: true },
				);
				return [rest, result(only)];
			}),
		),
		symbols: collection(unreplaced()),
		merged: collection(merged),
		buses: {
			...drawn.buses,
			features: drawn.buses.features.map((bus) =>
				coloured(bus, busValue(drawn.spotNames(bus.properties.name))),
			),
		},
		bubbles: collection(
			drawn.bubbles.features.map((bubble) =>
				coloured(
					bubble,
					busValue(drawn.gatheredNames.get(bubble.properties.id) ?? []),
				),
			),
		),
		arrows: collection(arrows),
	};
}
