import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkMapQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	ARROW_PX,
	BADGE_TEXT_PX,
	BRANCH_PX,
	BUS_PX,
	GLYPH_PX,
	MAP_TYPES,
	MARKER_PX,
	type MapKind,
	type MapType,
	PARALLEL_GAP_PX,
	RING_PX,
	TRANSFORMER_PX,
} from "@/features/map/constants";
import type { DraftMap } from "@/features/map/draft-map";
import {
	type Feature,
	feature,
	type LineString,
	type MultiLineString,
	type Point,
	type Position,
} from "@/features/map/geojson";
import type { Selection } from "@/features/map/selection";

export type Group = {
	id: string;
	type: MarkerType;
	bus: string;
	glyph: string;
	color: string | null;
	outline: boolean;
	scale: "power" | "demand" | "energy";
};

type Marker = Omit<Group, "scale"> & {
	count: number;
	label: string;
	size: number;
	offsetXInIconUnits: number;
	offsetYInIconUnits: number;
	badgeXInEms: number;
	badgeYInEms: number;
	badgeCornerInEms: number;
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

export type BranchSymbol = {
	glyph: string;
	name: string;
	type: "link" | "transformer";
	rotate: number;
	offsetXInIconUnits: number;
	offsetYInIconUnits: number;
	fade: number;
};

const MAX_LATITUDE = 85.051129;

export function project([lon, lat]: Position): Position {
	const bounded = Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat));
	return [
		(lon * Math.PI) / 180,
		-Math.log(Math.tan(Math.PI / 4 + (bounded * Math.PI) / 360)),
	];
}

export function branchSymbol(
	glyph: "arrow" | "transformer",
	name: string,
	from: Position,
	to: Position,
	offsetInPixels: number,
	fade: number,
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
			fade,
		},
	);
}

export type MapFormat = {
	count: (count: number) => string;
	buses: (count: number) => string;
};

export type Spot = {
	id: string;
	at: Position;
	names: string[];
	label: string;
	mw: number;
};

export type Leg = { from: Spot; to: Spot };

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

/** A line or transformer's ends in the order its offset is measured from. */
export function lineEnds({ from, to }: Leg): [Position, Position] {
	return from.id > to.id ? [to.at, from.at] : [from.at, to.at];
}

/** Whether the canvas draws a mark: a marked bus, branch or grouped component it shows. */
export function drawsMarks(network: Network, hidden: ReadonlySet<MapKind>) {
	const { marked } = network;
	const shown = (type: MapType) => !hidden.has(type);
	return (
		(shown("buses") &&
			[...marked.buses].some((name) => network.details.has(name))) ||
		network.branches.some(
			(branch) =>
				shown(`${branch.type}s`) && marked[`${branch.type}s`].has(branch.name),
		) ||
		[...network.members.values()].some(
			(group) =>
				shown(`${group.type}s`) &&
				group.members.some(({ name }) => marked[`${group.type}s`].has(name)),
		)
	);
}

export function drawsGhosts(network: Network, hidden: ReadonlySet<MapKind>) {
	const { ghosts } = network;
	return (
		(!hidden.has("buses") && ghosts.buses.length > 0) ||
		[...ghosts.branches, ...ghosts.markers].some(
			({ properties }) => !hidden.has(`${properties.type}s`),
		)
	);
}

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

export type Ghosts = {
	buses: Feature<Point, { name: string }>[];
	branches: Feature<
		LineString | MultiLineString,
		{
			name: string;
			type: Branch["type"];
			width: number;
			offsetInPixels: number;
		}
	>[];
	markers: Feature<Point, Marker>[];
	/** The saved map's spots, whose layout decides where a ghost marker draws. */
	spots: readonly Spot[];
};

const NO_GHOSTS: Ghosts = { buses: [], branches: [], markers: [], spots: [] };

function byType<T>(of: (type: MapType) => T) {
	const each = {} as Record<MapType, T>;
	for (const type of MAP_TYPES) each[type] = of(type);
	return each;
}

