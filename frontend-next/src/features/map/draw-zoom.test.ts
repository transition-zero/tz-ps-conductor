import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";
import { describe, expect, test } from "vitest";
import {
	CLUSTER_MAX_ZOOM,
	FIT_MAX_ZOOM,
	MAX_ZOOM,
} from "@/features/map/constants";
import { clusterIndex, drawZoom, holds } from "@/features/map/draw-zoom";
import { drawNetwork } from "@/features/map/network";
import { networkMap } from "@/test/network-map";

const FORMAT = {
	count: (count: number) => String(count),
	buses: (count: number) => `${count} buses`,
};

function draw(map: NetworkMap, format = FORMAT) {
	return drawZoom(drawNetwork(map, format), MAX_ZOOM, null);
}

const FOUR_BUSES = [
	{ name: "a", x: 1, y: 50 },
	{ name: "b", x: 2, y: 51 },
	{ name: "c", x: 3, y: 52 },
	{ name: "unset", x: null, y: null },
];

const NONE = new Set<string>();

function grid(
	prefix: string,
	count: number,
	step: number,
	[x, y]: [number, number] = [6, 47.5],
) {
	return Array.from({ length: count }, (_, i) => ({
		name: `${prefix}${String(i).padStart(3, "0")}`,
		x: x + (i % 10) * step,
		y: y + Math.floor(i / 10) * step,
	}));
}

function drawAt(
	map: NetworkMap,
	zoom: number,
	keep: ReadonlySet<string> = NONE,
) {
	const network = drawNetwork(map, FORMAT);
	return drawZoom(network, zoom, clusterIndex(network, keep));
}

const busNames = (drawn: ReturnType<typeof drawAt>) =>
	drawn.buses.features.map((f) => f.properties.name);

const busCount = (drawn: ReturnType<typeof drawAt>) =>
	[...drawn.buses.features, ...drawn.bubbles.features].reduce(
		(sum, f) => sum + f.properties.buses,
		0,
	);

