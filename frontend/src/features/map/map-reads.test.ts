import { describe, expect, test } from "vitest";
import { buildMapData } from "@/features/map/map-reads";

function columnsBody(
	aggregates: Record<string, Record<string, number>>,
	// What the API answers where a component holds the attribute as a series.
	p_set: (number | string | null)[] = ["Series", "Series"],
) {
	return {
		version_id: "v1",
		types: {
			loads: {
				name: ["constructor", "demand"],
				columns: { p_set, bus: ["north", "south"] },
				total: 2,
			},
		},
		aggregates: { mean: { loads: aggregates } },
	};
}

describe("buildMapData", () => {
	test("a component named after an object property takes no inherited value", () => {
		const data = buildMapData(columnsBody({ p_set: { demand: 42 } }) as never);

		expect(data.loads.p_set).toEqual([null, 42]);
	});

	test("a series the aggregates answer becomes its mean", () => {
		const data = buildMapData(
			columnsBody({ p_set: { constructor: 7, demand: 42 } }) as never,
		);

		expect(data.loads.p_set).toEqual([7, 42]);
	});

	test("a component holding the attribute as a number keeps that number", () => {
		const data = buildMapData(
			columnsBody({ p_set: { demand: 42 } }, [5, "Series"]) as never,
		);

		expect(data.loads.p_set).toEqual([5, 42]);
	});

	test("a component that holds no value of the attribute draws nothing", () => {
		const data = buildMapData(
			columnsBody({ p_set: { demand: 42 } }, [null, "Series"]) as never,
		);

		expect(data.loads.p_set).toEqual([null, 42]);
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
