import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import {
	componentTypeSummary,
	componentTypeSummaryPage,
	framework,
} from "#/test/fixtures";
import { renderWithRouter, screen, within } from "#/test/render";
import { server } from "#/test/server";

test("the framework page lists its component types, each linking to its page", async () => {
	// Arrange
	server.use(
		getGetFrameworkMockHandler(framework("PyPSA", { version: "1.3.0" })),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses", {
					description: "Electrically fundamental node of the network.",
					field_count: 31,
				}),
				componentTypeSummary("Generator", "generators", {
					description: "Power generator.",
					field_count: 64,
				}),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/frameworks/PyPSA" });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "PyPSA" }),
	).toBeInTheDocument();
	expect(screen.getByText("1.3.0")).toBeInTheDocument();
	const generator = await screen.findByTestId(gridTestId.rowNode("generators"));
	expect(within(generator).getByRole("link")).toHaveAttribute(
		"href",
		"/frameworks/PyPSA/component-types/generators",
	);
	expect(within(generator).getByText("Power generator.")).toBeInTheDocument();
	expect(within(generator).getByText("64")).toBeInTheDocument();
	expect(
		within(screen.getByTestId(gridTestId.rowNode("buses"))).getByRole("link"),
	).toHaveAttribute("href", "/frameworks/PyPSA/component-types/buses");
});
