import KDBush from "kdbush";
import Supercluster from "supercluster";
import {
	BUBBLE_CHAR_PX,
	BUBBLE_PX,
	CLUSTER_MAX_ZOOM,
	CLUSTER_RADIUS_PX,
	FULL_SPACING_PX,
	type MapKind,
	type MapType,
	MERGED_PX,
} from "@/features/map/constants";
import {
	collection,
	type Feature,
	feature,
	type LineString,
	type MultiLineString,
	type Point,
	type Position,
} from "@/features/map/geojson";
import {
	type BranchSymbol,
	branchSymbol,
	type Leg,
	lineEnds,
	type Network,
	project,
	type Spot,
} from "@/features/map/network";
import type { Selection } from "@/features/map/selection";

export type Fade = {
	lit: ReadonlySet<string>;
	fade: number;
	edges: boolean;
	/** A type tab's type, whose ghosts this fade leaves at full strength. */
	tab?: MapType;
};

type SpotPoint = { id: string; buses: number; mw: number };
type Gathered = { buses: number; mw: number };

export function clusterIndex(
	{ spots }: { spots: readonly Spot[] },
	keep: ReadonlySet<string>,
) {
	return new Supercluster<SpotPoint, Gathered>({
		radius: CLUSTER_RADIUS_PX,
		maxZoom: CLUSTER_MAX_ZOOM,
		map: ({ buses, mw }) => ({ buses, mw }),
		reduce: (sum, { buses, mw }) => {
			sum.buses += buses;
			sum.mw += mw;
		},
	}).load(
		spots
			.filter((spot) => !spot.names.some((name) => keep.has(name)))
			.map((spot) =>
				feature(
					{ type: "Point" as const, coordinates: spot.at },
					{ id: spot.id, buses: spot.names.length, mw: spot.mw },
				),
			),
	);
}

export type Bubble = {
	id: number;
	drawing: number;
	buses: number;
	mw: number;
	label: string;
	size: number;
	expansion: number;
	fade: number;
};

export type End = { key: string; at: Position };

/** A line or a link's first leg in a merged line, and whether its `bus0` is the first end. */
export type MergedMember = { key: string; forward: boolean };

function pixelsAt(zoom: number) {
	const scale = (512 * 2 ** zoom) / (2 * Math.PI);
	return (at: Position): Position => {
		const [x, y] = project(at);
		return [x * scale, y * scale];
	};
}

function fullSpots(
	lone: readonly Spot[],
	bubbleAts: readonly Position[],
	zoom: number,
	keep: ReadonlySet<string>,
) {
	const pixels = pixelsAt(zoom);
	const full = new Set(lone.map((spot) => spot.id));
	const lonePixels = lone.map((spot) => pixels(spot.at));
	const near = new KDBush(lonePixels.length + bubbleAts.length);
	for (const [x, y] of [...lonePixels, ...bubbleAts.map(pixels)])
		near.add(x, y);
	near.finish();
	lonePixels.forEach(([x, y], i) => {
		const spot = lone[i];
		if (
			spot &&
			!spot.names.some((name) => keep.has(name)) &&
			near.within(x, y, FULL_SPACING_PX).length > 1
		)
			full.delete(spot.id);
	});
	return full;
}

function fullSpotsOf(
	spots: readonly Spot[],
	zoom: number,
	index: ReturnType<typeof clusterIndex>,
	keep: ReadonlySet<string>,
) {
	const gathered = new Set<string>();
	const bubbleAts: Position[] = [];
	for (const point of index.getClusters([-180, -90, 180, 90], zoom)) {
		const { properties } = point;
		if (!("cluster" in properties)) continue;
		bubbleAts.push(point.geometry.coordinates as Position);
		for (const leaf of index.getLeaves(
			properties.cluster_id,
			Number.POSITIVE_INFINITY,
		))
			gathered.add(leaf.properties.id);
	}
	return fullSpots(
		spots.filter((spot) => !gathered.has(spot.id)),
		bubbleAts,
		zoom,
		keep,
	);
}

let drawings = 0;

