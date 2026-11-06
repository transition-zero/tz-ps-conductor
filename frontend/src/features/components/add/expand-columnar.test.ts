import { describe, expect, test } from "vitest";
import { expandColumnar } from "./expand-columnar";

describe("expandColumnar", () => {
	test("gives a record per name, sharing a value that is not a list", () => {
		// Act
		const records = expandColumnar({
			name: ["G1", "G2"],
			bus: "north",
			p_nom: [100, 250],
		});

		// Assert
		expect(records).toEqual([
			{ name: "G1", bus: "north", p_nom: 100 },
			{ name: "G2", bus: "north", p_nom: 250 },
		]);
	});
});
