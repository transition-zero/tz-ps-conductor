import { expect, test } from "vitest";
import { outputsBeside } from "@/features/components/utils";

test("outputsBeside keeps the values by component and turns the series lengths by attribute, leaving out the skipped", () => {
	// Act
	const beside = outputsBeside(
		{
			status: "succeeded",
			values: { a: { p_nom_opt: 1 }, b: { p_nom_opt: 2 }, c: { p_nom_opt: 3 } },
			series: { a: { p: 24, q: 24 }, b: { p: 12 }, c: { p: 6 } },
		},
		new Set(["c"]),
	);

	// Assert
	expect(beside.values).toEqual({ a: { p_nom_opt: 1 }, b: { p_nom_opt: 2 } });
	expect(beside.series).toEqual({ p: { a: 24, b: 12 }, q: { a: 24 } });
});
