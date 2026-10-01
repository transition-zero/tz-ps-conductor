import { expect, test } from "vitest";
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
	const generator = screen.getByRole("row", { name: /^Generator/ });
	expect(within(generator).getByRole("link")).toHaveAttribute(
		"href",
		"/frameworks/PyPSA/component-types/generators",
	);
	expect(within(generator).getByText("Power generator.")).toBeInTheDocument();
	expect(within(generator).getByText("64")).toBeInTheDocument();
	expect(
		within(screen.getByRole("row", { name: /^Bus/ })).getByRole("link"),
	).toHaveAttribute("href", "/frameworks/PyPSA/component-types/buses");
});
