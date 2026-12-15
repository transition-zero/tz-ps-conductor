import { expect, test } from "vitest";
import { renderWithQuery, screen, userEvent } from "@/test/render";
import { NewNetworkButton } from "./new-network-button";

test("the menu offers Import, then Blank, then Copy", async () => {
	// Arrange
	renderWithQuery(<NewNetworkButton />);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to create a network" }),
	);

	// Assert
	const items = await screen.findAllByRole("menuitem");
	expect(items.map((item) => item.textContent)).toEqual([
		"Import a network…",
		"Blank network",
		"Copy a network…",
	]);
});
