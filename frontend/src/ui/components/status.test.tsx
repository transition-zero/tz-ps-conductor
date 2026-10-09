import { expect, test } from "vitest";
import { render, screen } from "#/test/render";
import { StatusPill } from "./status";

test("a className on a status pill replaces the classes it clashes with", () => {
	// Arrange
	render(
		<StatusPill tone="neutral" className="h-8 px-4">
			Queued
		</StatusPill>,
	);

	// Act
	const pill = screen.getByText("Queued");

	// Assert
	expect(pill).toHaveClass("h-8", "px-4");
	expect(pill).not.toHaveClass("h-6");
	expect(pill).not.toHaveClass("px-2");
});
