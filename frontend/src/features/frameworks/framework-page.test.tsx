import { http } from "msw";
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
import { problemResponse } from "#/test/problem";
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
	const banner = within(screen.getByRole("banner"));
	expect(await banner.findByText("1.3.0")).toBeInTheDocument();
	expect(banner.queryByText("Component types")).not.toBeInTheDocument();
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

test("a framework this deployment lacks renders the not-found state naming it", async () => {
	// Arrange
	const missing = () =>
		problemResponse(404, "framework-not-found", "no framework 'calliope'");
	server.use(
		http.get("*/frameworks/:framework", missing),
		http.get("*/frameworks/:framework/component-types", missing),
	);

	// Act
	await renderWithRouter({ initialLocation: "/frameworks/calliope" });

	// Assert
	expect(await screen.findByText("Framework not found")).toBeInTheDocument();
	expect(
		screen.getByText("calliope", {
			selector: "[data-slot=empty-description]",
		}),
	).toBeInTheDocument();
});
