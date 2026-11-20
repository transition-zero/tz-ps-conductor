import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkMapQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import type {
	LayerSpecification,
	StyleSpecification,
} from "@vis.gl/react-maplibre";
import Supercluster from "supercluster";
import { useInspector } from "@/features/inspector/use-inspector";
import {
	ARROW_PX,
	BADGE_TEXT_PX,
	BASEMAP_DETAIL_MIN_ZOOM,
	type BASEMAP_INK,
	BASEMAP_LABELS,
	BRANCH_PX,
	BUBBLE_PX,
	BUS_PX,
	CLUSTER_MAX_ZOOM,
	CLUSTER_RADIUS_PX,
	FULL_SPACING_PX,
	GLYPH_PX,
	MAP_GLYPHS,
	MAP_TYPE_GLYPH,
	MARKER_PX,
	type MapKind,
	type MapType,
	MERGED_PX,
	PARALLEL_GAP_PX,
	RING_PX,
	SMALL_NETWORK_BUSES,
	TABLE_PX,
	TRANSFORMER_PX,
} from "@/features/map/constants";
import { useMapTable } from "@/features/map/use-map-table";
import { GLYPHS } from "@/features/networks/constants";

type Position = [number, number];
type Feature<G, P> = { type: "Feature"; geometry: G; properties: P };
type Collection<G, P> = {
	type: "FeatureCollection";
	features: Feature<G, P>[];
};
type Point = { type: "Point"; coordinates: Position };
type MultiLineString = { type: "MultiLineString"; coordinates: Position[][] };
type LineString = { type: "LineString"; coordinates: Position[] };

type Marker = {
	id: string;
	type: MarkerType;
	bus: string;
	glyph: string;
	color: string | null;
	outline: boolean;
	count: number;
	label: string;
	size: number;
	offsetXInIconUnits: number;
	offsetYInIconUnits: number;
	badgeXInEms: number;
	badgeYInEms: number;
	ringXInIconUnits: number;
	ringYInIconUnits: number;
};

export function networkMapQueryOptions(
	project: string,
	name: string,
	version: string | undefined,
) {
	return getGetNetworkMapQueryOptions(
		project,
		name,
		version === undefined ? undefined : { version },
		{
			query: {
				retryOnMount: false,
				...(version === undefined
					? {}
					: { staleTime: "static" as const, gcTime: Number.POSITIVE_INFINITY }),
			},
		},
	);
}

export type Selection = { type: MapType; name: string };

const isMapType = (type: string): type is MapType =>
	Object.hasOwn(MAP_TYPE_GLYPH, type);

export function validateMapSearch(search: Record<string, unknown>): {
	selected?: string;
} {
	return typeof search.selected === "string"
		? { selected: search.selected }
		: {};
}

export function parseSelected(selected: string | undefined): Selection | null {
	const at = selected?.indexOf("/") ?? -1;
	if (selected === undefined || at < 1) return null;
	const type = selected.slice(0, at);
	const name = selected.slice(at + 1);
	return isMapType(type) && name !== "" ? { type, name } : null;
}

export function followSelection(
	{
		project,
		name,
		version,
	}: { project: string; name: string; version?: string },
	selected: string | undefined,
) {
	const { target, open, close } = useInspector.getState();
	if (target === null) return;
	const next = parseSelected(selected);
	if (
		next === null ||
		target.project !== project ||
		target.name !== name ||
		target.pinned !== version
	) {
		const inside = target.container.contains(document.activeElement);
		close();
		if (inside) target.returnFocus.focus();
	} else if (next.type !== target.type || next.name !== target.component)
		open({ ...target, type: next.type, component: next.name });
}

export function revealSelection(selected: string | undefined) {
	const next = parseSelected(selected);
	const { type, grid } = useMapTable.getState();
	const here = next !== null && type === next.type;
	grid?.selectRow(here ? next.name : null);
	if (next === null || (here && grid?.scrollToRow(next.name)))
		useMapTable.setState({ reveal: null });
	else useMapTable.setState({ type: next.type, reveal: next });
}

export function settleTable(px: number) {
	return px < TABLE_PX.close
		? { split: false, height: TABLE_PX.default }
		: { height: Math.round(px) };
}

export function fitPadding(width: number, height: number) {
	return {
		top: Math.min(90, height * 0.12),
		bottom: Math.min(60, height * 0.18),
		left: Math.min(120, width * 0.1),
		right: Math.min(120, width * 0.1),
	};
}

