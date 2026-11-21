import type {
	ComponentTypeDescription,
	FieldDescription,
	PortFamily,
} from "@tz-ps-conductor/sdk/generated/model";
import { expect, test } from "vitest";
import {
	defaultColumns,
	defaultOutputs,
	gridFields,
	outputSeriesOf,
	outputValuesBeside,
	withOutputs,
} from "@/features/components/utils";
import { field } from "@/test/components";

function described(
	fields: FieldDescription[],
	port_families: PortFamily[],
): ComponentTypeDescription {
	return {
		component_type: "Link",
		url_token: "links",
		display: {
			glyph: "generic",
			rank: 1,
			visibility: "always",
			section: { slug: "branches", rank: 20 },
			parent: null,
		},
		fields,
		port_families,
		referenced_by: [],
	};
}

function family(
	name: string,
	base: string,
	input: boolean,
	pattern: string,
): PortFamily {
	return { name, base, input, pattern, members: "", references: null };
}

test("outputValuesBeside keeps the values by component, leaving out the skipped", () => {
	// Act
	const values = outputValuesBeside(
		{
			status: "succeeded",
			values: { a: { p_nom_opt: 1 }, b: { p_nom_opt: 2 }, c: { p_nom_opt: 3 } },
			series: {},
		},
		new Set(["c"]),
	);

	// Assert
	expect(values).toEqual({ a: { p_nom_opt: 1 }, b: { p_nom_opt: 2 } });
});

test("outputSeriesOf turns the series lengths by attribute", () => {
	// Act
	const series = outputSeriesOf({
		status: "succeeded",
		values: {},
		series: { a: { p: 24, q: 24 }, b: { p: 12 } },
	});

	// Assert
	expect(series).toEqual({ p: { a: 24, b: 12 }, q: { a: 24 } });
});

test("withOutputs puts a numbered output member beside the input member of its number", () => {
	// Arrange
	const description = described(
		[
			field("bus0"),
			field("bus1"),
			field("p0", { pairedInput: "bus0" }),
			field("p1", { pairedInput: "bus1" }),
		],
		[
			family("bus", "bus1", true, "^bus(?:[2-9]|[1-9]\\d+)$"),
			family("p", "p1", false, "^p(?:[2-9]|[1-9]\\d+)$"),
		],
	);
	const inputs = gridFields(
		description,
		[
			{
				component_type: "Link",
				name: "a",
				bus0: "x",
				bus1: "y",
				bus2: "z",
				bus3: "w",
			},
		],
		{},
	);

	// Act
	const placed = withOutputs(description, inputs, ["p0", "p1", "p2", "p3"]);

	// Assert
	expect(placed.map((each) => each.name)).toEqual([
		"bus0",
		"p0",
		"bus1",
		"bus2",
		"p2",
		"bus3",
		"p3",
		"p1",
	]);
});

test("defaultOutputs leaves out an output member whose input member is held but not a default column", () => {
	// Arrange
	const description = described(
		[
			field("flow_cap_max", { rank: 1 }),
			field("flow_cap", { pairedInput: "flow_cap_max" }),
		],
		[
			family("flow_cap_max", "flow_cap_max", true, "^flow_cap_max\\[.+\\]$"),
			family("flow_cap", "flow_cap", false, "^flow_cap\\[.+\\]$"),
		],
	);
	const rows = [
		{
			component_type: "Link",
			name: "a",
			"flow_cap_max[carriers=heat]": null,
		},
	];
	const inputs = gridFields(description, rows, {});
	const withResults = withOutputs(description, inputs, [
		"flow_cap",
		"flow_cap[carriers=heat]",
		"flow_cap[carriers=power]",
	]);

	// Act
	const shown = defaultOutputs(
		description,
		withResults,
		defaultColumns(inputs, rows, {}),
	);

	// Assert
	expect(shown).toEqual(["flow_cap", "flow_cap[carriers=power]"]);
});
