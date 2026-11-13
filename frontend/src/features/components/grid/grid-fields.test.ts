import { expect, test } from "vitest";
import { component, componentTypeDescription, field } from "#/test/fixtures";
import { defaultColumns, gridFields, isSeriesCapable } from "./grid-fields";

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

test("ranked outputs come ahead of unranked ones, which follow their input only when it is unranked too", () => {
	// Arrange
	const description = componentTypeDescription("Generator", "generators", {
		fields: [
			field("bus", { default_rank: 1 }),
			field("p_nom", { default_rank: 2 }),
			field("p_set"),
			field("efficiency"),
			field("p", { is_output: true, default_rank: 1, paired_input: "p_set" }),
			field("p_nom_opt", { is_output: true, paired_input: "p_nom" }),
			field("mu_p_set", { is_output: true, paired_input: "p_set" }),
		],
	});

	// Act
	const names = gridFields(description, [], { outputs: true }).map(
		(described) => described.name,
	);

	// Assert
	expect(names).toEqual([
		"bus",
		"p_nom",
		"p",
		"p_set",
		"mu_p_set",
		"efficiency",
		"p_nom_opt",
	]);
});

test("a committable row shows the unit-commitment inputs by default, not its outputs", () => {
	// Arrange
	const fields = [
		field("committable", { value_type: "bool", group: "unit_commitment" }),
		field("min_up_time", { group: "unit_commitment" }),
		field("status", { is_output: true, group: "unit_commitment" }),
	];

	// Act
	const shown = defaultColumns(fields, [
		component("Generator", "ES1-ccgt", { committable: true }),
	]);

	// Assert
	expect([...shown].sort()).toEqual(["committable", "min_up_time"]);
});
