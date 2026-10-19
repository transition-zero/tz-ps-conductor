import { expect, test } from "vitest";
import { annuity } from "./annuity";

// Arrange
test.each([
	[0.07, 25, 0.0858105],
	[0, 20, 0.05],
	[-0.02, 20, 0.0401699],
	[0.05, 30, 0.0650514],
])(
	"annuity(%f, %i) matches pypsa.costs.annuity: %f",
	(rate, lifetime, expected) => {
		// Act
		const factor = annuity(rate, lifetime);

		// Assert
		expect(factor).toBeCloseTo(expected, 7);
	},
);

// Arrange
test.each([
	[0.07, 0.07],
	[0, 0],
	[-0.02, 0],
])("an infinite lifetime at %f gives max(r, 0): %f", (rate, expected) => {
	// Act
	const factor = annuity(rate, Number.POSITIVE_INFINITY);

	// Assert
	expect(factor).toBe(expected);
});

// Arrange
test.each([0, -5, Number.NaN])("a lifetime of %f is refused", (lifetime) => {
	// Act
	const factor = annuity(0.05, lifetime);

	// Assert
	expect(factor).toBeUndefined();
});
