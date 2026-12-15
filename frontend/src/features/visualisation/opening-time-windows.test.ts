/**
 * `contracts/fixtures/opening-time-windows.json` is the table both languages answer. The
 * server works the same window out in `tz_ps_models/snapshot_windows.py`, so that the
 * answer it stores ahead of a page load is filed under the window this page asks for.
 */

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { Resolution } from "@/components/chart";
import type { ChartFilter } from "@/features/visualisation/filters";
import {
	type ChartSettings,
	openingTime,
} from "@/features/visualisation/utils";

interface WindowCase {
	readonly name: string;
	readonly labels: readonly string[];
	readonly buckets: string;
	readonly window: {
		readonly offset: number;
		readonly limit: number;
		readonly bucket_starts: readonly number[] | null;
	} | null;
}

const CASES: readonly WindowCase[] = JSON.parse(
	readFileSync("../contracts/fixtures/opening-time-windows.json", "utf8"),
);

const RESOLUTION_BY_BUCKETS: Record<string, Resolution> = {
	"per-snapshot": "as-modelled",
	daily: "daily",
	weekly: "weekly",
	monthly: "monthly",
};

const NO_FILTER: ChartFilter = { match: "all", conditions: [] };

function settingsOf(buckets: string): ChartSettings {
	return {
		id: "a-panel",
		preset: null,
		result: false,
		componentType: "Load",
		value: null,
		x: "time",
		colour: null,
		facet: null,
		aggregate: "sum",
		resolution: RESOLUTION_BY_BUCKETS[buckets] ?? "as-modelled",
		type: "area",
		cols: 6,
		rows: 8,
		xLimit: "all",
		filter: NO_FILTER,
	};
}

test.each(CASES.map((windowCase) => [windowCase.name, windowCase] as const))(
	"%s",
	(_name, windowCase) => {
		const time = openingTime(settingsOf(windowCase.buckets), windowCase.labels);

		expect(time ?? null).toEqual(
			windowCase.window === null
				? null
				: {
						offset: windowCase.window.offset,
						limit: windowCase.window.limit,
						...(windowCase.window.bucket_starts !== null && {
							bucket_starts: windowCase.window.bucket_starts,
						}),
					},
		);
	},
);
