import { describe, expect, test } from "vitest";
import {
	MAPLIBRE_MIN_ZOOM,
	TABLE_PX,
	WORLD_PX,
} from "@/features/map/constants";
import { minZoomForPaneWidth, settleTable } from "@/features/map/utils";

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

describe("minZoomForPaneWidth", () => {
	test("a pane 1024 pixels wide stops at zoom 1, and 2048 pixels at zoom 2", () => {
		expect(minZoomForPaneWidth(WORLD_PX * 2)).toBe(1);
		expect(minZoomForPaneWidth(WORLD_PX * 4)).toBe(2);
	});

	test("a pane 1440 pixels wide stops between zoom 1 and zoom 2", () => {
		expect(minZoomForPaneWidth(1440)).toBeCloseTo(1.49, 2);
	});

	test("a pane narrower than one world stops below zoom 0", () => {
		expect(minZoomForPaneWidth(WORLD_PX / 2)).toBe(-1);
	});

	test("a pane of no width stops at the lowest zoom MapLibre takes", () => {
		expect(minZoomForPaneWidth(0)).toBe(MAPLIBRE_MIN_ZOOM);
	});
});
