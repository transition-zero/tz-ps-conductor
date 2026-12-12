import { expect, test } from "vitest";
import {
	removeStep,
	renameVariable,
	setArgument,
} from "@/features/workflows/form";
import { RAISE_GAS } from "@/test/workflows";

test("names the deleted step as the start of a for each whose start is null", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			{ kind: "step" as const, id: "load", step: "workflow.load" },
			{
				kind: "for_each" as const,
				id: "each",
				items: { $var: "base" },
				start: null,
				body: [],
			},
		],
	};

	// Act
	const removal = removeStep(form, "load", () => true);

	// Assert
	expect(removal).toEqual({
		form: {
			...form,
			steps: [{ ...form.steps[1], start: { $output: "load" } }],
		},
	});
});

test("drops a keyword of the input's name when it writes the input", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			{
				kind: "step" as const,
				id: "sum",
				step: "extra.combine",
				input: 1,
				keywords: { values: 2, label: "x" },
			},
		],
	};

	// Act
	const next = setArgument(form, "sum", "values", 3, true);

	// Assert
	expect(next.steps[0]).toEqual({
		kind: "step",
		id: "sum",
		step: "extra.combine",
		input: 3,
		keywords: { label: "x" },
	});
});

test("renames only the reads of an input, not a mapping that also holds `$var`", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			{
				kind: "step" as const,
				id: "sum",
				step: "extra.combine",
				keywords: {
					price: { $var: "gas_price" },
					tagged: { $var: "gas_price", unit: "EUR" },
					nested: [{ $add: { $var: "gas_price" } }],
				},
			},
		],
	};

	// Act
	const next = renameVariable(form, "gas_price", "fuel_price");

	// Assert
	expect(next.steps[0]).toMatchObject({
		keywords: {
			price: { $var: "fuel_price" },
			tagged: { $var: "gas_price", unit: "EUR" },
			nested: [{ $add: { $var: "fuel_price" } }],
		},
	});
});
