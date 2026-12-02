import { expect, test } from "vitest";
import {
	defaultSpan,
	everyProblem,
	generateTimesteps,
	isSameAxis,
	isSameTimestep,
	spanOf,
	stepWords,
	timestepLabel,
} from "./timesteps";
import { axisProblem } from "./utils";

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

test.each([
	["309 nines", "9".repeat(309)],
	["one past the safe integers", "9007199254740993"],
	["1.5", "1.5"],
	["0", "0"],
	["nothing", ""],
])("an every of %s is refused", (_name, every) => {
	// Arrange

	// Act
	const problem = everyProblem(every, "hours");

	// Assert
	expect(problem).toBe("Enter a whole number of hours of at least 1.");
});

test("an every past the largest number is a problem, not an error", () => {
	// Arrange
	const span = { ...defaultSpan(), connector: "until" as const };

	// Act
	const problem = axisProblem({ ...span, every: "9".repeat(309) });

	// Assert
	expect(problem).toBe("Enter a whole number of hours of at least 1.");
});

test("a minute step off the list is refused", () => {
	// Arrange

	// Act
	const problem = everyProblem("7", "minutes");

	// Assert
	expect(problem).toBe("Enter 1, 5, 10, 15, 20 or 30 minutes.");
});

test.each([
	["minutes", "Enter a whole number of minutes of at least 1."],
	["hours", "Enter a whole number of hours of at least 1."],
	["days", "Enter a whole number of days of at least 1."],
	["months", "Enter a whole number of months of at least 1."],
	["years", "Enter a whole number of years of at least 1."],
] as const)(
	"a bad every in %s names the unit in a whole message",
	(unit, message) => {
		// Arrange

		// Act
		const problem = everyProblem("x", unit);

		// Assert
		expect(problem).toBe(message);
	},
);

test.each([
	["2", "hours", "every 2 hours"],
	["2", "years", "every 2 years"],
	["5", "minutes", "every 5 minutes"],
])("%s %s reads as %s", (every, unit, words) => {
	// Arrange

	// Act
	const text = stepWords(every, unit as "hours");

	// Assert
	expect(text).toBe(words);
});

test("labels with a sub-millisecond fraction have no span", () => {
	// Arrange
	const labels = ["2027-01-01 00:00:00.0001", "2027-01-01 01:00:00.0001"];

	// Act
	const span = spanOf(labels);

	// Assert
	expect(span).toBeUndefined();
});

test("labels on whole minutes keep a span that regenerates them", () => {
	// Arrange
	const labels = ["2027-01-01 00:00", "2027-01-01 01:00", "2027-01-01 02:00"];

	// Act
	const span = spanOf(labels);

	// Assert
	expect(span && isSameAxis(generateTimesteps(span), labels)).toBe(true);
});

test.each([
	["2019-01-01T00:00:00+00:00", "2019-01-01 00:00Z", true],
	["2019-01-01 00:00+0100", "2019-01-01T00:00:00+01:00", true],
	["2019-01-01 10:00+01:00", "2019-01-01 09:00Z", false],
	["2019-01-01 00:00Z", "2019-01-01 00:00", false],
])(
	"%s and %s name the same timestep as the server reads them: %s",
	(first, second, same) => {
		// Act
		const result = isSameTimestep(first, second);

		// Assert
		expect(result).toBe(same);
	},
);

test("labels are matched by their text groups, so a date no calendar holds matches its other spelling", () => {
	// Act
	const result = isSameTimestep("2030-02-30T00:00:00", "2030-02-30 00:00");

	// Assert
	expect(result).toBe(true);
});

test.each([
	["٢٠١٩-٠١-٠١T٠٠:٠٠", "٢٠١٩-٠١-٠١ ٠٠:٠٠", true],
	["٢٠١٩-٠١-٠١ ٠٠:٠٠", "2019-01-01 00:00", false],
])(
	"labels in other decimal digits are read as the server reads them: %s and %s, %s",
	(first, second, same) => {
		// Act
		const result = isSameTimestep(first, second);

		// Assert
		expect(result).toBe(same);
	},
);
