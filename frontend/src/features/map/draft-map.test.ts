import { describe, expect, test } from "vitest";
import type {
	Draft,
	DraftEntry,
	ReferenceField,
	References,
} from "@/features/drafts/draft";
import { type MapReferences, overlayMap } from "@/features/map/draft-map";
import { drawNetwork } from "@/features/map/network";
import { networkMap } from "@/test/network-map";

const FORMAT = {
	count: (count: number) => String(count),
	buses: (count: number) => `${count} buses`,
};

const TOKENS = new Map([
	["Bus", "buses"],
	["Line", "lines"],
	["Transformer", "transformers"],
	["Link", "links"],
	["Generator", "generators"],
	["Load", "loads"],
	["StorageUnit", "storage_units"],
	["Store", "stores"],
	["Carrier", "carriers"],
]);

const naming = (
	componentType: string,
	field: string,
	pattern: string | null = null,
): ReferenceField => ({
	field,
	pattern,
	componentTypes: [componentType],
	typeFromField: null,
});

const of = (...fields: ReferenceField[]): References => ({
	fields,
	tokens: TOKENS,
});

const REFERENCES: MapReferences = {
	buses: of(naming("Carrier", "carrier")),
	lines: of(naming("Bus", "bus0"), naming("Bus", "bus1")),
	transformers: of(naming("Bus", "bus0"), naming("Bus", "bus1")),
	links: of(
		naming("Bus", "bus0"),
		naming("Bus", "bus1"),
		naming("Carrier", "carrier"),
		naming("Bus", "bus", "^bus\\d+$"),
	),
	generators: of(naming("Bus", "bus"), naming("Carrier", "carrier")),
	loads: of(naming("Bus", "bus")),
	storage_units: of(naming("Bus", "bus"), naming("Carrier", "carrier")),
	stores: of(naming("Bus", "bus"), naming("Carrier", "carrier")),
	carriers: of(),
};

const BASE = networkMap({
	buses: [
		{ name: "north", x: -2, y: 55, carrier: "AC", v_nom: 400 },
		{ name: "south", x: -1, y: 51, carrier: "AC", v_nom: 400 },
	],
	lines: [{ name: "n-s", bus0: "north", bus1: "south", s_nom: 1000 }],
	generators: [{ name: "wind", bus: "north", carrier: "wind", p_nom: 300 }],
	loads: [{ name: "london", bus: "south", p_set: 812.5 }],
	carriers: [
		{ name: "AC", color: "#888888", nice_name: "AC" },
		{ name: "wind", color: "#3b82f6", nice_name: "Wind" },
	],
});

const draft = (...entries: DraftEntry[]): Draft => ({
	baseVersion: "v2",
	entries,
});

const overlay = (...entries: DraftEntry[]) =>
	overlayMap(BASE, draft(...entries), REFERENCES);

describe("added components", () => {
	test("a bus and a line the draft adds come out in the map's columns", () => {
		// Arrange
		const bus = {
			op: "create",
			type: "buses",
			name: "east",
			id: "e1",
			body: { x: 1, y: 52, v_nom: 132 },
		} as const;
		const line = {
			op: "create",
			type: "lines",
			name: "s-e",
			id: "l1",
			body: { bus0: "south", bus1: "east", s_nom: 250 },
		} as const;

		// Act
		const { map } = overlay(bus, line);

		// Assert
		expect(map.buses).toEqual({
			name: ["east", "north", "south"],
			x: [1, -2, -1],
			y: [52, 55, 51],
			carrier: [null, "AC", "AC"],
			v_nom: [132, 400, 400],
		});
		expect(map.lines).toEqual({
			name: ["n-s", "s-e"],
			bus0: ["north", "south"],
			bus1: ["south", "east"],
			s_nom: [1000, 250],
			length: [null, null],
		});
		expect(map.version_id).toBe("v2");
	});

	test("an added component is marked created under its own name", () => {
		// Act
		const { changes } = overlay({
			op: "create",
			type: "buses",
			name: "east",
			id: "e1",
			body: { x: 1, y: 52 },
		});

		// Assert
		expect(changes.buses).toEqual(
			new Map([["east", { status: "created", key: "east", id: "e1" }]]),
		);
	});

	test("a created bus with no coordinates counts as hidden", () => {
		// Arrange
		const { map } = overlay({
			op: "create",
			type: "buses",
			name: "nowhere",
			id: "b1",
			body: { v_nom: 11 },
		});

		// Act
		const drawn = drawNetwork(map, FORMAT);

		// Assert
		expect(drawn.hidden).toBe(1);
		expect(drawn.buses).toBe(2);
	});

	test("a created bus whose coordinates are numeric text draws", () => {
		// Arrange
		const { map } = overlay({
			op: "create",
			type: "buses",
			name: "east",
			id: "e1",
			body: { x: "12", y: "51" },
		});

		// Act
		const drawn = drawNetwork(map, FORMAT);

		// Assert
		expect(map.buses.x).toEqual([12, -2, -1]);
		expect(drawn.hidden).toBe(0);
		expect(drawn.buses).toBe(3);
	});

	test("a link the draft adds brings its extra ports", () => {
		// Act
		const { map } = overlay({
			op: "create",
			type: "links",
			name: "hub",
			id: "k1",
			body: {
				bus0: "north",
				bus1: "south",
				bus2: "north",
				carrier: "DC",
				p_nom: 50,
				efficiency: 0.9,
			},
		});

		// Assert
		expect(map.links).toEqual({
			name: ["hub"],
			bus0: ["north"],
			bus1: ["south"],
			carrier: ["DC"],
			p_nom: [50],
			ports: { bus2: ["north"] },
		});
	});
});

