import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkMapQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import type {
	LayerSpecification,
	StyleSpecification,
} from "@vis.gl/react-maplibre";
import {
	ARROW_PX,
	BADGE_PX,
	BADGE_TEXT_PX,
	BASEMAP_DETAIL_MIN_ZOOM,
	type BASEMAP_INK,
	BASEMAP_LABELS,
	BRANCH_PX,
	BUS_PX,
	GLYPH_HALO,
	GLYPH_PX,
	MAP_FONT_BOLD,
	MAP_FONT_BOLD_FACES,
	MAP_GLYPHS,
	MARKER_PX,
	PARALLEL_GAP_PX,
	TRANSFORMER_PX,
} from "@/features/map/constants";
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

type Group = {
	bus: string;
	glyph: string;
	color: string | null;
	outline: boolean;
	count: number;
	scale: "power" | "demand" | "energy";
	value: number;
};

type Marker = Omit<Group, "scale" | "value"> & {
	label: string;
	size: number;
	offsetXInIconUnits: number;
	offsetYInIconUnits: number;
	badgeXInEms: number;
	badgeYInEms: number;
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
			rotate: glyph === "arrow" ? (angle * 180) / Math.PI : 0,
			offsetXInIconUnits,
			offsetYInIconUnits,
		},
	);
}

function sameSpot(a: Position, b: Position) {
	return a[0] === b[0] && a[1] === b[1];
}

export function drawNetwork(
	map: NetworkMap,
	formatCount: (count: number) => string,
) {
	const at = new Map<string, Position>();
	map.buses.name.forEach((name, i) => {
		const x = map.buses.x[i] ?? null;
		const y = map.buses.y[i] ?? null;
		if (isPlausible(x, y)) at.set(name, [x ?? 0, y ?? 0]);
	});
	let bounds: [Position, Position] | null = null;
	for (const [x, y] of at.values()) {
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

	type Branch = {
		name: string;
		type: "line" | "transformer" | "link";
		from: string;
		to: string[];
		capacity: number;
	};
	const ports = Object.keys(map.links)
		.filter((key) => /^bus[1-9]\d*$/.test(key))
		.sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
	const branches: Branch[] = [
		...map.lines.name.map((name, i) => ({
			name,
			type: "line" as const,
			from: map.lines.bus0[i] ?? "",
			to: [map.lines.bus1[i] ?? ""],
			capacity: map.lines.s_nom[i] ?? 0,
		})),
		...map.transformers.name.map((name, i) => ({
			name,
			type: "transformer" as const,
			from: map.transformers.bus0[i] ?? "",
			to: [map.transformers.bus1[i] ?? ""],
			capacity: map.transformers.s_nom[i] ?? 0,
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
		})),
	];
	type Leg = { branch: Branch; end: string; from: Position; to: Position };
	const legsOf = branches.map((branch) => {
		const from = at.get(branch.from);
		const legs: Leg[] = [];
		if (from === undefined) return legs;
		for (const end of branch.to) {
			const to = at.get(end);
			if (to === undefined) continue;
			if (sameSpot(project(from), project(to))) continue;
			legs.push({ branch, end, from, to });
		}
		return legs;
	});
	let maxCapacity = 0;
	for (const [leg] of legsOf)
		if (leg) maxCapacity = Math.max(maxCapacity, leg.branch.capacity);
	const width = (capacity: number) =>
		maxCapacity > 0
			? BRANCH_PX.min +
				(BRANCH_PX.max - BRANCH_PX.min) *
					Math.sqrt(Math.max(0, capacity) / maxCapacity)
			: BRANCH_PX.min;

	const pairs = new Map<string, Leg[]>();
	for (const legs of legsOf) {
		const [leg] = legs;
		if (legs.length !== 1 || leg === undefined) continue;
		const key = [leg.branch.from, leg.end].sort().join("\u0000");
		const group = pairs.get(key);
		if (group) group.push(leg);
		else pairs.set(key, [leg]);
	}
	const offsets = new Map<Leg, number>();
	for (const group of pairs.values())
		group.forEach((leg, i) => {
			const slot = (i - (group.length - 1) / 2) * PARALLEL_GAP_PX;
			const reversed = leg.branch.from > leg.end;
			offsets.set(leg, reversed && leg.branch.type === "link" ? -slot : slot);
		});

	const lines: Feature<
		LineString,
		{
			name: string;
			type: "line" | "transformer";
			width: number;
			offsetInPixels: number;
		}
	>[] = [];
	const links: Feature<
		LineString | MultiLineString,
		{ name: string; width: number; offsetInPixels: number }
	>[] = [];
	const symbols: Feature<Point, BranchSymbol>[] = [];
	for (const legs of legsOf) {
		const [first] = legs;
		if (first === undefined) continue;
		const { branch } = first;
		const properties = {
			name: branch.name,
			width: width(branch.capacity),
			offsetInPixels: offsets.get(first) ?? 0,
		};
		if (branch.type === "link") {
			links.push(
				feature(
					legs.length === 1
						? { type: "LineString", coordinates: [first.from, first.to] }
						: {
								type: "MultiLineString",
								coordinates: legs.map(({ from, to }) => [from, to]),
							},
					properties,
				),
			);
			for (const leg of legs)
				symbols.push(
					branchSymbol("arrow", leg.from, leg.to, offsets.get(leg) ?? 0),
				);
			continue;
		}
		const ends: [Position, Position] =
			branch.from > first.end ? [first.to, first.from] : [first.from, first.to];
		lines.push(
			feature(
				{ type: "LineString", coordinates: ends },
				{ ...properties, type: branch.type },
			),
		);
		if (branch.type === "transformer")
			symbols.push(
				branchSymbol("transformer", ...ends, properties.offsetInPixels),
			);
	}

	const colors = new Map(
		map.carriers.name.map((name, i) => {
			const color = map.carriers.color[i] ?? null;
			return [name, color && CSS.supports("color", color) ? color : null];
		}),
	);
	const groups = new Map<string, Map<string, Group>>();
	const add = (
		buses: (string | null)[],
		glyph: string,
		scale: Group["scale"],
		values: (number | null)[],
		carriers: (string | null)[] | null,
	) => {
		buses.forEach((bus, i) => {
			if (bus === null || !at.has(bus)) return;
			const carrier = carriers?.[i] ?? null;
			const key = `${glyph}:${scale}:${carrier ?? ""}`;
			const byBus = groups.get(bus) ?? new Map<string, Group>();
			groups.set(bus, byBus);
			const seen = byBus.get(key);
			const value = values[i] ?? 0;
			if (seen) {
				seen.count += 1;
				seen.value += value;
				return;
			}
			byBus.set(key, {
				bus,
				glyph,
				scale,
				value,
				count: 1,
				outline: scale === "energy",
				color: carrier === null ? null : (colors.get(carrier) ?? null),
			});
		});
	};
	const { generators, loads, storage_units, stores } = map;
	add(
		generators.bus,
		"generator",
		"power",
		generators.p_nom,
		generators.carrier,
	);
	add(loads.bus, "load", "demand", loads.p_set, null);
	add(
		storage_units.bus,
		"storage_unit",
		"power",
		storage_units.p_nom,
		storage_units.carrier,
	);
	add(stores.bus, "storage_unit", "energy", stores.e_nom, stores.carrier);

	const all = [...groups.values()].flatMap((byBus) => [...byBus.values()]);
	const largest = new Map<Group["scale"], number>();
	for (const group of all)
		largest.set(
			group.scale,
			Math.max(largest.get(group.scale) ?? 0, group.value),
		);
	const markers: Feature<Point, Marker>[] = [];
	for (const [name, spot] of at) {
		const sized = [...(groups.get(name)?.values() ?? [])].map(
			({ scale, value, ...marker }) => {
				const max = largest.get(scale) ?? 0;
				const size =
					max > 0
						? MARKER_PX.min +
							(MARKER_PX.max - MARKER_PX.min) *
								Math.sqrt(Math.max(0, value) / max)
						: MARKER_PX.min;
				return { ...marker, size, label: formatCount(marker.count) };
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
					{ type: "Point", coordinates: spot },
					{
						...marker,
						offsetXInIconUnits: x * iconUnitsPerPixel,
						offsetYInIconUnits: y * iconUnitsPerPixel,
						badgeXInEms: (x + corner) / BADGE_TEXT_PX,
						badgeYInEms: (y - corner) / BADGE_TEXT_PX,
					},
				),
			);
		});
	}

	return {
		bounds,
		hidden: map.buses.name.length - at.size,
		buses: collection(
			[...at].map(([name, coordinates]) =>
				feature({ type: "Point" as const, coordinates }, { name }),
			),
		),
		branches: collection(lines),
		links: collection(links),
		symbols: collection(symbols),
		markers: collection(markers),
	};
}

