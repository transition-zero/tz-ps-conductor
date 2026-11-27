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
	[999.7, "1k"],
])("a tick of %d prints %s", (value, printed) => {
	// Act
	const tick = formatTick(i18n, value);

	// Assert
	expect(tick).toBe(printed);
});

test.each([
	[1000, 10, "1k"],
	[1010, 10, "1.01k"],
	[1020, 10, "1.02k"],
	[200_000, 200_000, "200k"],
	[1_200_000, 200_000, "1.2M"],
	[0.003, 0.002, "0.003"],
	[6000, 1000, "6k"],
])("a tick of %d at steps of %d prints %s", (value, step, printed) => {
	// Act
	const tick = formatTick(i18n, value, step);

	// Assert
	expect(tick).toBe(printed);
});

test.each([
	[1e-101, undefined],
	[3e-101, 2e-101],
])("a tick of %d prints without throwing", (value, step) => {
	// Act
	const tick = formatTick(i18n, value, step);

	// Assert
	expect(tick).toBe("0");
});
