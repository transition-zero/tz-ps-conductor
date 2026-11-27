import { describe, expect, test } from "vitest";
import { buildMapData } from "@/features/map/map-reads";

function columnsBody(aggregates: Record<string, Record<string, number>>) {
	return {
		version_id: "v1",
		types: {
			loads: {
				name: ["constructor", "demand"],
				columns: { p_set: [null, null], bus: ["north", "south"] },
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
});
