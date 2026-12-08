import { describe, expect, test } from "vitest";
import { TABLE_PX, WORLD_PX } from "@/features/map/constants";
import { settleTable, worldFitZoom } from "@/features/map/utils";

describe("settleTable", () => {
	test("a table let go below the closing height closes, and opens next at the default", () => {
		expect(settleTable(TABLE_PX.close - 1)).toEqual({
			split: false,
			height: TABLE_PX.default,
		});
	});

	test("a table let go at or above the closing height keeps its height", () => {
		expect(settleTable(TABLE_PX.close)).toEqual({ height: TABLE_PX.close });
		expect(settleTable(412)).toEqual({ height: 412 });
	});
});

describe("worldFitZoom", () => {
	test("one world fills a pane two tiles wide at zoom 1", () => {
		expect(worldFitZoom(WORLD_PX * 2)).toBe(1);
		expect(worldFitZoom(WORLD_PX * 4)).toBe(2);
	});

	test("a pane narrower than one tile still stops at zoom 0", () => {
		expect(worldFitZoom(WORLD_PX / 2)).toBe(0);
		expect(worldFitZoom(0)).toBe(0);
	});
});
