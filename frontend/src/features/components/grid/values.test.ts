import { describe, expect, test } from "vitest";
import { field } from "#/test/fixtures";
import { parseValue } from "./values";

const FLOAT = field("p_nom", { value_type: "float" });
const INT = field("n_mod", { value_type: "int" });

describe("parseValue", () => {
	test.each([
		["1,234.5", 1234.5],
		["-12,345,678", -12345678],
		["1234.5", 1234.5],
		["1e3", 1000],
		["-.5", -0.5],
		["+2.5E-1", 0.25],
		["7.", 7],
	])("reads the float %s", (text, value) => {
		expect(parseValue(FLOAT, text)).toEqual({ value });
	});

	test.each(["1,2,3", "12,34", "1,234,5", ",123"])(
		"refuses the misgrouped float %s",
		(text) => {
			expect(parseValue(FLOAT, text)).toEqual({ error: "Enter a number." });
		},
	);

	test.each([
		["1,234", 1234],
		["-1,000,000", -1000000],
		["42", 42],
	])("reads the whole number %s", (text, value) => {
		expect(parseValue(INT, text)).toEqual({ value });
	});

	test.each(["1,2,3", "12,34", "1234,5"])(
		"refuses the misgrouped whole number %s",
		(text) => {
			expect(parseValue(INT, text)).toEqual({
				error: "Enter a whole number.",
			});
		},
	);
});