export function isPlausible(x: number | null, y: number | null) {
	const lon = x ?? 0;
	const lat = y ?? 0;
	return (
		lon >= -180 &&
		lon <= 180 &&
		lat >= -90 &&
		lat <= 90 &&
		!(lon === 0 && lat === 0)
	);
}

function collection<G, P>(features: Feature<G, P>[]): Collection<G, P> {
	return { type: "FeatureCollection", features };
}

function feature<G, P>(geometry: G, properties: P): Feature<G, P> {
	return { type: "Feature", geometry, properties };
}

type BranchSymbol = {
	glyph: string;
	name: string;
	type: "link" | "transformer";
	rotate: number;
	offsetXInIconUnits: number;
	offsetYInIconUnits: number;
};

const MAX_LATITUDE = 85.051129;

function project([lon, lat]: Position): Position {
	const bounded = Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat));
	return [
		(lon * Math.PI) / 180,
		-Math.log(Math.tan(Math.PI / 4 + (bounded * Math.PI) / 360)),
	];
}

function branchSymbol(
	glyph: "arrow" | "transformer",
	name: string,
	from: Position,
	to: Position,
	offsetInPixels: number,
): Feature<Point, BranchSymbol> {
	const [x0, y0] = project(from);
	const [x1, y1] = project(to);
	const angle = Math.atan2(y1 - y0, x1 - x0);
	const iconUnitsPerPixel =
		GLYPH_PX / (glyph === "arrow" ? ARROW_PX : TRANSFORMER_PX);
	const shiftInIconUnits = offsetInPixels * iconUnitsPerPixel;
	const [offsetXInIconUnits, offsetYInIconUnits] =
		offsetInPixels === 0
			? [0, 0]
			: glyph === "arrow"
				? [0, shiftInIconUnits]
				: [
						-Math.sin(angle) * shiftInIconUnits,
						Math.cos(angle) * shiftInIconUnits,
					];
	const middle = (y0 + y1) / 2;
	return feature(
		{
			type: "Point",
			coordinates: [
				(from[0] + to[0]) / 2,
				((2 * Math.atan(Math.exp(-middle)) - Math.PI / 2) * 180) / Math.PI,
			],
		},
		{
			glyph,
			name,
			type: glyph === "arrow" ? "link" : "transformer",
			rotate: glyph === "arrow" ? (angle * 180) / Math.PI : 0,
			offsetXInIconUnits,
			offsetYInIconUnits,
		},
	);
}

export type MapFormat = {
	count: (count: number) => string;
	buses: (count: number) => string;
};

// Buses at identical coordinates, drawn as one.
type Spot = {
	id: string;
	at: Position;
	names: string[];
	label: string;
	mw: number;
};

type Leg = { from: Spot; to: Spot };

type Branch = {
	name: string;
	type: "line" | "transformer" | "link";
	capacity: number;
	length: number | null;
	carrier: string | null;
	width: number;
	offset: number;
	legs: Leg[];
};

function sameSpot(a: Position, b: Position) {
	return a[0] === b[0] && a[1] === b[1];
}

type MarkerType = "generator" | "load" | "storage_unit" | "store";

type BusDetail = {
	carrier: string | null;
	vNom: number | null;
	load: number;
	mix: Map<string, number>;
};

function addMix(sum: Map<string, number>, more: Map<string, number>) {
	for (const [carrier, mw] of more)
		sum.set(carrier, (sum.get(carrier) ?? 0) + mw);
}

function portsOf(names: string[], columns: unknown[][]) {
	return names.map((name, i) => ({
		name,
		buses: columns.flatMap((column) => {
			const bus = column[i];
			return typeof bus === "string" ? [bus] : [];
		}),
	}));
}

