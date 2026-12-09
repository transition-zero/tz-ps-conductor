import { expect, test } from "vitest";
import { entryColours } from "@/components/chart";

test("one entry takes the accent and Other the faint colour", () => {
	// Act
	const single = entryColours(1);
	const withOther = entryColours(14, true);

	// Assert
	expect(single).toEqual(["var(--brand)"]);
	expect(withOther.slice(0, 2)).toEqual(["var(--chart-1)", "var(--chart-2)"]);
	expect(withOther[12]).toBe("var(--chart-1)");
	expect(withOther[13]).toBe("var(--foreground-faint)");
});
