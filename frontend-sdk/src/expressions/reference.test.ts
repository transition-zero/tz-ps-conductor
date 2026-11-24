import { expect, test } from "vitest";
import { referenceAt } from "./reference";

const TEXT = 'Generator.p + supply(Generator[carrier="gas"])';
const CALL = 'supply(Generator[carrier="gas"])';

test.each([
	[16, CALL],
	[23, CALL],
])(
	"with the cursor at %d, on a measure's name, the reading is the whole call",
	(cursor, text) => {
		// Arrange
		const at = cursor;

		// Act
		const reference = referenceAt(TEXT, at, "derived");

		// Assert
		expect(reference?.text).toBe(text);
	},
);

test("with the cursor before the measure, the reading is the reference before it", () => {
	// Arrange
	const at = 13;

	// Act
	const reference = referenceAt(TEXT, at, "derived");

	// Assert
	expect(reference?.text).toBe("Generator.p");
});