describe("changed components", () => {
	test("a drafted value replaces the saved one", () => {
		// Act
		const { map, changes } = overlay({
			op: "update",
			type: "buses",
			name: "south",
			patch: { x: 0.5, y: 50.5 },
			before: { x: -1, y: 51 },
		});

		// Assert
		expect(map.buses.x).toEqual([-2, 0.5]);
		expect(map.buses.y).toEqual([55, 50.5]);
		expect(changes.buses).toEqual(
			new Map([["south", { status: "updated", key: "south" }]]),
		);
	});

	test("an edited link keeps a port column whose value is not text", () => {
		// Arrange
		const base = networkMap({
			buses: [
				{ name: "a", x: 1, y: 50 },
				{ name: "b", x: 2, y: 51 },
			],
			links: [{ name: "fan", bus0: "a", bus1: "b", p_nom: 10, bus2: null }],
		});

		// Act
		const { map } = overlayMap(
			base,
			draft({
				op: "update",
				type: "links",
				name: "fan",
				patch: { p_nom: 20 },
				before: { p_nom: 10 },
			}),
			REFERENCES,
		);

		// Assert
		expect(map.links.p_nom).toEqual([20]);
		expect(map.links.ports).toEqual({ bus2: [null] });
	});

	test("a drafted value the API would not answer comes out null", () => {
		// Act
		const { map } = overlay(
			{
				op: "update",
				type: "lines",
				name: "n-s",
				patch: { s_nom: "Infinity", length: Number.NaN },
				before: { s_nom: 1000, length: null },
			},
			{
				op: "update",
				type: "generators",
				name: "wind",
				patch: { carrier: 7, p_nom: true },
				before: { carrier: "wind", p_nom: 300 },
			},
		);

		// Assert
		expect(map.lines.s_nom).toEqual([null]);
		expect(map.lines.length).toEqual([null]);
		expect(map.generators.carrier).toEqual([null]);
		expect(map.generators.p_nom).toEqual([null]);
	});

	test("a field the draft resets comes out unset", () => {
		// Act
		const { map } = overlay({
			op: "update",
			type: "buses",
			name: "north",
			patch: { v_nom: null },
			before: { v_nom: 400 },
		});

		// Assert
		expect(map.buses.v_nom).toEqual([null, 400]);
	});
});