describe("clustering", () => {
	test("a small network gathers buses within 52 px of each other, as a large one does", () => {
		// Arrange
		const small = networkMap({ buses: grid("b", 5, 0.001) });

		// Act
		const drawn = drawAt(small, 0);

		// Assert
		expect(drawn.bubbles.features).toHaveLength(1);
		expect(drawn.bubbles.features[0]?.properties.buses).toBe(5);
		expect(drawn.buses.features).toEqual([]);
	});

	test("a compact city network opens as one bubble at the fitted zoom", () => {
		// Arrange
		const berlin = networkMap({
			buses: [
				{ name: "Mitte", x: 13.4, y: 52.52 },
				{ name: "Friedrichshain", x: 13.45, y: 52.52 },
				{ name: "Wedding", x: 13.4, y: 52.55 },
				{ name: "Weissensee", x: 13.48, y: 52.56 },
			],
		});

		// Act
		const drawn = drawAt(berlin, FIT_MAX_ZOOM);

		// Assert
		expect(drawn.bubbles.features.map((f) => f.properties.buses)).toEqual([4]);
		expect(drawn.buses.features).toEqual([]);
	});

	test("a five-bus UK network does not cluster at country zoom, and draws every bus in full", () => {
		// Arrange
		const uk = networkMap({
			buses: [
				{ name: "London", x: -0.13, y: 51.51 },
				{ name: "Birmingham", x: -1.9, y: 52.48 },
				{ name: "Manchester", x: -2.24, y: 53.48 },
				{ name: "Glasgow", x: -4.25, y: 55.86 },
				{ name: "Cardiff", x: -3.18, y: 51.48 },
			],
		});

		// Act
		const drawn = drawAt(uk, 5);

		// Assert
		expect(drawn.bubbles.features).toEqual([]);
		expect(drawn.buses.features).toHaveLength(5);
		expect(drawn.buses.features.every((f) => f.properties.full)).toBe(true);
	});

	test("gathers buses by their distance on screen at the current zoom", () => {
		// Arrange
		const wide = networkMap({ buses: grid("b", 100, 1) });
		const tight = networkMap({ buses: grid("b", 100, 0.5) });

		// Act
		const [wide5, wide6, tight6, tight7] = [
			drawAt(wide, 5),
			drawAt(wide, 6),
			drawAt(tight, 6),
			drawAt(tight, 7),
		];

		// Assert
		expect(wide5.bubbles.features).not.toEqual([]);
		expect(wide6.bubbles.features).toEqual([]);
		expect(busNames(wide6)).toHaveLength(100);
		expect(tight6.bubbles.features).not.toEqual([]);
		expect(tight7.bubbles.features).toEqual([]);
	});

	test("stops gathering buses past one fixed zoom", () => {
		// Arrange
		const map = networkMap({ buses: grid("b", 100, 0.0001) });

		// Act
		const last = drawAt(map, CLUSTER_MAX_ZOOM);
		const past = drawAt(map, CLUSTER_MAX_ZOOM + 1);

		// Assert
		expect(last.bubbles.features).toHaveLength(1);
		expect(past.bubbles.features).toEqual([]);
	});

	test("gathers buses on the world's edges too, and accounts for every bus at every zoom", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("b", 64, 1),
				{ name: "east", x: 180, y: 10 },
				{ name: "east2", x: 179.999, y: 10 },
				{ name: "west", x: -180, y: -10 },
				{ name: "west2", x: -179.999, y: -10 },
				{ name: "north", x: 30, y: 90 },
				{ name: "south", x: -30, y: -90 },
			],
		});

		// Act
		const country = drawAt(map, 3);
		const byZoom = Array.from({ length: MAX_ZOOM + 1 }, (_, zoom) =>
			drawAt(map, zoom),
		);

		// Assert
		expect(busNames(country)).not.toEqual(expect.arrayContaining(["east"]));
		expect(busNames(country)).not.toEqual(expect.arrayContaining(["west"]));
		for (const drawn of byZoom) expect(busCount(drawn)).toBe(70);
	});

	test("a bubble counts its buses, sized 22 to 64 px by the square root of its share of the largest installed MW", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
			],
			generators: [
				{ name: "g1", bus: "w000", p_nom: 300 },
				{ name: "g2", bus: "e000", p_nom: 100 },
			],
			storage_units: [{ name: "s1", bus: "w001", p_nom: 100 }],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		const network = drawNetwork(map, FORMAT);
		const index = clusterIndex(network, NONE);
		for (const { properties } of drawn.bubbles.features)
			expect(properties.expansion).toBe(
				index?.getClusterExpansionZoom(properties.id),
			);
		expect(
			drawn.bubbles.features
				.map((f) => f.properties)
				.sort((a, b) => b.size - a.size),
		).toEqual([
			expect.objectContaining({ buses: 40, label: "40", size: 64 }),
			expect.objectContaining({ buses: 40, label: "40", size: 43 }),
		]);
	});

	test("a bubble without installed MW is sized by its share of the buses", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 10, 0.001, [12, 50]),
				...grid("n", 10, 0.001, [12, 55]),
				...grid("s", 10, 0.001, [12, 45]),
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.bubbles.features.map((f) => f.properties.size).sort()).toEqual(
			[43, 43, 43, 64],
		);
	});

	test("a bubble is never smaller than its count", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 100, 0.001, [12, 50]),
			],
			generators: [{ name: "g1", bus: "w000", p_nom: 300 }],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(
			drawn.bubbles.features.map(({ properties }) => [
				properties.label,
				properties.size,
			]),
		).toEqual(expect.arrayContaining([["100", 28]]));
	});

	test("buses at identical coordinates show as one bus, labelled with their count, at every zoom", () => {
		// Arrange
		const twins = [
			{ name: "b000-hydrogen", x: 6, y: 47.5 },
			{ name: "b000-heat", x: 6, y: 47.5 },
		];
		const small = networkMap({ buses: [...FOUR_BUSES, ...twins] });
		const large = networkMap({ buses: [...grid("b", 70, 1), ...twins] });

		// Act
		const drawn = draw(
			networkMap({
				buses: [...FOUR_BUSES, { name: "a-twin", x: 1, y: 50 }],
			}),
		);

		// Assert
		expect(drawn.buses.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({ name: "a", label: "2 buses", buses: 2 }),
			expect.objectContaining({ name: "b", label: "b", buses: 1 }),
			expect.objectContaining({ name: "c", label: "c", buses: 1 }),
		]);
		expect(busNames(drawAt(small, MAX_ZOOM))).toHaveLength(4);
		for (let zoom = 0; zoom <= MAX_ZOOM; zoom += 1) {
			const drawnAt = drawAt(large, zoom);
			const names = busNames(drawnAt);
			expect(names).not.toContain("b000-hydrogen");
			expect(names).not.toContain("b000-heat");
			expect(busCount(drawnAt)).toBe(72);
		}
		expect(
			drawAt(large, MAX_ZOOM).buses.features.map((f) => f.properties),
		).toContainEqual(
			expect.objectContaining({ name: "b000", buses: 3, label: "3 buses" }),
		);
	});

	test("hides lines inside a bubble and merges the rest between two ends, thickened 1 to 4 px by summed capacity", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
				{ name: "solo", x: 9, y: 54 },
			],
			lines: [
				{ name: "inside", bus0: "w000", bus1: "w001", s_nom: 1000 },
				{ name: "across", bus0: "w000", bus1: "e000", s_nom: 300 },
				{ name: "to-solo", bus0: "solo", bus1: "e005", s_nom: 200 },
			],
			transformers: [{ name: "t", bus0: "w002", bus1: "e001", s_nom: 100 }],
			links: [{ name: "dc", bus0: "e002", bus1: "w003", p_nom: 400 }],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.branches.features).toEqual([]);
		expect(drawn.links.features).toEqual([]);
		const merged = drawn.merged.features.sort(
			(a, b) => a.properties.width - b.properties.width,
		);
		expect(merged.map((f) => f.properties.width)).toEqual([2.5, 4]);
		expect(merged[0]?.geometry.coordinates).toContainEqual([9, 54]);
	});

	test("a merged line counts its lines, transformers and links apart, each with its own capacity", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
			],
			lines: [
				{ name: "a", bus0: "w000", bus1: "e000", s_nom: 300 },
				{ name: "b", bus0: "e001", bus1: "w001", s_nom: 200 },
				{ name: "inside", bus0: "w000", bus1: "w001", s_nom: 999 },
			],
			transformers: [{ name: "a", bus0: "w002", bus1: "e001", s_nom: 100 }],
			links: [
				{ name: "fan", bus0: "w003", bus1: "e002", bus2: "e003", p_nom: 400 },
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.merged.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({
				lines: 2,
				lineCapacity: 500,
				transformers: 1,
				transformerCapacity: 100,
				links: 1,
				linkCapacity: 400,
			}),
		]);
	});

	test("a merged line keeps the width scale of every branch when a type is hidden, and sizes itself by what is left", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({
				buses: [
					...grid("w", 40, 0.001, [6, 50]),
					...grid("e", 40, 0.001, [12, 50]),
				],
				lines: [{ name: "a", bus0: "w000", bus1: "e000", s_nom: 900 }],
				links: [{ name: "k", bus0: "e001", bus1: "w001", p_nom: 100 }],
			}),
			FORMAT,
		);
		const index = clusterIndex(network, NONE);

		// Act
		const shown = drawZoom(network, 5, index);
		const linksOnly = drawZoom(network, 5, index, new Set(["lines"]));

		// Assert
		expect(shown.merged.features[0]?.properties.width).toBe(4);
		expect(linksOnly.merged.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({
				lines: 0,
				lineCapacity: 0,
				links: 1,
				linkCapacity: 100,
				width: 1 + 3 * Math.sqrt(0.1),
			}),
		]);
	});

	test("hiding buses keeps their features for their names, marked as not shown", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({ buses: [{ name: "North", x: 10, y: 54 }] }),
			FORMAT,
		);

		// Act
		const drawn = drawZoom(network, MAX_ZOOM, null, new Set(["buses"]));

		// Assert
		expect(drawn.buses.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({
				name: "North",
				label: "North",
				buses: 1,
				full: true,
				shown: false,
				kept: false,
				selected: false,
				fade: 1,
			}),
		]);
	});

	test("joins two bubbles by their only intertie, with or without a lone bus elsewhere", () => {
		// Arrange
		const buses = [
			...grid("w", 40, 0.001, [6, 50]),
			...grid("e", 40, 0.001, [12, 50]),
		];
		const lines = [{ name: "across", bus0: "w000", bus1: "e000", s_nom: 300 }];

		// Act
		const bubblesOnly = drawAt(networkMap({ buses, lines }), 5);
		const withLoneBus = drawAt(
			networkMap({ buses: [...buses, { name: "solo", x: 9, y: 54 }], lines }),
			5,
		);

		// Assert
		expect(bubblesOnly.bubbles.features).toHaveLength(2);
		expect(bubblesOnly.merged.features).toHaveLength(1);
		expect(withLoneBus.merged.features).toHaveLength(1);
	});

	test("counts a fan's capacity once between the same two ends", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
				{ name: "solo", x: 9, y: 54 },
			],
			lines: [{ name: "west", bus0: "solo", bus1: "w000", s_nom: 100 }],
			links: [
				{ name: "fan", bus0: "solo", bus1: "e000", bus2: "e001", p_nom: 100 },
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.merged.features.map((f) => f.properties.width)).toEqual([
			4, 4,
		]);
	});

	test("draws a fan's leg between two lone buses as the link, and merges its leg into a bubble", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 60, 0.001, [6, 50]),
				{ name: "solo", x: 9, y: 54 },
				{ name: "solo2", x: 14, y: 56 },
			],
			links: [
				{ name: "fan", bus0: "solo", bus1: "solo2", bus2: "w000", p_nom: 100 },
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.links.features).toEqual([
			expect.objectContaining({
				geometry: {
					type: "LineString",
					coordinates: [
						[9, 54],
						[14, 56],
					],
				},
			}),
		]);
		expect(drawn.symbols.features).toHaveLength(1);
		expect(drawn.merged.features).toHaveLength(1);
		expect(drawn.merged.features[0]?.geometry.coordinates).toContainEqual([
			9, 54,
		]);
	});

	test("draws a bus in full only when nothing else is within 64 px, and its markers only then", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("f", 60, 1, [-100, 30]),
				{ name: "near", x: 10, y: 50 },
				{ name: "near2", x: 10.02, y: 50 },
				{ name: "alone", x: 11, y: 50 },
				{ name: "far", x: 12, y: 50 },
			],
			generators: [
				{ name: "g1", bus: "near", p_nom: 10 },
				{ name: "g2", bus: "alone", p_nom: 10 },
			],
			transformers: [
				{ name: "dot-to-full", bus0: "near", bus1: "alone" },
				{ name: "full-to-full", bus0: "alone", bus1: "far" },
			],
		});

		// Act
		const drawn = drawAt(map, CLUSTER_MAX_ZOOM + 1);

		// Assert
		const full = new Map(
			drawn.buses.features.map((f) => [f.properties.name, f.properties.full]),
		);
		expect([full.get("near"), full.get("near2"), full.get("alone")]).toEqual([
			false,
			false,
			true,
		]);
		expect(drawn.markers.features.map((f) => f.properties.bus)).toEqual([
			"alone",
		]);
		expect(drawn.branches.features).toHaveLength(2);
		expect(drawn.symbols.features).toHaveLength(1);
		expect(drawn.symbols.features[0]?.geometry.coordinates[0]).toBeCloseTo(
			11.5,
		);
	});

	test("draws a lone bus beside a bubble as a dot", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 70, 0.001, [6, 50]),
				{ name: "beside", x: 7.32, y: 50.0045 },
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.bubbles.features).toHaveLength(1);
		expect(drawn.buses.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({ name: "beside", full: false }),
		]);
	});

	test("keeps the given buses out of bubbles, so a selected line's buses are drawn with it", () => {
		// Arrange
		const map = networkMap({
			buses: grid("w", 70, 0.001, [6, 50]),
			lines: [{ name: "selected", bus0: "w000", bus1: "w001" }],
		});

		// Act
		const drawn = drawAt(map, 5, new Set(["w000", "w001"]));

		// Assert
		expect(busNames(drawn)).toEqual(["w000", "w001"]);
		expect(drawn.branches.features.map((f) => f.properties.name)).toEqual([
			"selected",
		]);
		expect(drawn.bubbles.features.map((f) => f.properties.buses)).toEqual([68]);
	});
});

