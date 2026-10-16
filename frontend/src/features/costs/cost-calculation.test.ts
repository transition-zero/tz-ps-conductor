import { expect, test } from "vitest";
import {
	type CostInputs,
	calculateCost,
	significant,
	snapshotCount,
	unitChoices,
} from "./cost-calculation";

const BASE: CostInputs = {
	overnight: 2000,
	unitFactor: 1000,
	ratePercent: 5,
	lifetime: 30,
	fom: { percent: 0 },
};

function costOf(inputs: Partial<CostInputs>) {
	const result = calculateCost({ ...BASE, ...inputs });
	if ("error" in result) {
		throw new Error(result.error);
	}
	return result;
}

test("2000 per kW at 5 % over 30 years is 130,103 per MW a year", () => {
	// Act
	const result = costOf({});

	// Assert
	expect(result.annuity).toBeCloseTo(0.0650514, 7);
	expect(result.value).toBe(130103);
});

test("FOM as a percentage of the overnight cost is added to the annuity", () => {
	// Act
	const result = costOf({ fom: { percent: 2 } });

	// Assert
	expect(result.annual).toBeCloseTo(2_000_000 * (0.0650514351 + 0.02), 0);
	expect(result.value).toBe(170103);
});

test("FOM as an amount per unit a year is scaled by the unit and added", () => {
	// Act
	const result = costOf({ fom: { amount: 40 } });

	// Assert
	expect(result.value).toBe(170103);
});

// Arrange
test.each([
	["currency/MW", ["kW", 1000], ["MW", 1]],
	["currency/MWh", ["kWh", 1000], ["MWh", 1]],
	["currency/MVA", ["kVA", 1000], ["MVA", 1]],
])("a %s field is entered per %j or per %j", (unit, kilo, mega) => {
	// Act
	const choices = unitChoices(unit);

	// Assert
	expect(choices.map((choice) => [choice.label, choice.factor])).toEqual([
		kilo,
		mega,
	]);
});

test("a field whose unit names no per-M quantity offers only its own unit", () => {
	// Act
	const choices = unitChoices("currency/km");

	// Assert
	expect(choices).toEqual([{ label: "km", factor: 1 }]);
});

test("a field with no unit offers no choice", () => {
	// Act
	const choices = unitChoices(null);

	// Assert
	expect(choices).toEqual([]);
});

test("per km multiplies the annual cost by the length", () => {
	// Act
	const result = costOf({ lengthKm: 120 });

	// Assert
	expect(result.perRow).toBeCloseTo(result.annual * 120, 6);
	expect(result.value).toBe(15612300);
});

test("the horizon scales the cost by timesteps over 8760", () => {
	// Act
	const result = costOf({ timesteps: 168 });

	// Assert
	expect(result.horizon).toBeCloseTo(168 / 8760, 12);
	expect(result.value).toBe(2495.12);
});

test("a network with no time axis solves one snapshot", () => {
	// Act
	const count = snapshotCount([]);

	// Assert
	expect(count).toBe(1);
});

test("a lifetime of 0 is refused with the reason", () => {
	// Act
	const result = calculateCost({ ...BASE, lifetime: 0 });

	// Assert
	expect(result).toEqual({ error: "Lifetime must be more than 0 years." });
});

test("a cost too large to hold is refused with the reason", () => {
	// Act
	const result = calculateCost({ ...BASE, overnight: 1e306 });

	// Assert
	expect(result).toEqual({ error: "The cost is too large." });
});

test("a rate of -100 % or less is refused with the reason", () => {
	// Act
	const result = calculateCost({ ...BASE, ratePercent: -100 });

	// Assert
	expect(result).toEqual({ error: "Discount rate must be more than -100 %." });
});

// Arrange
test.each([
	[1234.56789, 1234.57],
	[0.000123456789, 0.000123457],
	[130102.87016, 130103],
	[123456789, 123457000],
])("%f is written to 6 significant figures as %f", (value, expected) => {
	// Act
	const written = significant(value);

	// Assert
	expect(written).toBe(expected);
});
