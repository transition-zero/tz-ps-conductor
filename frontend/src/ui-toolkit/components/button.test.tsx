import { expect, test } from "vitest";
import { renderWithQuery, screen } from "#/test/render";
import { Button } from "./button";

test("sm is the 26px control and md the 40px one", () => {
	// Arrange
	renderWithQuery(
		<>
			<Button size="sm">Small</Button>
			<Button size="md">Medium</Button>
			<Button>Default</Button>
		</>,
	);

	// Act
	const small = screen.getByRole("button", { name: "Small" });
	const medium = screen.getByRole("button", { name: "Medium" });
	const fallback = screen.getByRole("button", { name: "Default" });

	// Assert
	expect(small).toHaveClass("h-control-sm");
	expect(medium).toHaveClass("h-control");
	expect(fallback).toHaveClass("h-control");
});

test("lg is not a size", () => {
	// Arrange
	// @ts-expect-error the toolkit has two control sizes
	const element = <Button size="lg">Large</Button>;

	// Act
	renderWithQuery(element);

	// Assert
	expect(screen.getByRole("button", { name: "Large" })).not.toHaveClass("h-10");
});