/** `ghostIndex` clusters `network.ghosts.spots`; without it every ghost marker draws. */
export function drawZoom(
	network: Network,
	zoom: number,
	index: ReturnType<typeof clusterIndex> | null,
	hidden: ReadonlySet<MapKind> = new Set(),
	selected: Selection | null = null,
	faded: Fade | null = null,
	keep: ReadonlySet<string> = new Set(),
	ghostIndex: ReturnType<typeof clusterIndex> | null = null,
) {
	const spotFade = (spot: Spot | undefined) =>
		faded === null || spot?.names.some((name) => faded.lit.has(name))
			? 1
			: faded.fade;
	const dimIf = (dim: boolean) => (faded?.edges && dim ? faded.fade : 1);
	const edgeFade = (spots: (Spot | undefined)[]) =>
		dimIf(spots.every((spot) => spotFade(spot) !== 1));
	const endFade = new Map<string, number>();
	const picked = (type: string, name: string) =>
		selected?.type === type && selected.name === name;
	drawings += 1;
	const drawing = drawings;

	const gathered = new Map<string, End>();
	const gatheredNames = new Map<number, string[]>();
	const primaryLegs = new Map<string, number>();
	const points = index?.getClusters([-180, -90, 180, 90], zoom) ?? [];
	let maxMw = 0;
	let maxBuses = 0;
	for (const { properties } of points)
		if ("cluster" in properties) {
			maxMw = Math.max(maxMw, properties.mw);
			maxBuses = Math.max(maxBuses, properties.buses);
		}
	const bubbles: Feature<Point, Bubble>[] = [];
	for (const point of points) {
		const { properties } = point;
		if (!("cluster" in properties) || index === null) continue;
		const at = point.geometry.coordinates as Position;
		const end = { key: `bubble ${properties.cluster_id}`, at };
		let fade = faded?.fade ?? 1;
		const names: string[] = [];
		gatheredNames.set(properties.cluster_id, names);
		for (const leaf of index.getLeaves(
			properties.cluster_id,
			Number.POSITIVE_INFINITY,
		)) {
			gathered.set(leaf.properties.id, end);
			names.push(...(network.spotById.get(leaf.properties.id)?.names ?? []));
			if (spotFade(network.spotById.get(leaf.properties.id)) === 1) fade = 1;
		}
		endFade.set(end.key, fade);
		const label = network.format.count(properties.buses);
		bubbles.push(
			feature(
				{ type: "Point", coordinates: at },
				{
					id: properties.cluster_id,
					drawing,
					buses: properties.buses,
					mw: properties.mw,
					label,
					size: Math.max(
						BUBBLE_PX.min +
							(BUBBLE_PX.max - BUBBLE_PX.min) *
								Math.sqrt(
									maxMw > 0
										? properties.mw / maxMw
										: properties.buses / maxBuses,
								),
						(label.length + 1) * BUBBLE_CHAR_PX,
					),
					expansion: index.getClusterExpansionZoom(properties.cluster_id),
					fade,
				},
			),
		);
	}

	const lone = network.spots.filter((spot) => !gathered.has(spot.id));
	const full =
		index === null
			? new Set(lone.map((spot) => spot.id))
			: fullSpots(
					lone,
					bubbles.map((bubble) => bubble.geometry.coordinates),
					zoom,
					keep,
				);
	const ghostFull =
		ghostIndex === null
			? null
			: fullSpotsOf(network.ghosts.spots, zoom, ghostIndex, keep);

	const endOf = (spot: Spot): End => {
		const end = gathered.get(spot.id) ?? {
			key: `bus ${spot.id}`,
			at: spot.at,
		};
		if (!endFade.has(end.key)) endFade.set(end.key, spotFade(spot));
		return end;
	};
	const lines: Feature<
		LineString,
		{
			name: string;
			type: "line" | "transformer";
			/** Whether the line is drawn from its `bus1` to its `bus0`. */
			reversed: boolean;
			width: number;
			offsetInPixels: number;
			selected: boolean;
			marked: boolean;
			fade: number;
		}
	>[] = [];
	const links: Feature<
		LineString | MultiLineString,
		{
			name: string;
			width: number;
			offsetInPixels: number;
			selected: boolean;
			marked: boolean;
			fade: number;
		}
	>[] = [];
	const symbols: Feature<Point, BranchSymbol>[] = [];
	type Tally = Record<
		"lines" | "transformers" | "links",
		{ count: number; capacity: number }
	>;
	const merged = new Map<
		string,
		{
			ends: [End, End];
			branches: Set<string>;
			capacity: number;
			by: Tally;
			members: MergedMember[];
		}
	>();
	for (const branch of network.branches) {
		const off = hidden.has(`${branch.type}s`);
		const real: Leg[] = [];
		const [bus0, bus1] =
			network.endsOf.get(`${branch.type} ${branch.name}`) ?? [];
		// The bus0–bus1 leg, which alone takes a map card's results.
		const primary = (leg: Leg) =>
			leg.from.names.includes(bus0 ?? "") && leg.to.names.includes(bus1 ?? "");
		for (const leg of branch.legs) {
			if (!gathered.has(leg.from.id) && !gathered.has(leg.to.id)) {
				if (
					branch.type === "link" &&
					!primaryLegs.has(branch.name) &&
					primary(leg)
				)
					primaryLegs.set(branch.name, real.length);
				real.push(leg);
				continue;
			}
			const a = endOf(leg.from);
			const b = endOf(leg.to);
			if (a.key === b.key) continue;
			const ends: [End, End] = a.key < b.key ? [a, b] : [b, a];
			const key = `${ends[0].key}\u0000${ends[1].key}`;
			const line = merged.get(key) ?? {
				ends,
				branches: new Set<string>(),
				members: [],
				capacity: 0,
				by: {
					lines: { count: 0, capacity: 0 },
					transformers: { count: 0, capacity: 0 },
					links: { count: 0, capacity: 0 },
				},
			};
			const id = `${branch.type} ${branch.name}`;
			if (!line.branches.has(id)) {
				const capacity = Math.max(0, branch.capacity);
				const tally = line.by[`${branch.type}s`];
				line.capacity += capacity;
				if (!off) {
					tally.count += 1;
					tally.capacity += capacity;
				}
			}
			if (
				!off &&
				branch.type !== "transformer" &&
				primary(leg) &&
				// A branch's legs are walked in one pass, so a repeat is always the last member.
				line.members.at(-1)?.key !== id
			)
				line.members.push({ key: id, forward: ends[0] === a });
			line.branches.add(id);
			merged.set(key, line);
		}
		const [first] = real;
		if (first === undefined || off) continue;
		const fade = edgeFade(branch.legs.flatMap(({ from, to }) => [from, to]));
		const properties = {
			name: branch.name,
			width: branch.width,
			offsetInPixels: branch.offset,
			selected: picked(`${branch.type}s`, branch.name),
			marked: network.marked[`${branch.type}s`].has(branch.name),
			fade,
		};
		if (branch.type === "link") {
			links.push(
				feature(
					real.length === 1
						? {
								type: "LineString",
								coordinates: [first.from.at, first.to.at],
							}
						: {
								type: "MultiLineString",
								coordinates: real.map(({ from, to }) => [from.at, to.at]),
							},
					properties,
				),
			);
			for (const leg of real)
				symbols.push(
					branchSymbol(
						"arrow",
						branch.name,
						leg.from.at,
						leg.to.at,
						branch.offset,
						fade,
					),
				);
			continue;
		}
		const ends = lineEnds(first);
		lines.push(
			feature(
				{ type: "LineString", coordinates: ends },
				{
					...properties,
					type: branch.type,
					reversed: first.from.id > first.to.id,
				},
			),
		);
		if (
			branch.type === "transformer" &&
			full.has(first.from.id) &&
			full.has(first.to.id)
		)
			symbols.push(
				branchSymbol("transformer", branch.name, ...ends, branch.offset, fade),
			);
	}

	const total = (by: Tally) =>
		by.lines.capacity + by.transformers.capacity + by.links.capacity;
	let maxMerged = 0;
	for (const { capacity } of merged.values())
		maxMerged = Math.max(maxMerged, capacity);
	const mergedMembers = new Map<string, MergedMember[]>();
	const mergedLines = [...merged.values()].flatMap(({ ends, by, members }) => {
		if (by.lines.count + by.transformers.count + by.links.count === 0)
			return [];
		const id = `${ends[0].key}\u0000${ends[1].key}`;
		mergedMembers.set(id, members);
		return feature(
			{ type: "LineString" as const, coordinates: [ends[0].at, ends[1].at] },
			{
				drawing,
				id,
				lines: by.lines.count,
				lineCapacity: by.lines.capacity,
				transformers: by.transformers.count,
				transformerCapacity: by.transformers.capacity,
				links: by.links.count,
				linkCapacity: by.links.capacity,
				fade: dimIf(
					endFade.get(ends[0].key) !== 1 && endFade.get(ends[1].key) !== 1,
				),
				width:
					maxMerged > 0
						? MERGED_PX.min +
							(MERGED_PX.max - MERGED_PX.min) * Math.sqrt(total(by) / maxMerged)
						: MERGED_PX.min,
			},
		);
	});

	const stamped = <G, P>(features: Feature<G, P>[]) =>
		collection(
			features.map((f) => feature(f.geometry, { ...f.properties, drawing })),
		);
	const ghostly = <G, P>(
		features: Feature<G, P>[],
		typeOf: (properties: P) => MapType,
	) =>
		collection(
			features.map((f) =>
				feature(f.geometry, {
					...f.properties,
					fade:
						faded === null || faded.tab === typeOf(f.properties)
							? 1
							: faded.fade,
				}),
			),
		);
	return {
		drawing,
		/** The buses each bubble gathers, by its id. */
		gatheredNames,
		/** The lines and links' first legs each merged line holds, by its id. */
		mergedMembers,
		/** Where among a link's drawn legs its bus0–bus1 leg is, by its name. */
		primaryLegs,
		/** The buses at each spot a bus feature names. */
		spotNames: (spot: string) => network.spotById.get(spot)?.names ?? [],
		bubbles: collection(hidden.has("buses") ? [] : bubbles),
		buses: {
			version: network.version,
			...stamped(
				lone.map((spot) =>
					feature(
						{ type: "Point" as const, coordinates: spot.at },
						{
							name: spot.id,
							label: hidden.has("names") ? "" : spot.label,
							buses: spot.names.length,
							full: full.has(spot.id),
							shown: !hidden.has("buses"),
							kept: spot.names.some((name) => keep.has(name)),
							selected:
								selected?.type === "buses" &&
								spot.names.includes(selected.name),
							marked: spot.names.some((name) => network.marked.buses.has(name)),
							fade: spotFade(spot),
						},
					),
				),
			),
		},
		branches: stamped(lines),
		links: stamped(links),
		symbols: stamped(
			symbols.map((symbol) => ({
				...symbol,
				properties: {
					...symbol.properties,
					selected: picked(
						`${symbol.properties.type}s`,
						symbol.properties.name,
					),
				},
			})),
		),
		merged: collection(mergedLines),
		markers: stamped(
			network.markers
				.filter(
					({ properties }) =>
						full.has(properties.bus) && !hidden.has(`${properties.type}s`),
				)
				.map((marker) => {
					const held = network.members.get(marker.properties.id)?.members ?? [];
					return {
						...marker,
						properties: {
							...marker.properties,
							kept:
								network.spotById
									.get(marker.properties.bus)
									?.names.some((name) => keep.has(name)) ?? false,
							fade:
								faded === null || held.some(({ bus }) => faded.lit.has(bus))
									? 1
									: faded.fade,
							selected: held.some(({ name }) =>
								picked(`${marker.properties.type}s`, name),
							),
							marked: held.some(({ name }) =>
								network.marked[`${marker.properties.type}s`].has(name),
							),
						},
					};
				}),
		),
		ghostBuses: ghostly(
			hidden.has("buses") ? [] : network.ghosts.buses,
			() => "buses",
		),
		ghostBranches: ghostly(
			network.ghosts.branches.filter(
				({ properties }) => !hidden.has(`${properties.type}s`),
			),
			({ type }) => `${type}s`,
		),
		ghostMarkers: ghostly(
			network.ghosts.markers.filter(
				({ properties }) =>
					!hidden.has(`${properties.type}s`) &&
					(ghostFull === null || ghostFull.has(properties.bus)),
			),
			({ type }) => `${type}s`,
		),
	};
}

export function bubbleMix(
	network: Network,
	index: ReturnType<typeof clusterIndex>,
	id: number,
) {
	const mix = new Map<string, number>();
	for (const leaf of index.getLeaves(id, Number.POSITIVE_INFINITY))
		for (const name of network.spotById.get(leaf.properties.id)?.names ?? [])
			for (const [carrier, mw] of network.details.get(name)?.mix ?? [])
				mix.set(carrier, (mix.get(carrier) ?? 0) + mw);
	return mix;
}

/**
 * Whether a feature hit under the pointer belongs to the drawing on screen now, and
 * is a shown bus if it is a bus. A hit from an earlier drawing is stale.
 */
export function holds(
	drawn: ReturnType<typeof drawZoom>,
	layer: string,
	properties: Record<string, unknown>,
) {
	if (properties.drawing !== drawn.drawing) return false;
	return (
		!(layer === "buses" || layer === "bus-dots") || properties.shown !== false
	);
}