export function drawNetwork(map: NetworkMap, format: MapFormat) {
	const spots = new Map<string, Spot>();
	const spotOf = new Map<string, Spot>();
	const details = new Map<string, BusDetail>();
	map.buses.name.forEach((name, i) => {
		const x = map.buses.x[i] ?? null;
		const y = map.buses.y[i] ?? null;
		if (!isPlausible(x, y)) return;
		details.set(name, {
			carrier: map.buses.carrier[i] ?? null,
			vNom: map.buses.v_nom[i] ?? null,
			load: 0,
			mix: new Map(),
		});
		const at: Position = [x ?? 0, y ?? 0];
		const key = at.join(",");
		const spot = spots.get(key) ?? {
			id: name,
			at,
			names: [],
			label: "",
			mw: 0,
		};
		spot.names.push(name);
		spots.set(key, spot);
		spotOf.set(name, spot);
	});
	for (const spot of spots.values())
		spot.label =
			spot.names.length > 1 ? format.buses(spot.names.length) : spot.id;
	let bounds: [Position, Position] | null = null;
	for (const { at } of spots.values()) {
		const [x, y] = at;
		if (bounds === null) {
			bounds = [
				[x, y],
				[x, y],
			];
			continue;
		}
		const [low, high]: [Position, Position] = bounds;
		bounds = [
			[Math.min(low[0], x), Math.min(low[1], y)],
			[Math.max(high[0], x), Math.max(high[1], y)],
		];
	}

	const ports = Object.keys(map.links)
		.filter((key) => /^bus[1-9]\d*$/.test(key))
		.sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
	const rows = [
		...map.lines.name.map((name, i) => ({
			name,
			type: "line" as const,
			from: map.lines.bus0[i] ?? "",
			to: [map.lines.bus1[i] ?? ""],
			capacity: map.lines.s_nom[i] ?? 0,
			length: map.lines.length[i] ?? null,
			carrier: null,
		})),
		...map.transformers.name.map((name, i) => ({
			name,
			type: "transformer" as const,
			from: map.transformers.bus0[i] ?? "",
			to: [map.transformers.bus1[i] ?? ""],
			capacity: map.transformers.s_nom[i] ?? 0,
			length: null,
			carrier: null,
		})),
		...map.links.name.map((name, i) => ({
			name,
			type: "link" as const,
			from: map.links.bus0[i] ?? "",
			to: ports.map((key) => {
				const column = map.links[key];
				const value = Array.isArray(column) ? column[i] : null;
				return typeof value === "string" ? value : "";
			}),
			capacity: map.links.p_nom[i] ?? 0,
			length: null,
			carrier: map.links.carrier[i] ?? null,
		})),
	];
	// A leg between buses at one spot is inside its marker, so it is not drawn.
	const branches: Branch[] = [];
	for (const row of rows) {
		const from = spotOf.get(row.from);
		if (from === undefined) continue;
		const legs: Leg[] = [];
		for (const end of row.to) {
			const to = spotOf.get(end);
			if (to !== undefined && !sameSpot(project(from.at), project(to.at)))
				legs.push({ from, to });
		}
		if (legs.length > 0) branches.push({ ...row, legs, width: 0, offset: 0 });
	}
	let maxCapacity = 0;
	for (const branch of branches)
		maxCapacity = Math.max(maxCapacity, branch.capacity);
	for (const branch of branches)
		branch.width =
			maxCapacity > 0
				? BRANCH_PX.min +
					(BRANCH_PX.max - BRANCH_PX.min) *
						Math.sqrt(Math.max(0, branch.capacity) / maxCapacity)
				: BRANCH_PX.min;

	const pairs = new Map<string, Branch[]>();
	for (const branch of branches) {
		const [leg] = branch.legs;
		if (branch.legs.length !== 1 || leg === undefined) continue;
		const key = [leg.from.id, leg.to.id].sort().join("\u0000");
		const group = pairs.get(key);
		if (group) group.push(branch);
		else pairs.set(key, [branch]);
	}
	for (const group of pairs.values())
		group.forEach((branch, i) => {
			const slot = (i - (group.length - 1) / 2) * PARALLEL_GAP_PX;
			const [leg] = branch.legs;
			const reversed = leg !== undefined && leg.from.id > leg.to.id;
			branch.offset = reversed && branch.type === "link" ? -slot : slot;
		});

	const carriers = new Map(
		map.carriers.name.map((name, i) => {
			const color = map.carriers.color[i] ?? null;
			return [
				name,
				{
					label: map.carriers.nice_name[i] || name,
					color:
						color &&
						!/\b(var|env)\(/i.test(color) &&
						CSS.supports("color", color)
							? color
							: null,
				},
			];
		}),
	);
	type Group = Omit<
		Marker,
		| "size"
		| "offsetXInIconUnits"
		| "offsetYInIconUnits"
		| "badgeXInEms"
		| "badgeYInEms"
		| "ringXInIconUnits"
		| "ringYInIconUnits"
		| "label"
	> & {
		scale: "power" | "demand" | "energy";
		value: number;
	};
	const groups = new Map<Spot, Map<string, Group>>();
	const members = new Map<
		string,
		{
			type: MarkerType;
			carrier: string | null;
			members: { name: string; bus: string; value: number }[];
		}
	>();
	const add = (
		type: MarkerType,
		section: {
			name: string[];
			bus: (string | null)[];
			carrier?: (string | null)[];
		},
		values: (number | null)[],
	) => {
		const glyph = type === "store" ? "storage_unit" : type;
		const scale =
			type === "load" ? "demand" : type === "store" ? "energy" : "power";
		section.bus.forEach((bus, i) => {
			if (bus === null) return;
			const spot = spotOf.get(bus);
			const detail = details.get(bus);
			if (spot === undefined || detail === undefined) return;
			const carrier = section.carrier?.[i] ?? null;
			const value = values[i] ?? 0;
			if (scale === "power") {
				spot.mw += Math.max(0, value);
				const mix = carrier ?? "";
				if (value > 0) detail.mix.set(mix, (detail.mix.get(mix) ?? 0) + value);
			}
			if (type === "load") detail.load += value;
			const key = `${glyph}:${scale}:${carrier ?? ""}`;
			const id = `${spot.id}\u0000${key}`;
			const member = { name: section.name[i] ?? "", bus, value };
			const bySpot = groups.get(spot) ?? new Map<string, Group>();
			groups.set(spot, bySpot);
			const seen = bySpot.get(key);
			if (seen) {
				seen.count += 1;
				seen.value += value;
				members.get(id)?.members.push(member);
				return;
			}
			members.set(id, { type, carrier, members: [member] });
			bySpot.set(key, {
				id,
				type,
				bus: spot.id,
				glyph,
				scale,
				value,
				count: 1,
				outline: scale === "energy",
				color: carrier === null ? null : (carriers.get(carrier)?.color ?? null),
			});
		});
	};
	const { generators, loads, storage_units, stores } = map;
	add("generator", generators, generators.p_nom);
	add("load", loads, loads.p_set);
	add("storage_unit", storage_units, storage_units.p_nom);
	add("store", stores, stores.e_nom);

	const used = new Set<string | null>();
	const capacity = new Map<string, number>();
	const tally = (names: (string | null)[], values: (number | null)[] | null) =>
		names.forEach((name, i) => {
			used.add(name);
			if (name !== null && values !== null)
				capacity.set(name, (capacity.get(name) ?? 0) + (values[i] ?? 0));
		});
	tally(map.buses.carrier, null);
	tally(stores.carrier, null);
	tally(generators.carrier, generators.p_nom);
	tally(storage_units.carrier, storage_units.p_nom);
	tally(map.links.carrier, map.links.p_nom);
	const legend = [...carriers]
		.filter(([name]) => used.has(name))
		.map(([name, carrier]) => ({ name, ...carrier }))
		.sort((a, b) => (capacity.get(b.name) ?? 0) - (capacity.get(a.name) ?? 0));

	const all = [...groups.values()].flatMap((bySpot) => [...bySpot.values()]);
	const largest = new Map<Group["scale"], number>();
	for (const group of all)
		largest.set(
			group.scale,
			Math.max(largest.get(group.scale) ?? 0, group.value),
		);
	const markers: Feature<Point, Marker>[] = [];
	for (const spot of spots.values()) {
		const sized = [...(groups.get(spot)?.values() ?? [])].map(
			({ scale, value, ...marker }) => {
				const max = largest.get(scale) ?? 0;
				const size =
					max > 0
						? MARKER_PX.min +
							(MARKER_PX.max - MARKER_PX.min) *
								Math.sqrt(Math.max(0, value) / max)
						: MARKER_PX.min;
				return { ...marker, size, label: format.count(marker.count) };
			},
		);
		const orbit =
			BUS_PX / 2.3 + Math.max(0, ...sized.map((m) => m.size)) / 2 + 7;
		const step = Math.min(0.7, (Math.PI * 1.4) / Math.max(sized.length, 1));
		sized.forEach((marker, i) => {
			const angle = -Math.PI / 2 + (i - (sized.length - 1) / 2) * step;
			const x = Math.cos(angle) * orbit;
			const y = Math.sin(angle) * orbit;
			const iconUnitsPerPixel = GLYPH_PX / marker.size;
			const corner = marker.size * 0.4;
			markers.push(
				feature(
					{ type: "Point", coordinates: spot.at },
					{
						...marker,
						offsetXInIconUnits: x * iconUnitsPerPixel,
						offsetYInIconUnits: y * iconUnitsPerPixel,
						ringXInIconUnits: (x * GLYPH_PX) / (marker.size + RING_PX * 2),
						ringYInIconUnits: (y * GLYPH_PX) / (marker.size + RING_PX * 2),
						badgeXInEms: (x + corner) / BADGE_TEXT_PX,
						badgeYInEms: (y - corner) / BADGE_TEXT_PX,
					},
				),
			);
		});
	}

	return {
		version: map.version_id,
		bounds,
		hidden: map.buses.name.length - spotOf.size,
		buses: spotOf.size,
		spots: [...spots.values()],
		spotById: new Map([...spots.values()].map((spot) => [spot.id, spot])),
		branches,
		branchOf: new Map(
			branches.map((branch) => [`${branch.type} ${branch.name}`, branch]),
		),
		markers,
		members,
		details,
		carriers,
		legend,
		ports: {
			buses: portsOf(map.buses.name, [map.buses.name]),
			lines: portsOf(map.lines.name, [map.lines.bus0, map.lines.bus1]),
			transformers: portsOf(map.transformers.name, [
				map.transformers.bus0,
				map.transformers.bus1,
			]),
			links: portsOf(map.links.name, [
				map.links.bus0,
				...ports.map((key) => {
					const column = map.links[key];
					return Array.isArray(column) ? column : [];
				}),
			]),
			generators: portsOf(generators.name, [generators.bus]),
			loads: portsOf(loads.name, [loads.bus]),
			storage_units: portsOf(storage_units.name, [storage_units.bus]),
			stores: portsOf(stores.name, [stores.bus]),
		} satisfies Record<MapType, { name: string; buses: string[] }[]>,
		counts: {
			buses: map.buses.name.length,
			lines: map.lines.name.length,
			links: map.links.name.length,
			transformers: map.transformers.name.length,
			generators: generators.name.length,
			loads: loads.name.length,
			storage_units: storage_units.name.length,
			stores: stores.name.length,
		},
		format,
	};
}

type Network = ReturnType<typeof drawNetwork>;

export function selectionOf(
	network: Network,
	layer: string,
	properties: Record<string, unknown>,
): Selection | null {
	const name = String(properties.name ?? "");
	if (layer === "buses" || layer === "bus-dots")
		return network.spotById.get(name)?.names.length === 1
			? { type: "buses", name }
			: null;
	if (layer === "markers") {
		const group = network.members.get(String(properties.id));
		const lead = group?.members.reduce((most, member) =>
			member.value > most.value ? member : most,
		);
		return group && lead ? { type: `${group.type}s`, name: lead.name } : null;
	}
	if (layer === "branch-hits")
		return {
			type: properties.type === "transformer" ? "transformers" : "lines",
			name,
		};
	if (layer === "link-hits") return { type: "links", name };
	return null;
}

export function atBuses(
	network: Network,
	type: MapType,
	buses: ReadonlySet<string>,
) {
	return new Set(
		network.ports[type]
			.filter((each) => each.buses.some((bus) => buses.has(bus)))
			.map((each) => each.name),
	);
}

export type Fade = { lit: ReadonlySet<string>; fade: number; edges: boolean };

export function selectedBuses(network: Network, selected: Selection | null) {
	if (selected === null) return new Set<string>();
	if (selected.type === "buses") return new Set([selected.name]);
	const branch = network.branchOf.get(
		`${selected.type.slice(0, -1)} ${selected.name}`,
	);
	if (branch)
		return new Set(
			branch.legs.flatMap(({ from, to }) => [...from.names, ...to.names]),
		);
	for (const group of network.members.values())
		if (`${group.type}s` === selected.type)
			for (const member of group.members)
				if (member.name === selected.name) return new Set([member.bus]);
	return new Set<string>();
}

type SpotPoint = { id: string; buses: number; mw: number };
type Gathered = { buses: number; mw: number };

export function clusterIndex(network: Network, keep: ReadonlySet<string>) {
	if (network.buses <= SMALL_NETWORK_BUSES) return null;
	// `reduce` adds into flat numbers: supercluster shares and mutates nested values.
	return new Supercluster<SpotPoint, Gathered>({
		radius: CLUSTER_RADIUS_PX,
		maxZoom: CLUSTER_MAX_ZOOM,
		map: ({ buses, mw }) => ({ buses, mw }),
		reduce: (sum, { buses, mw }) => {
			sum.buses += buses;
			sum.mw += mw;
		},
	}).load(
		network.spots
			.filter((spot) => !spot.names.some((name) => keep.has(name)))
			.map((spot) =>
				feature(
					{ type: "Point" as const, coordinates: spot.at },
					{ id: spot.id, buses: spot.names.length, mw: spot.mw },
				),
			),
	);
}

type Bubble = {
	id: number;
	drawing: number;
	buses: number;
	mw: number;
	label: string;
	size: number;
	expansion: number;
	fade: number;
};

type End = { key: string; at: Position };

let drawings = 0;

export function drawZoom(
	network: Network,
	zoom: number,
	index: ReturnType<typeof clusterIndex>,
	hidden: ReadonlySet<MapKind> = new Set(),
	selected: Selection | null = null,
	faded: Fade | null = null,
) {
	const level = Math.floor(zoom);
	const spotFade = (spot: Spot | undefined) =>
		faded === null || spot?.names.some((name) => faded.lit.has(name))
			? 1
			: faded.fade;
	const edgeFade = (spots: (Spot | undefined)[]) =>
		faded?.edges && spots.some((spot) => spotFade(spot) !== 1) ? faded.fade : 1;
	const endFade = new Map<string, number>();
	const picked = (type: string, name: string) =>
		selected?.type === type && selected.name === name;
	drawings += 1;
	const drawing = drawings;

	// 1. Bubbles, and the bubble each gathered spot is drawn in
	const gathered = new Map<string, End>();
	const bubbles: Feature<Point, Bubble>[] = [];
	for (const point of index?.getClusters([-180, -90, 180, 90], level) ?? []) {
		const { properties } = point;
		if (!("cluster" in properties) || index === null) continue;
		const at = point.geometry.coordinates as Position;
		const end = { key: `bubble ${properties.cluster_id}`, at };
		let fade = faded?.fade ?? 1;
		for (const leaf of index.getLeaves(
			properties.cluster_id,
			Number.POSITIVE_INFINITY,
		)) {
			gathered.set(leaf.properties.id, end);
			if (spotFade(network.spotById.get(leaf.properties.id)) === 1) fade = 1;
		}
		endFade.set(end.key, fade);
		bubbles.push(
			feature(
				{ type: "Point", coordinates: at },
				{
					id: properties.cluster_id,
					drawing,
					buses: properties.buses,
					mw: properties.mw,
					label: network.format.count(properties.buses),
					size: 0,
					expansion: index.getClusterExpansionZoom(properties.cluster_id),
					fade,
				},
			),
		);
	}
	let maxMw = 0;
	let maxBuses = 0;
	for (const { properties } of bubbles) {
		maxMw = Math.max(maxMw, properties.mw);
		maxBuses = Math.max(maxBuses, properties.buses);
	}
	for (const { properties } of bubbles) {
		const share =
			maxMw > 0 ? properties.mw / maxMw : properties.buses / maxBuses;
		properties.size =
			BUBBLE_PX.min + (BUBBLE_PX.max - BUBBLE_PX.min) * Math.sqrt(share);
	}

	// 2. Lone spots, in full when nothing else is within FULL_SPACING_PX on screen
	const lone = network.spots.filter((spot) => !gathered.has(spot.id));
	const scale = (512 * 2 ** level) / (2 * Math.PI);
	const pixels = (at: Position): Position => {
		const [x, y] = project(at);
		return [x * scale, y * scale];
	};
	const cellOf = ([x, y]: Position) =>
		[Math.floor(x / FULL_SPACING_PX), Math.floor(y / FULL_SPACING_PX)] as const;
	const lonePixels = lone.map((spot) => pixels(spot.at));
	const cells = new Map<string, Position[]>();
	for (const at of [
		...lonePixels,
		...bubbles.map((bubble) => pixels(bubble.geometry.coordinates)),
	]) {
		const key = cellOf(at).join(",");
		const cell = cells.get(key);
		if (cell) cell.push(at);
		else cells.set(key, [at]);
	}
	const crowded = (at: Position) => {
		const [cx, cy] = cellOf(at);
		for (let dx = -1; dx <= 1; dx += 1)
			for (let dy = -1; dy <= 1; dy += 1)
				for (const other of cells.get(`${cx + dx},${cy + dy}`) ?? [])
					if (
						other !== at &&
						Math.hypot(other[0] - at[0], other[1] - at[1]) < FULL_SPACING_PX
					)
						return true;
		return false;
	};
	const keep = selectedBuses(network, selected);
	const full = new Set(
		lone
			.filter(
				(spot, i) =>
					index === null ||
					spot.names.some((name) => keep.has(name)) ||
					!crowded(lonePixels[i] ?? [0, 0]),
			)
			.map((spot) => spot.id),
	);

	// 3. Branches between lone spots as themselves; the rest merged between their ends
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
			width: number;
			offsetInPixels: number;
			selected: boolean;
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
			fade: number;
		}
	>[] = [];
	const symbols: Feature<Point, BranchSymbol & { fade: number }>[] = [];
	type Tally = Record<
		"lines" | "transformers" | "links",
		{ count: number; capacity: number }
	>;
	const merged = new Map<
		string,
		{ ends: [End, End]; branches: Set<string>; capacity: number; by: Tally }
	>();
	for (const branch of network.branches) {
		const off = hidden.has(`${branch.type}s`);
		const real: Leg[] = [];
		for (const leg of branch.legs) {
			if (!gathered.has(leg.from.id) && !gathered.has(leg.to.id)) {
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
			fade,
		};
		const withFade = (symbol: Feature<Point, BranchSymbol>) => ({
			...symbol,
			properties: { ...symbol.properties, fade },
		});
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
					withFade(
						branchSymbol(
							"arrow",
							branch.name,
							leg.from.at,
							leg.to.at,
							branch.offset,
						),
					),
				);
			continue;
		}
		const ends: [Position, Position] =
			first.from.id > first.to.id
				? [first.to.at, first.from.at]
				: [first.from.at, first.to.at];
		lines.push(
			feature(
				{ type: "LineString", coordinates: ends },
				{ ...properties, type: branch.type },
			),
		);
		if (
			branch.type === "transformer" &&
			full.has(first.from.id) &&
			full.has(first.to.id)
		)
			symbols.push(
				withFade(
					branchSymbol("transformer", branch.name, ...ends, branch.offset),
				),
			);
	}

	let maxMerged = 0;
	for (const { capacity } of merged.values())
		maxMerged = Math.max(maxMerged, capacity);
	const mergedLines = [...merged.values()].flatMap(({ ends, by }) => {
		const capacity =
			by.lines.capacity + by.transformers.capacity + by.links.capacity;
		if (by.lines.count + by.transformers.count + by.links.count === 0)
			return [];
		return feature(
			{ type: "LineString" as const, coordinates: [ends[0].at, ends[1].at] },
			{
				drawing,
				lines: by.lines.count,
				lineCapacity: by.lines.capacity,
				transformers: by.transformers.count,
				transformerCapacity: by.transformers.capacity,
				links: by.links.count,
				linkCapacity: by.links.capacity,
				fade:
					faded?.edges &&
					(endFade.get(ends[0].key) !== 1 || endFade.get(ends[1].key) !== 1)
						? faded.fade
						: 1,
				width:
					maxMerged > 0
						? MERGED_PX.min +
							(MERGED_PX.max - MERGED_PX.min) * Math.sqrt(capacity / maxMerged)
						: MERGED_PX.min,
			},
		);
	});

	return {
		drawing,
		bubbles: collection(hidden.has("buses") ? [] : bubbles),
		buses: {
			version: network.version,
			...collection(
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
							fade: spotFade(spot),
						},
					),
				),
			),
		},
		branches: collection(lines),
		links: collection(links),
		symbols: collection(symbols),
		merged: collection(mergedLines),
		markers: collection(
			network.markers
				.filter(
					({ properties }) =>
						full.has(properties.bus) && !hidden.has(`${properties.type}s`),
				)
				.map((marker) => ({
					...marker,
					properties: {
						...marker.properties,
						fade:
							faded === null ||
							network.members
								.get(marker.properties.id)
								?.members.some(({ bus }) => faded.lit.has(bus))
								? 1
								: faded.fade,
						selected:
							network.members
								.get(marker.properties.id)
								?.members.some(({ name }) =>
									picked(`${marker.properties.type}s`, name),
								) ?? false,
					},
				})),
		),
	};
}