describe("fading", () => {
	const fadesOf = (
		features: { properties: { name?: unknown; fade: number } }[],
	) =>
		Object.fromEntries(
			features.map((f) => [f.properties.name, f.properties.fade]),
		);

	test("only buses fade when edges are left alone, and a marker follows its bus", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({
				buses: [
					{ name: "A", x: 1, y: 50 },
					{ name: "B", x: 2, y: 51 },
				],
				lines: [{ name: "a-b", bus0: "A", bus1: "B" }],
				generators: [{ name: "g", bus: "B", carrier: "wind", p_nom: 5 }],
			}),
			FORMAT,
		);

		// Act
		const drawn = drawZoom(network, MAX_ZOOM, null, new Set(), null, {
			lit: new Set(["A"]),
			fade: 0.35,
			edges: false,
		});

		// Assert
		expect(fadesOf(drawn.buses.features)).toEqual({ A: 1, B: 0.35 });
		expect(fadesOf(drawn.branches.features)).toEqual({ "a-b": 1 });
		expect(drawn.markers.features.map((f) => f.properties.fade)).toEqual([
			0.35,
		]);
	});

	test("with edges, a branch fades only when none of its ends is lit", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({
				buses: [
					{ name: "A", x: 1, y: 50 },
					{ name: "B", x: 2, y: 51 },
					{ name: "C", x: 3, y: 52 },
				],
				lines: [
					{ name: "a-b", bus0: "A", bus1: "B" },
					{ name: "b-c", bus0: "B", bus1: "C" },
				],
			}),
			FORMAT,
		);

		// Act
		const drawn = drawZoom(network, MAX_ZOOM, null, new Set(), null, {
			lit: new Set(["A"]),
			fade: 0.15,
			edges: true,
		});

		// Assert
		expect(fadesOf(drawn.branches.features)).toEqual({ "a-b": 1, "b-c": 0.15 });
	});

	test("a bubble stays lit while it holds a lit bus, and a merged line while either end is lit", () => {
		// Arrange
		const buses = [
			...grid("w", 40, 0.001, [6, 50]),
			...grid("e", 40, 0.001, [12, 50]),
		];
		const lines = [{ name: "across", bus0: "w000", bus1: "e000", s_nom: 300 }];
		const network = drawNetwork(networkMap({ buses, lines }), FORMAT);
		const index = clusterIndex(network, NONE);
		const at = (lit: string[]) =>
			drawZoom(network, 5, index, new Set(), null, {
				lit: new Set(lit),
				fade: 0.15,
				edges: true,
			});

		// Act
		const one = at(["w001"]);
		const none = at(["elsewhere"]);

		// Assert
		expect(one.bubbles.features.map((f) => f.properties.fade).sort()).toEqual([
			0.15, 1,
		]);
		expect(one.merged.features.map((f) => f.properties.fade)).toEqual([1]);
		expect(none.merged.features.map((f) => f.properties.fade)).toEqual([0.15]);
	});
});

