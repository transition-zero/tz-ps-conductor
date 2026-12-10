import { expect, test } from "vitest";
import type { MapData } from "@/features/map/map-reads";
import type { Network as DrawnNetwork } from "@/features/map/network";
import {
	niceTicks,
	pickMeritBuses,
	tickDigits,
} from "@/features/visualisation/merit-order";
import type { MeritCard } from "@/features/visualisation/model";
import { writePanel } from "@/features/visualisation/saved-views";
import { readPanel } from "@/features/visualisation/views";

const spot = (name: string, at: [number, number]) => ({
	id: name,
	at,
	names: [name],
	label: name,
	mw: 0,
});
const detail = (load: number) => ({
	carrier: null,
	vNom: null,
	load,
	mix: new Map(),
});

const network = {
	spots: [
		spot("north", [0, 10]),
		spot("south", [0, -10]),
		spot("east", [10, 0]),
		spot("idle", [1, 1]),
	],
	details: new Map([
		["north", detail(50)],
		["south", detail(300)],
		["east", detail(200)],
		["idle", detail(900)],
	]),
} as unknown as DrawnNetwork;

const data = {
	generators: {
		name: ["n-gas", "s-coal", "s-wind", "e-solar"],
		bus: ["north", "south", "south", "east"],
		carrier: ["gas", "coal", "wind", "solar"],
		p_nom: [100, 400, 50, 80],
	},
} as unknown as MapData;

test("picks the buses with generators in view, the most loaded first", () => {
	// Act
	const picked = pickMeritBuses(network, data, null, 2);

	// Assert
	expect(picked).toEqual([
		{
			bus: "south",
			units: [
				{ name: "s-coal", carrier: "coal" },
				{ name: "s-wind", carrier: "wind" },
			],
		},
		{ bus: "east", units: [{ name: "e-solar", carrier: "solar" }] },
	]);
});

test("leaves out the buses the card hides", () => {
	// Act
	const picked = pickMeritBuses(network, data, null, 2, ["south"]);

	// Assert
	expect(picked.map(({ bus }) => bus)).toEqual(["east", "north"]);
});

test("leaves out the buses outside the map's view", () => {
	// Act
	const picked = pickMeritBuses(network, data, [
		[-5, 5],
		[5, 15],
	]);

	// Assert
	expect(picked.map(({ bus }) => bus)).toEqual(["north"]);
});

test("a merit order card is stored with the map it follows and reads back", () => {
	// Arrange
	const card: MeritCard = {
		kind: "merit",
		id: "merit",
		cols: 12,
		rows: 12,
		map: "flow",
		count: 6,
		buses: ["south"],
		added: ["east"],
		hidden: ["idle"],
	};

	// Act
	const panel = writePanel(card, []);

	// Assert
	expect(panel).toEqual({
		id: "merit",
		query: null,
		display: {
			v: 1,
			kind: "merit",
			cols: 12,
			rows: 12,
			map: "flow",
			count: 6,
			buses: ["south"],
			added: ["east"],
			hidden: ["idle"],
		},
	});
	expect(readPanel(panel)).toEqual(card);
});

test.each([
	[0, 87, [0, 20, 40, 60, 80]],
	[-12, 30, [-10, 0, 10, 20, 30]],
	[0, 1, [0, 0.25, 0.5, 0.75, 1]],
])("the price axis from %d to %d reads %j", (low, high, ticks) => {
	// Act
	const read = niceTicks(low, high);

	// Assert
	expect(read).toEqual(ticks);
});

test("the price axis prints each tick with the decimals that tell it apart", () => {
	// Arrange
	const ticks = niceTicks(0, 0.135);

	// Act
	const digits = tickDigits(ticks);

	// Assert
	expect(ticks).toEqual([0, 0.025, 0.05, 0.075, 0.1, 0.125]);
	expect(digits).toBe(3);
});
