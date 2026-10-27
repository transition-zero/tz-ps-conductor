import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListFrameworksMockHandler } from "#/sdk/generated/registry/registry.msw";
import { framework, frameworkPage } from "#/test/fixtures";
import { renderWithRouter, screen, within } from "#/test/render";
import { server } from "#/test/server";

test("the frameworks page lists each framework, linking to its page", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler(
			frameworkPage([
				framework("PyPSA", { version: "1.3.0", component_type_count: 15 }),
				framework("Toy", { version: null, component_type_count: 2 }),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/frameworks" });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Frameworks" }),
	).toBeInTheDocument();
	const pypsa = await screen.findByTestId(gridTestId.rowNode("PyPSA"));
	expect(within(pypsa).getByRole("link", { name: "PyPSA" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA",
	);
	expect(
		screen.getByTestId(gridTestId.cell("PyPSA", "version")),
	).toHaveTextContent("1.3.0");
	expect(
		screen.getByTestId(gridTestId.cell("PyPSA", "component_types")),
	).toHaveTextContent("15");
	expect(
		within(screen.getByTestId(gridTestId.rowNode("Toy"))).getByRole("link", {
			name: "Toy",
		}),
	).toHaveAttribute("href", "/frameworks/Toy");
	expect(
		screen.getByTestId(gridTestId.cell("Toy", "version")),
	).toHaveTextContent("—");
	expect(screen.getAllByText("2 frameworks installed")).toHaveLength(1);
	expect(
		within(screen.getByRole("main")).getByText("2 frameworks installed"),
	).toBeInTheDocument();
});
