import { expect, test } from "vitest";
import { RESULTS_TABS } from "#/features/product-tips/events";
import { readRunPageSearch } from "./run-page";

test.each(RESULTS_TABS)(
	"the run page opens on the %s tab it can also track",
	(tab) => {
		// Act
		const search = readRunPageSearch({ tab });

		// Assert
		expect(search).toEqual({ tab });
	},
);