test("a marker fades by its own components' buses, not its spot's", () => {
	// Arrange
	const network = drawNetwork(
		networkMap({
			buses: [
				{ name: "Electricity", x: 1, y: 50 },
				{ name: "Heat", x: 1, y: 50 },
			],
			generators: [
				{ name: "g", bus: "Electricity", carrier: "wind", p_nom: 5 },
			],
			loads: [{ name: "l", bus: "Heat", p_set: 3 }],
		}),
		FORMAT,
	);

	// Act
	const drawn = drawZoom(network, MAX_ZOOM, null, new Set(), null, {
		lit: new Set(["Electricity"]),
		fade: 0.35,
		edges: false,
	});

	// Assert
	expect(
		Object.fromEntries(
			drawn.markers.features.map((f) => [f.properties.type, f.properties.fade]),
		),
	).toEqual({ generator: 1, load: 0.35 });
});

describe("holds", () => {
	test("refuses a hit from an earlier drawing, such as a marker just switched off", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({
				buses: [{ name: "North", x: 10, y: 54 }],
				generators: [{ name: "g", bus: "North", carrier: "wind", p_nom: 5 }],
			}),
			FORMAT,
		);
		const before = drawZoom(network, MAX_ZOOM, null);
		const [marker] = before.markers.features;
		const [bus] = before.buses.features;

		// Act
		const after = drawZoom(network, MAX_ZOOM, null, new Set(["generators"]));

		// Assert
		expect(holds(before, "markers", { ...marker?.properties })).toBe(true);
		expect(holds(after, "markers", { ...marker?.properties })).toBe(false);
		expect(holds(after, "buses", { ...bus?.properties })).toBe(false);
	});
});