export function haloFor(pixel: Uint8ClampedArray) {
	const [r = 0, g = 0, b = 0] = [...pixel.subarray(0, 3)].map((channel) => {
		const c = channel / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	return luminance > GLYPH_HALO.switchAt ? GLYPH_HALO.dark : GLYPH_HALO.light;
}

export function drawGlyph(id: string) {
	const [glyph = "", color = "", mode] = id.split("|");
	const d = MAP_GLYPHS[glyph] ?? GLYPHS.get(glyph)?.d;
	if (d === undefined) return null;
	const ratio = 2;
	const box = GLYPH_PX + 6;
	const canvas = document.createElement("canvas");
	canvas.width = box * ratio;
	canvas.height = box * ratio;
	const context = canvas.getContext("2d");
	if (context === null) return null;
	context.fillStyle = color;
	context.fillRect(0, 0, 1, 1);
	const halo = haloFor(context.getImageData(0, 0, 1, 1).data);
	context.clearRect(0, 0, 1, 1);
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

// The 2 px between the end caps stretch, so icon-text-fit widens the disc into a pill.
export function drawBadge(color: string) {
	const ratio = 2;
	const width = BADGE_PX + 2;
	const canvas = document.createElement("canvas");
	canvas.width = width * ratio;
	canvas.height = BADGE_PX * ratio;
	const context = canvas.getContext("2d");
	if (context === null) return null;
	context.scale(ratio, ratio);
	context.fillStyle = color;
	context.beginPath();
	context.roundRect(0, 0, width, BADGE_PX, BADGE_PX / 2);
	context.fill();
	const middle = (BADGE_PX / 2) * ratio;
	return {
		image: context.getImageData(0, 0, canvas.width, canvas.height),
		pixelRatio: ratio,
		stretchX: [[middle, middle + 2 * ratio]] as [number, number][],
		content: [0, 0, canvas.width, canvas.height] as [
			number,
			number,
			number,
			number,
		],
	};
}

const LAND_COVER = new Set(["park", "landcover", "landuse"]);

export function quietBasemap(
	style: StyleSpecification,
	ink: (typeof BASEMAP_INK)[keyof typeof BASEMAP_INK],
): StyleSpecification {
	return {
		...style,
		"font-faces": {
			...style["font-faces"],
			[MAP_FONT_BOLD]: MAP_FONT_BOLD_FACES,
		},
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
