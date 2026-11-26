import { expect, test } from "vitest";
import { formatTick } from "@/components/chart/format";
import { i18n } from "@/i18n";

test.each([
	[0, "0"],
	[6000, "6k"],
	[1_200_000, "1.2M"],
	[999_960, "1M"],
	[-2500, "-2.5k"],
	[0.001, "0.001"],
	[0.003, "0.003"],
	[2.5, "2.5"],
	[250, "250"],
])("a tick of %d prints %s", (value, printed) => {
	// Act
	const tick = formatTick(i18n, value);

	// Assert
	expect(tick).toBe(printed);
});