export function bubbleMix(
	network: Network,
	index: ReturnType<typeof clusterIndex>,
	id: number,
) {
	const mix = new Map<string, number>();
	for (const leaf of index?.getLeaves(id, Number.POSITIVE_INFINITY) ?? [])
		for (const name of network.spotById.get(leaf.properties.id)?.names ?? []) {
			const detail = network.details.get(name);
			if (detail) addMix(mix, detail.mix);
		}
	return mix;
}

export function holds(
	network: Network,
	drawn: ReturnType<typeof drawZoom>,
	layer: string,
	properties: Record<string, unknown>,
) {
	const name = String(properties.name ?? "");
	if (layer === "buses" || layer === "bus-dots")
		return properties.shown !== false && network.spotById.has(name);
	if (layer === "markers") return network.members.has(String(properties.id));
	if (layer === "branch-hits")
		return network.branchOf.has(`${properties.type} ${name}`);
	if (layer === "link-hits") return network.branchOf.has(`link ${name}`);
	if (layer === "bubbles" || layer === "merged-hits")
		return properties.drawing === drawn.drawing;
	return true;
}

export function drawGlyph(id: string) {
	const [glyph = "", color = "", mode, halo = ""] = id.split("|");
	const d = MAP_GLYPHS[glyph] ?? GLYPHS.get(glyph)?.d;
	if (d === undefined) return null;
	const ratio = 2;
	const box = GLYPH_PX + 6;
	const canvas = document.createElement("canvas");
	canvas.width = box * ratio;
	canvas.height = box * ratio;
	const context = canvas.getContext("2d");
	if (context === null) return null;
	context.scale(ratio, ratio);
	context.translate(3, 3);
	context.scale(GLYPH_PX / 12, GLYPH_PX / 12);
	const path = new Path2D(d);
	context.lineJoin = "round";
	if (mode === "outline") {
		context.lineWidth = 2.6;
		context.strokeStyle = halo;
		context.stroke(path);
		context.lineWidth = 1.3;
		context.strokeStyle = color;
		context.stroke(path);
	} else {
		context.lineWidth = 1.4;
		context.strokeStyle = halo;
		context.stroke(path);
		context.fillStyle = color;
		context.fill(path);
	}
	return {
		image: context.getImageData(0, 0, canvas.width, canvas.height),
		pixelRatio: ratio,
	};
}

