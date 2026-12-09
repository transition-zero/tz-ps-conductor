import { expect, test } from "vitest";
import { MAX_ZOOM } from "@/features/map/constants";
import { clusterIndex, drawZoom } from "@/features/map/draw-zoom";
import { drawNetwork } from "@/features/map/network";
import { FLOW_PX, type MapResults, withResults } from "@/features/map/results";
import { networkMap } from "@/test/network-map";

const FORMAT = {
	count: (count: number) => String(count),
	buses: (count: number) => `${count} buses`,
};

const MAP = networkMap({
	buses: [
		{ name: "a", x: 1, y: 50 },
		{ name: "b", x: 3, y: 50 },
		{ name: "a2", x: 1.001, y: 50.001 },
		{ name: "b2", x: 3.001, y: 50.001 },
	],
	lines: [
		{ name: "1", bus0: "a", bus1: "b", s_nom: 100 },
		{ name: "2", bus0: "b2", bus1: "a2", s_nom: 100 },
	],
	links: [{ name: "dc", bus0: "a", bus1: "b2", p_nom: 50 }],
});

const results = (over: Partial<MapResults> = {}): MapResults => ({
	branches: {
		values: new Map([
			["line 1", 0.4],
			["line 2", 0.9],
			["link dc", 0.2],
		]),
		flows: new Map([
			["line 1", 40],
			["line 2", 90],
			["link dc", -10],
		]),
		largestFlow: 90,
		merge: "highest",
	},
	buses: new Map([
		["a", 5],
		["b", 7],
	]),
	branchColour: (value) => `colour ${value}`,
	busColour: (value) => `bus ${value}`,
	dots: true,
	moving: false,
	...over,
});

const near = () => drawZoom(drawNetwork(MAP, FORMAT), MAX_ZOOM, null);

const far = () => {
	const network = drawNetwork(MAP, FORMAT);
	return drawZoom(network, 7, clusterIndex(network, new Set()));
};

test("each branch takes its value's colour, and power flow its width and the direction of its flow", () => {
	// Act
	const drawn = withResults(near(), results());

	// Assert
	const line = drawn.branches.features.find(
		({ properties }) => properties.name === "1",
	);
	const link = drawn.links.features[0];
	expect(line?.properties).toMatchObject({
		colour: "colour 0.4",
		direction: 1,
	});
	expect(link?.properties).toMatchObject({
		colour: "colour 0.2",
		direction: -1,
	});
	expect(
		drawn.branches.features.find(({ properties }) => properties.name === "2")
			?.properties,
	).toMatchObject({ resultWidth: FLOW_PX.max });
	expect(drawn.arrows.features).toHaveLength(3);
});

test("a line drawn from its bus1 points the other way for the same sign of flow", () => {
	// Arrange: line 2 runs b2 to a2, and is drawn from a2, its bus1
	const drawn = withResults(near(), results());

	// Act
	const line = drawn.branches.features.find(
		({ properties }) => properties.name === "2",
	);

	// Assert
	expect(line?.properties).toMatchObject({ reversed: true, direction: -1 });
});

test("a branch with no value, or no flow, draws as the map tab draws it", () => {
	// Act
	const drawn = withResults(
		near(),
		results({
			branches: {
				values: new Map([["line 1", 0.4]]),
				flows: null,
				largestFlow: 0,
				merge: "highest",
			},
		}),
	);

	// Assert
	const line2 = drawn.branches.features.find(
		({ properties }) => properties.name === "2",
	);
	expect(line2?.properties).not.toHaveProperty("colour");
	expect(drawn.arrows.features).toEqual([]);
	expect(drawn.branches.features[0]?.properties).toMatchObject({
		direction: 0,
		resultWidth: 5,
	});
});

test("a merged line takes its busiest branch and an arrow only when every branch flows one way", () => {
	// Act
	const drawn = withResults(far(), results());

	// Assert
	const [merged] = drawn.merged.features;
	expect(merged?.properties).toMatchObject({
		colour: "colour 0.9",
		resultWidth: FLOW_PX.max,
	});
	// line 1 flows a to b and line 2 b2 to a2: both ways, so no arrow.
	expect(drawn.arrows.features).toEqual([]);
});

