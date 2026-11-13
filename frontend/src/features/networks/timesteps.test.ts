import { expect, test } from "vitest";
import { timestepLabel } from "./timesteps";

test.each([
	["2030-01-01T12:34", "2030-01-01 12:34"],
	["2030-01-01T12:34:56", "2030-01-01 12:34:56"],
	["2030-01-01T12:34:00", "2030-01-01 12:34"],
	["2030-01-01T12:34:56.500", "2030-01-01 12:34:56.500"],
	["2030-01-01T12:34:00.25", "2030-01-01 12:34:00.25"],
	["not a label", "not a label"],
])("%s is shown as %s", (value, shown) => {
	// Arrange

	// Act
	const label = timestepLabel(value);

	// Assert
	expect(label).toBe(shown);
});