const NO_MARKS = byType((): ReadonlySet<string> => new Set());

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

	const ports = Object.keys(map.links.ports).sort(
		(a, b) => Number(a.slice(3)) - Number(b.slice(3)),
	);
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
			to: [
				map.links.bus1[i] ?? "",
				...ports.map((key) => map.links.ports[key]?.[i] ?? ""),
			],
			capacity: map.links.p_nom[i] ?? 0,
			length: null,
			carrier: map.links.carrier[i] ?? null,
		})),
	];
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

	const capacity = new Map<string, number>();
	const tally = (names: (string | null)[], values: (number | null)[] | null) =>
		names.forEach((name, i) => {
			if (name)
				capacity.set(name, (capacity.get(name) ?? 0) + (values?.[i] ?? 0));
		});
	tally(map.buses.carrier, null);
	tally(stores.carrier, null);
	tally(generators.carrier, generators.p_nom);
	tally(storage_units.carrier, storage_units.p_nom);
	tally(map.links.carrier, map.links.p_nom);
	const legend = [...capacity.keys()]
		.map((name) => ({
			name,
			...(carriers.get(name) ?? { label: name, color: null }),
		}))
		.sort((a, b) => (capacity.get(b.name) ?? 0) - (capacity.get(a.name) ?? 0));

	const held = (id: string) => members.get(id)?.members ?? [];
	const heldValue = (id: string) =>
		held(id).reduce((sum, member) => sum + member.value, 0);
	const all = [...groups.values()].flatMap((bySpot) => [...bySpot.values()]);
	const largest = new Map<Group["scale"], number>();
	for (const group of all)
		largest.set(
			group.scale,
			Math.max(largest.get(group.scale) ?? 0, heldValue(group.id)),
		);
	const markers: Feature<Point, Marker>[] = [];
	for (const spot of spots.values()) {
		const sized = [...(groups.get(spot)?.values() ?? [])].map(
			({ scale, ...marker }) => {
				const max = largest.get(scale) ?? 0;
				const size =
					max > 0
						? MARKER_PX.min +
							(MARKER_PX.max - MARKER_PX.min) *
								Math.sqrt(Math.max(0, heldValue(marker.id)) / max)
						: MARKER_PX.min;
				const count = held(marker.id).length;
				return { ...marker, count, size, label: format.count(count) };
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
						badgeXInEms: x / BADGE_TEXT_PX,
						badgeYInEms: y / BADGE_TEXT_PX,
						badgeCornerInEms: corner / BADGE_TEXT_PX,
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
		endsOf: new Map(
			rows.map((row) => [`${row.type} ${row.name}`, [row.from, ...row.to]]),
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
				map.links.bus1,
				...ports.map((key) => map.links.ports[key] ?? []),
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
		marked: NO_MARKS,
		ghosts: NO_GHOSTS,
	};
}

export type Network = ReturnType<typeof drawNetwork>;

const BRANCH_KIND: Partial<Record<MapType, Branch["type"]>> = {
	lines: "line",
	transformers: "transformer",
	links: "link",
};

/**
 * Ghosts stay out of `spots`, `ports` and `members`, so nothing groups, counts, flies to
 * or picks them, but the bounds count them.
 */
export function drawDraft(
	network: Network,
	saved: Network,
	draft: Pick<DraftMap, "changes" | "removed">,
): Network {
	const marked = byType(
		(type): ReadonlySet<string> => new Set(draft.changes[type].keys()),
	);
	const removed = byType(
		(type): ReadonlySet<string> => new Set(draft.removed[type]),
	);
	const buses = removed.buses;
	const ghosts: Ghosts = {
		buses: saved.spots.flatMap((spot) => {
			const name = spot.names.find((each) => buses.has(each));
			return name === undefined
				? []
				: feature({ type: "Point" as const, coordinates: spot.at }, { name });
		}),
		branches: (["lines", "transformers", "links"] as const).flatMap((type) =>
			draft.removed[type].flatMap((name) => {
				const branch = saved.branchOf.get(`${BRANCH_KIND[type] ?? ""} ${name}`);
				if (branch === undefined) return [];
				const legs = branch.legs.map((leg) =>
					branch.type === "link" ? [leg.from.at, leg.to.at] : lineEnds(leg),
				);
				const [leg] = legs;
				return feature(
					legs.length === 1 && leg !== undefined
						? { type: "LineString" as const, coordinates: leg }
						: { type: "MultiLineString" as const, coordinates: legs },
					{
						name,
						type: branch.type,
						width: branch.width,
						offsetInPixels: branch.offset,
					},
				);
			}),
		),
		markers: saved.markers.filter(({ properties }) => {
			const gone = removed[`${properties.type}s`];
			return (
				saved.members
					.get(properties.id)
					?.members.some(({ name }) => gone.has(name)) ?? false
			);
		}),
		spots: saved.spots,
	};
	let bounds = network.bounds;
	const reach = ([x, y]: Position) => {
		bounds =
			bounds === null
				? [
						[x, y],
						[x, y],
					]
				: [
						[Math.min(bounds[0][0], x), Math.min(bounds[0][1], y)],
						[Math.max(bounds[1][0], x), Math.max(bounds[1][1], y)],
					];
	};
	for (const each of [...ghosts.buses, ...ghosts.markers])
		reach(each.geometry.coordinates);
	for (const { geometry } of ghosts.branches)
		for (const at of geometry.type === "LineString"
			? geometry.coordinates
			: geometry.coordinates.flat())
			reach(at);
	return { ...network, bounds, marked, ghosts };
}

/**
 * Whether the canvas has a place to fly to for the component: its plotted bus, or, for a
 * branch, a plotted first end and another plotted end, even at the same spot.
 */
export function hasPlace(
	network: Network,
	type: MapType,
	{ name, buses }: { name: string; buses: readonly string[] },
) {
	const plotted = (bus: string) => network.details.has(bus);
	const kind = BRANCH_KIND[type];
	if (kind === undefined) return buses.some(plotted);
	const [from = "", ...to] = network.endsOf.get(`${kind} ${name}`) ?? [];
	return plotted(from) && to.some(plotted);
}

export function selectionOf(
	network: Network,
	layer: string,
	properties: Record<string, unknown>,
	lit: ReadonlySet<string> | null = null,
): Selection | null {
	const name = String(properties.name ?? "");
	if (layer === "buses" || layer === "bus-dots")
		return network.spotById.get(name)?.names.length === 1
			? { type: "buses", name }
			: null;
	if (layer === "markers") {
		const group = network.members.get(String(properties.id));
		const at = group?.members.filter(({ bus }) => lit?.has(bus));
		const lead = (at?.length ? at : group?.members)?.reduce((most, member) =>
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

/**
 * The names of the components of `type` with any port at one of `buses`.
 * @example
 * atBuses(network, "links", new Set(["C"])); // Set { "fan" }, a link whose bus2 is C
 */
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

export function selectedBuses(network: Network, selected: Selection | null) {
	if (selected === null) return new Set<string>();
	if (selected.type === "buses") return new Set([selected.name]);
	const ends = network.endsOf.get(
		`${selected.type.slice(0, -1)} ${selected.name}`,
	);
	if (ends) return new Set(ends.filter((bus) => bus !== ""));
	for (const group of network.members.values())
		if (`${group.type}s` === selected.type)
			for (const member of group.members)
				if (member.name === selected.name) return new Set([member.bus]);
	return new Set<string>();
}