const LAND_COVER = new Set(["park", "landcover", "landuse"]);

export function quietBasemap(
	style: StyleSpecification,
	ink: (typeof BASEMAP_INK)[keyof typeof BASEMAP_INK],
): StyleSpecification {
	return {
		...style,
		layers: style.layers.flatMap((layer): LayerSpecification[] => {
			const from = "source-layer" in layer ? layer["source-layer"] : undefined;
			if (layer.type === "background")
				return [
					{ ...layer, paint: { ...layer.paint, "background-color": ink.land } },
				];
			if (layer.type === "fill" && from === "water")
				return [
					{ ...layer, paint: { ...layer.paint, "fill-color": ink.water } },
				];
			if (layer.type === "line" && from === "waterway")
				return [
					{ ...layer, paint: { ...layer.paint, "line-color": ink.water } },
				];
			if (layer.type === "fill" && LAND_COVER.has(from ?? "")) return [];
			if (layer.type === "line" && from === "transportation")
				return [
					{
						...layer,
						minzoom: Math.max(layer.minzoom ?? 0, BASEMAP_DETAIL_MIN_ZOOM),
					},
				];
			if (layer.type !== "symbol") return [layer];
			const label = BASEMAP_LABELS[layer.id];
			if (label === undefined) return [];
			return [
				{
					...layer,
					...(label === "city" && {
						minzoom: Math.max(layer.minzoom ?? 0, BASEMAP_DETAIL_MIN_ZOOM),
					}),
					layout: {
						...layer.layout,
						"text-field": [
							"coalesce",
							["get", "name_en"],
							["get", "name:latin"],
							["get", "name"],
						],
						"text-font": ["Noto Sans Regular"],
						...(label === "country"
							? {
									"text-transform": "uppercase",
									"text-letter-spacing": 0.08,
									"text-size": 11,
								}
							: { "text-transform": "none", "text-size": 12 }),
					},
					paint: {
						...layer.paint,
						"text-color": label === "country" ? ink.country : ink.city,
						"text-halo-color": ink.halo,
						"text-halo-width": 1,
						"text-halo-blur": 0,
					},
				},
			];
		}),
	};
}