describe("renamed components", () => {
	const rename = {
		op: "update",
		type: "buses",
		name: "south",
		patch: { name: "london-bus" },
		before: { name: "south" },
	} as const;

	test("a renamed bus keeps its lines attached", () => {
		// Act
		const { map } = overlay(rename);

		// Assert
		expect(map.buses.name).toEqual(["london-bus", "north"]);
		expect(map.lines.bus1).toEqual(["london-bus"]);
		expect(map.loads.bus).toEqual(["london-bus"]);
		expect(
			drawNetwork(map, FORMAT).branches.map((branch) => branch.name),
		).toEqual(["n-s"]);
	});

	test("a renamed component draws under its new name and selects by its saved one", () => {
		// Act
		const { changes } = overlay(rename);

		// Assert
		expect(changes.buses).toEqual(
			new Map([["london-bus", { status: "updated", key: "south" }]]),
		);
		expect(changes.lines.size).toBe(0);
	});

	test("a renamed bus's link ports follow it", () => {
		// Arrange
		const base = networkMap({
			buses: [
				{ name: "a", x: 1, y: 50 },
				{ name: "b", x: 2, y: 51 },
			],
			links: [{ name: "fan", bus0: "a", bus1: "b", bus2: "b" }],
		});

		// Act
		const { map } = overlayMap(
			base,
			draft({
				op: "update",
				type: "buses",
				name: "b",
				patch: { name: "c" },
				before: { name: "b" },
			}),
			REFERENCES,
		);

		// Assert
		expect(map.links.bus1).toEqual(["c"]);
		expect(map.links.ports).toEqual({ bus2: ["c"] });
	});

	test("a renamed carrier follows into the components that use it", () => {
		// Act
		const { map } = overlay({
			op: "update",
			type: "carriers",
			name: "wind",
			patch: { name: "onwind" },
			before: { name: "wind" },
		});

		// Assert
		expect(map.carriers.name).toEqual(["AC", "onwind"]);
		expect(map.generators.carrier).toEqual(["onwind"]);
	});

	test("a renamed load keeps its saved p_set", () => {
		// Act
		const { map } = overlay({
			op: "update",
			type: "loads",
			name: "london",
			patch: { name: "city" },
			before: { name: "london" },
		});

		// Assert
		expect(map.loads).toEqual({
			name: ["city"],
			bus: ["south"],
			p_set: [812.5],
		});
	});
});

describe("deleted components", () => {
	test("a deleted component is left out and listed by its saved name", () => {
		// Act
		const { map, removed, changes } = overlay({
			op: "delete",
			type: "generators",
			name: "wind",
			cascade: false,
			referrers: [],
		});

		// Assert
		expect(map.generators.name).toEqual([]);
		expect(removed.generators).toEqual(["wind"]);
		expect(changes.generators.size).toBe(0);
	});

	test("a cascading delete takes its referrers too", () => {
		// Act
		const { map, removed } = overlay({
			op: "delete",
			type: "buses",
			name: "south",
			cascade: true,
			referrers: [
				{ type: "lines", name: "n-s" },
				{ type: "loads", name: "london" },
			],
		});

		// Assert
		expect(map.buses.name).toEqual(["north"]);
		expect(map.lines.name).toEqual([]);
		expect(map.loads.name).toEqual([]);
		expect(removed.buses).toEqual(["south"]);
		expect(removed.lines).toEqual(["n-s"]);
		expect(removed.loads).toEqual(["london"]);
	});

	test("a renamed component a cascade takes is listed by its saved name", () => {
		// Act
		const { map, removed } = overlay(
			{
				op: "update",
				type: "lines",
				name: "n-s",
				patch: { name: "trunk" },
				before: { name: "n-s" },
			},
			{
				op: "delete",
				type: "buses",
				name: "south",
				cascade: true,
				referrers: [{ type: "lines", name: "n-s" }],
			},
		);

		// Assert
		expect(map.lines.name).toEqual([]);
		expect(removed.lines).toEqual(["n-s"]);
	});

	test("a component added and taken by a cascade in the same draft leaves nothing", () => {
		// Act
		const { map, removed, changes } = overlay(
			{
				op: "create",
				type: "lines",
				name: "spur",
				id: "l1",
				body: { bus0: "south", bus1: "north" },
			},
			{
				op: "delete",
				type: "buses",
				name: "south",
				cascade: true,
				referrers: [{ type: "lines", name: "spur" }],
			},
		);

		// Assert
		expect(map.lines.name).toEqual(["n-s"]);
		expect(removed.lines).toEqual([]);
		expect(changes.lines.size).toBe(0);
	});
});

test("a section the draft does not reach is the base's own", () => {
	// Act
	const { map, base } = overlay({
		op: "update",
		type: "generators",
		name: "wind",
		patch: { p_nom: 400 },
		before: { p_nom: 300 },
	});

	// Assert
	expect(base).toBe(BASE);
	expect(map.buses).toBe(BASE.buses);
	expect(map.generators.p_nom).toEqual([400]);
});
