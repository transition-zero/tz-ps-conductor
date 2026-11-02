import { expect, test } from "vitest";
import { renderWithQuery, screen } from "#/test/render";
import { Badge } from "./badge";
import { Button } from "./button";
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

test("a line tab underlines the selected tab in the link colour", () => {
	// Arrange
	renderWithQuery(
		<Tabs defaultValue="overview">
			<TabsList variant="line">
				<TabsTrigger value="overview">Overview</TabsTrigger>
			</TabsList>
		</Tabs>,
	);

	// Assert
	expect(screen.getByRole("tab")).toHaveClass("after:bg-link");
});
