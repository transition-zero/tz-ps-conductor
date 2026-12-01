import { expect, test } from "vitest";
import { SeriesField } from "@/features/component-panel/series-field";
import { renderWithQuery, screen } from "@/test/render";

test("a series whose length is not known yet reads as a time series, with no count", () => {
	// Arrange / Act
	renderWithQuery(<SeriesField steps={Number.NaN} label="p_max_pu" />);

	// Assert
	expect(screen.getByText("Time series")).toBeVisible();
	expect(screen.queryByText(/NaN/)).toBeNull();
});
