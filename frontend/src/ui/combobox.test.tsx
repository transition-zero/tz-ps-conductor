import { expect, test } from "vitest";
import { renderWithQuery, screen } from "@/test/render";
import { Combobox, ComboboxInput, ComboboxTrigger } from "@/ui/combobox";

test("a trigger keeps the name its label gives it", () => {
	// Act
	renderWithQuery(
		<Combobox items={["a"]}>
			<label htmlFor="value">Value</label>
			<ComboboxTrigger id="value">a</ComboboxTrigger>
		</Combobox>,
	);

	// Assert
	expect(screen.getByRole("combobox", { name: "Value" })).toBeVisible();
});

test("an input's own trigger, which no label names, is named Show options", () => {
	// Act
	renderWithQuery(
		<Combobox items={["a"]}>
			<ComboboxInput aria-label="Bus" />
		</Combobox>,
	);

	// Assert
	expect(screen.getByRole("button", { name: "Show options" })).toBeVisible();
});
