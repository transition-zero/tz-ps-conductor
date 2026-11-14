import { expect, test } from "vitest";
import {
	type CostInputs,
	type CostPart,
	calculateCost,
	significant,
	snapshotCount,
	unitChoices,
} from "./cost-calculation";

const PART: CostPart = {
	overnight: 2000,
	unitFactor: 1000,
	lifetime: 30,
	fom: { percent: 0 },
};

const BASE: CostInputs = { rate: 0.05, parts: [PART] };

function costOf({
	part,
	...inputs
}: Partial<Omit<CostInputs, "parts">> & { part?: Partial<CostPart> }) {
	const result = calculateCost({
		...BASE,
		...inputs,
		parts: [{ ...PART, ...part }],
	});
	if ("error" in result) {
		throw new Error(result.error);
	}
	return result;
}

test("2000 per kW at 0.05 over 30 years is 130,102.87 per MW a year, unrounded", () => {
	// Act
	const result = costOf({});

	// Assert
	expect(result.parts[0]?.annuity).toBeCloseTo(0.0650514, 7);
	expect(result.value).toBe(130102.87016055314);
});

test("the value written keeps every digit the sum gives", () => {
	// Act
	const result = costOf({ part: { overnight: 400, lifetime: 25 } });

	// Assert
	expect(result.value).toBe(28380.98291969184);
});

test("FOM as a percentage of the overnight cost is added to the annuity", () => {
	// Act
	const result = costOf({ part: { fom: { percent: 2 } } });

	// Assert
	expect(result.annual).toBeCloseTo(2_000_000 * (0.0650514351 + 0.02), 0);
	expect(result.value).toBeCloseTo(170102.87016055314, 6);
});

test("FOM as an amount per unit a year is scaled by the unit and added", () => {
	// Act
	const result = costOf({ part: { fom: { amount: 40 } } });

	// Assert
	expect(result.value).toBeCloseTo(170102.87016055314, 6);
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

test("a storage field also offers each energy unit times Max Hours", () => {
	// Act
	const choices = unitChoices("currency/MW", { maxHours: true });

	// Assert
	expect(
		choices.map((choice) => [choice.label, choice.factor, choice.byMaxHours]),
	).toEqual([
		["kW", 1000, undefined],
		["MW", 1, undefined],
		["kWh × Max Hours", 1000, true],
		["MWh × Max Hours", 1, true],
	]);
});

test("a unit that is not a power offers no Max Hours choice", () => {
	// Act
	const choices = unitChoices("currency/MVA", { maxHours: true });

	// Assert
	expect(choices.map((choice) => choice.label)).toEqual(["kVA", "MVA"]);
});

test("a field whose unit names no per-M quantity offers only its own unit", () => {
	// Act
	const choices = unitChoices("currency/km");

	// Assert
	expect(choices).toEqual([{ label: "km", factor: 1, unit: "km" }]);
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
	expect(result.value).toBeCloseTo(15612344.419266377, 6);
});

test("the horizon scales the cost by timesteps over 8760", () => {
	// Act
	const result = costOf({ timesteps: 168 });

	// Assert
	expect(result.horizon).toBeCloseTo(168 / 8760, 12);
	expect(result.value).toBeCloseTo(2495.1235373, 6);
});

test("a network with no time axis solves one snapshot", () => {
	// Act
	const count = snapshotCount([]);

	// Assert
	expect(count).toBe(1);
});

test("a lifetime of 0 is refused with the reason", () => {
	// Act
	const result = calculateCost({ ...BASE, parts: [{ ...PART, lifetime: 0 }] });

	// Assert
	expect(result).toEqual({ error: "Lifetime must be more than 0 years." });
});

test("a cost too large to hold is refused with the reason", () => {
	// Act
	const result = calculateCost({
		...BASE,
		parts: [{ ...PART, overnight: 1e306 }],
	});

	// Assert
	expect(result).toEqual({ error: "The cost is too large." });
});

test("a rate of -1 or less is refused with the reason", () => {
	// Act
	const result = calculateCost({ ...BASE, rate: -1 });

	// Assert
	expect(result).toEqual({ error: "Discount rate must be more than -1." });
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

const INVERTER: CostPart = {
	overnight: 170,
	unitFactor: 1000,
	lifetime: 10,
	fom: { percent: 0 },
};
const STORAGE: CostPart = {
	overnight: 150,
	unitFactor: 1000,
	byMaxHours: true,
	lifetime: 25,
	fom: { percent: 0 },
};

test("a cost of one part is the cost the single-part inputs gave", () => {
	// Act
	const result = calculateCost({ rate: 0.05, parts: [PART] });

	// Assert
	expect(result).toMatchObject({ value: 130102.87016055314 });
});

test("two parts with different lifetimes sum their own annuities", () => {
	// Act
	const result = calculateCost({
		rate: 0.05,
		parts: [INVERTER, STORAGE],
		maxHours: 4,
	});

	// Assert
	const inverter = (170_000 * 0.05) / (1 - 1.05 ** -10);
	const storage = ((150_000 * 0.05) / (1 - 1.05 ** -25)) * 4;
	expect(result).toMatchObject({
		annual: expect.closeTo(inverter + storage, 6),
	});
	expect(result).toMatchObject({
		value: expect.closeTo(inverter + storage, 6),
	});
});

test("a per kWh x Max Hours part scales by the Max Hours of the row", () => {
	// Arrange
	const rate = 0;
	const parts = [{ ...STORAGE, lifetime: 1 }];

	// Act
	const four = calculateCost({ rate, parts, maxHours: 4 });
	const eight = calculateCost({ rate, parts, maxHours: 8 });

	// Assert
	expect(four).toMatchObject({ value: 600_000 });
	expect(eight).toMatchObject({ value: 1_200_000 });
});

test("a part's FOM amount per kWh is scaled by Max Hours too", () => {
	// Act
	const result = calculateCost({
		rate: 0,
		parts: [{ ...STORAGE, lifetime: 1, overnight: 0, fom: { amount: 10 } }],
		maxHours: 4,
	});

	// Assert
	expect(result).toMatchObject({ value: 40_000 });
});

test("a per Max Hours part with no Max Hours above 0 is refused with the reason", () => {
	// Act
	const result = calculateCost({ rate: 0.05, parts: [STORAGE], maxHours: 0 });

	// Assert
	expect(result).toEqual({ error: "Max Hours must be more than 0." });
});

test("a part with a lifetime of 0 is refused whichever part it is", () => {
	// Act
	const result = calculateCost({
		rate: 0.05,
		parts: [INVERTER, { ...STORAGE, lifetime: 0 }],
		maxHours: 4,
	});

	// Assert
	expect(result).toEqual({ error: "Lifetime must be more than 0 years." });
});
