import { expect, test } from "vitest";
import { field } from "#/test/fixtures";
import { isSeriesCapable } from "./grid-fields";

test("an input that takes a series is series-capable, an output or an input that takes none is not", () => {
	// Act
	const verdicts = {
		optional: isSeriesCapable(
			field("p_max_pu", { series_support: "optional" }),
		),
		required: isSeriesCapable(field("p_set", { series_support: "required" })),
		none: isSeriesCapable(field("p_nom", { series_support: "none" })),
		output: isSeriesCapable(
			field("p", { series_support: "optional", is_output: true }),
		),
	};

	// Assert
	expect(verdicts).toEqual({
		optional: true,
		required: true,
		none: false,
		output: false,
	});
});
