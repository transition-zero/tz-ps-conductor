import { expect, test } from "vitest";
import { renderWithQuery, screen } from "#/test/render";
import { Badge } from "./badge";
import { Button } from "./button";
import { Checkbox } from "./checkbox";
import { Tabs, TabsList, TabsTrigger } from "./tabs";

test("a link button and a link badge take the link colour, not the main action's", () => {
	// Arrange
	renderWithQuery(
		<>
			<Button variant="link">Open</Button>
			<Badge variant="link">v2</Badge>
		</>,
	);

	// Assert
	for (const element of [screen.getByRole("button"), screen.getByText("v2")]) {
		expect(element).toHaveClass("text-link");
		expect(element).not.toHaveClass("text-primary");
	}
});

test("a line tab underlines the selected tab in the text colour, not the link colour", () => {
	// Arrange
	renderWithQuery(
		<Tabs defaultValue="overview">
			<TabsList variant="line">
				<TabsTrigger value="overview">Overview</TabsTrigger>
			</TabsList>
		</Tabs>,
	);

	// Assert
	expect(screen.getByRole("tab")).toHaveClass("after:bg-foreground");
	expect(screen.getByRole("tab")).not.toHaveClass("after:bg-link");
});

test("a checked check box fills with the link colour, not the main action's", () => {
	// Arrange
	renderWithQuery(<Checkbox defaultChecked aria-label="Include" />);

	// Assert
	const box = screen.getByRole("checkbox");
	expect(box).toHaveClass("data-checked:bg-link");
	expect(box).not.toHaveClass("data-checked:bg-primary");
});
