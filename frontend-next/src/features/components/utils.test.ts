import { expect, test } from "vitest";
import {
	outputSeriesOf,
	outputValuesBeside,
} from "@/features/components/utils";

test("outputValuesBeside keeps the values by component, leaving out the skipped", () => {
	const values = outputValuesBeside(
		{
			status: "succeeded",
			values: { a: { p_nom_opt: 1 }, b: { p_nom_opt: 2 }, c: { p_nom_opt: 3 } },
			series: {},
		},
		new Set(["c"]),
	);

	expect(values).toEqual({ a: { p_nom_opt: 1 }, b: { p_nom_opt: 2 } });
});

test("outputSeriesOf turns the series lengths by attribute", () => {
	const series = outputSeriesOf({
		status: "succeeded",
		values: {},
		series: { a: { p: 24, q: 24 }, b: { p: 12 } },
	});

	expect(series).toEqual({ p: { a: 24, b: 12 }, q: { a: 24 } });
});
