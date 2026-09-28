import { expect, test } from "vitest";
import { renderWithQuery, screen } from "#/test/render";
import { ShellPending } from "./shell-pending";

test("the pending state announces that the page is loading", () => {
	// Act
	renderWithQuery(<ShellPending />);

	// Assert
	expect(screen.getByRole("status", { name: "Loading" })).toBeInTheDocument();
});
