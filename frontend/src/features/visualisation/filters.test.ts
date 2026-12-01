import { tokenStream } from "@tz-ps-conductor/sdk/expressions/syntax";
import { expect, test, vi } from "vitest";
import { DEFAULT_CHARTS } from "@/features/visualisation/constants";
import { isFilterable } from "@/features/visualisation/filters";

vi.mock(
	"@tz-ps-conductor/sdk/expressions/syntax",
	async (original: () => Promise<Record<string, unknown>>) => {
		const actual = await original();
		return {
			...actual,
			tokenStream: vi.fn(actual.tokenStream as typeof tokenStream),
		};
	},
);

test("a formula asked about again is not parsed again", () => {
	// Arrange
	const card = {
		...DEFAULT_CHARTS[0],
		componentType: "Generator",
		value: { expression: "Generator.p_nom * 2" },
	} as (typeof DEFAULT_CHARTS)[number];
	const first = isFilterable(card, "PyPSA");
	vi.mocked(tokenStream).mockClear();

	// Act
	const again = isFilterable({ ...card }, "PyPSA");

	// Assert
	expect([first, again]).toEqual([true, true]);
	expect(tokenStream).not.toHaveBeenCalled();
});
