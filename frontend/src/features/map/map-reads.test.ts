import { describe, expect, test } from "vitest";
import { buildMapData } from "@/features/map/map-reads";

describe("buildMapData", () => {
	const generators = (p_nom: (number | string | null)[]) =>
		({
			version_id: "v1",
			types: {
				generators: {
					name: ["constructor", "plant"],
					columns: { p_nom, bus: ["north", "south"], carrier: [null, null] },
					total: 2,
				},
			},
		}) as never;

	test("a component holding the attribute as a number keeps that number", () => {
		const data = buildMapData(generators([5, 7]));

		expect(data.generators.p_nom).toEqual([5, 7]);
	});

	// A zero would read as a capacity of zero, where the truth is that nothing was read.
	test("an attribute the network holds as a series draws nothing", () => {
		const data = buildMapData(generators(["Series", 7]));

		expect(data.generators.p_nom).toEqual([null, 7]);
	});

	test("a component that holds no value of the attribute draws nothing", () => {
		const data = buildMapData(generators([null, 7]));

		expect(data.generators.p_nom).toEqual([null, 7]);
	});

	test("a load carries its bus and no demand", () => {
		const data = buildMapData({
			version_id: "v1",
			types: {
				loads: { name: ["demand"], columns: { bus: ["north"] }, total: 1 },
			},
		} as never);

		expect(data.loads).toEqual({ name: ["demand"], bus: ["north"] });
	});
});

describe("the ports of a link", () => {
	const body = {
		version_id: "v1",
		types: {
			links: {
				name: ["electrolyser"],
				columns: {
					bus0: ["elec"],
					bus1: ["h2"],
					bus2: ["heat"],
					carrier: ["east"],
					p_nom: [10],
				},
				total: 1,
			},
		},
	};

	test("a column the map draws itself is no port", () => {
		// A carrier named after a bus would otherwise draw a link to that bus.
		const data = buildMapData(body as never);

		expect(Object.keys(data.links.ports)).toEqual(["bus2"]);
	});

	test("a family member the map does not name is a port", () => {
		const data = buildMapData(body as never);

		expect(data.links.ports.bus2).toEqual(["heat"]);
	});
});
