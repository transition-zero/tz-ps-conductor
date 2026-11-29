import { describe, expect, test } from "vitest";
import { TABLE_PX } from "@/features/map/constants";
import { settleTable } from "@/features/map/utils";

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