test("a merged line totals energy moved, and a bubble takes its highest bus", () => {
	// Act
	const drawn = withResults(
		far(),
		results({
			branches: {
				values: new Map([
					["line 1", 10],
					["line 2", 30],
				]),
				flows: null,
				largestFlow: 0,
				merge: "total",
			},
		}),
	);

	// Assert
	expect(drawn.merged.features[0]?.properties).toMatchObject({
		colour: "colour 40",
	});
	expect(
		drawn.bubbles.features.map(({ properties }) =>
			"colour" in properties ? properties.colour : undefined,
		),
	).toEqual(expect.arrayContaining(["bus 5", "bus 7"]));
});

test("a multi-port link takes results on its bus0–bus1 leg alone, keeping its other leg's arrow", () => {
	// Arrange
	const map = networkMap({
		buses: [
			{ name: "a", x: 1, y: 50 },
			{ name: "b", x: 3, y: 50 },
			{ name: "c", x: 5, y: 52 },
		],
		links: [{ name: "fan", bus0: "a", bus1: "b", bus2: "c", p_nom: 50 }],
	});
	const drawn = drawZoom(drawNetwork(map, FORMAT), MAX_ZOOM, null);

	// Act
	const shown = withResults(
		drawn,
		results({
			branches: {
				values: new Map([["link fan", 0.5]]),
				flows: new Map([["link fan", 20]]),
				largestFlow: 20,
				merge: "highest",
			},
		}),
	);

	// Assert
	const coloured = shown.links.features.filter(
		({ properties }) => "colour" in properties,
	);
	expect(coloured).toHaveLength(1);
	expect(coloured[0]?.geometry).toEqual({
		type: "LineString",
		coordinates: [
			[1, 50],
			[3, 50],
		],
	});
	expect(
		shown.links.features
			.filter(({ properties }) => !("colour" in properties))
			.map(({ geometry, properties }) => [geometry, "secondary" in properties]),
	).toEqual([
		[
			{
				type: "MultiLineString",
				coordinates: [
					[
						[1, 50],
						[5, 52],
					],
				],
			},
			true,
		],
	]);
	expect(
		shown.symbols.features.filter(
			({ properties }) => properties.glyph === "arrow",
		),
	).toHaveLength(1);
	expect(shown.arrows.features).toHaveLength(1);
});

test("a multi-port link with no value still marks its other legs as secondary", () => {
	// Arrange
	const map = networkMap({
		buses: [
			{ name: "a", x: 1, y: 50 },
			{ name: "b", x: 3, y: 50 },
			{ name: "c", x: 5, y: 52 },
		],
		links: [{ name: "fan", bus0: "a", bus1: "b", bus2: "c", p_nom: 50 }],
	});
	const drawn = drawZoom(drawNetwork(map, FORMAT), MAX_ZOOM, null);

	// Act
	const shown = withResults(drawn, results());

	// Assert
	expect(
		shown.links.features.map(({ properties }) => "secondary" in properties),
	).toEqual([true, false]);
});

test("a multi-port link whose bus1 and bus2 share a place takes results on its bus1 leg", () => {
	// Arrange
	const map = networkMap({
		buses: [
			{ name: "a", x: 1, y: 50 },
			{ name: "b", x: 3, y: 50 },
			{ name: "c", x: 3, y: 50 },
		],
		links: [{ name: "fan", bus0: "a", bus1: "b", bus2: "c", p_nom: 50 }],
	});

	// Act
	const drawn = drawZoom(drawNetwork(map, FORMAT), MAX_ZOOM, null);

	// Assert
	expect(drawn.primaryLegs.get("fan")).toBe(0);
});

test("a multi-port link whose bus1 and bus2 share a place keeps no static arrow under its flow arrow", () => {
	// Arrange
	const map = networkMap({
		buses: [
			{ name: "a", x: 1, y: 50 },
			{ name: "b", x: 3, y: 50 },
			{ name: "c", x: 3, y: 50 },
		],
		links: [{ name: "fan", bus0: "a", bus1: "b", bus2: "c", p_nom: 50 }],
	});
	const drawn = drawZoom(drawNetwork(map, FORMAT), MAX_ZOOM, null);

	// Act
	const shown = withResults(
		drawn,
		results({
			branches: {
				values: new Map([["link fan", 0.5]]),
				flows: new Map([["link fan", -20]]),
				largestFlow: 20,
				merge: "highest",
			},
		}),
	);

	// Assert
	expect(
		shown.symbols.features.filter(
			({ properties }) => properties.glyph === "arrow",
		),
	).toHaveLength(0);
	expect(shown.arrows.features).toHaveLength(1);
});
