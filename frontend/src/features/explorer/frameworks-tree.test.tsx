import { expect, test } from "vitest";
import { getListNetworksMockHandler } from "#/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "#/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
	getListFrameworksMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import {
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	framework,
	frameworkPage,
	network,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";
import { server } from "#/test/server";

function frameworksTree() {
	return within(screen.getByRole("navigation", { name: "Frameworks" }));
}

function twoFrameworks() {
	server.use(
		getListFrameworksMockHandler(
			frameworkPage([
				framework("PyPSA", { component_type_count: 2 }),
				framework("Toy", { component_type_count: 1 }),
			]),
		),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
	);
}

test("under Frameworks the rail lists the frameworks, and expanding one shows its types", async () => {
	// Arrange
	twoFrameworks();
	await renderWithRouter({ initialLocation: "/frameworks" });
	expect(
		await frameworksTree().findByRole("link", { name: "PyPSA" }),
	).toHaveAttribute("href", "/frameworks/PyPSA");
	expect(
		frameworksTree().queryByRole("link", { name: "Bus" }),
	).not.toBeInTheDocument();

	// Act
	await userEvent.click(
		frameworksTree().getByRole("button", { name: "Expand PyPSA" }),
	);

	// Assert
	expect(
		await frameworksTree().findByRole("link", { name: "Bus" }),
	).toHaveAttribute("href", "/frameworks/PyPSA/component-types/buses");
	expect(
		frameworksTree().getByRole("link", { name: "Generator" }),
	).toHaveAttribute("href", "/frameworks/PyPSA/component-types/generators");
	expect(
		screen.queryByRole("navigation", { name: "Projects" }),
	).not.toBeInTheDocument();
});

test("on a type's page the rail expands its framework and selects the type", async () => {
	// Arrange
	twoFrameworks();
	server.use(
		getGetFrameworkComponentTypeMockHandler(
			componentTypeDescription("Generator", "generators"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/frameworks/PyPSA/component-types/generators",
	});

	// Assert
	const typeLink = await frameworksTree().findByRole("link", {
		name: "Generator",
	});
	expect(typeLink).toHaveAttribute("data-active");
	expect(typeLink).toHaveAttribute("aria-current", "page");
	expect(
		frameworksTree().getByRole("link", { name: "Bus" }),
	).not.toHaveAttribute("data-active");
	expect(
		frameworksTree().getByRole("link", { name: "PyPSA" }),
	).not.toHaveAttribute("data-active");
	expect(
		frameworksTree().getByRole("button", { name: "Collapse PyPSA" }),
	).toHaveAttribute("aria-expanded", "true");
	expect(
		frameworksTree().getByRole("button", { name: "Expand Toy" }),
	).toHaveAttribute("aria-expanded", "false");
});

test.each([
	"/projects",
	"/projects/Iberia%202035",
	"/projects/Iberia%202035/networks/iberia-base",
])("on %s the rail is the project tree", async (location) => {
	// Arrange
	twoFrameworks();
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getListNetworksMockHandler(
			networkPage([network("Iberia 2035", "iberia-base")]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: location });

	// Assert
	const projects = within(
		await screen.findByRole("navigation", { name: "Projects" }),
	);
	expect(
		await projects.findByRole("link", { name: "Iberia 2035" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("navigation", { name: "Frameworks" }),
	).not.toBeInTheDocument();
});

test("a framework's count of types is grouped, and names its noun for a screen reader", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler(
			frameworkPage([
				framework("PyPSA", { component_type_count: 1234 }),
				framework("Toy", { component_type_count: 1 }),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/frameworks" });

	// Assert
	expect(
		await frameworksTree().findByText(
			(_, element) => element?.textContent === "1,234 component types",
		),
	).toBeInTheDocument();
	expect(
		frameworksTree().getByText(
			(_, element) => element?.textContent === "1 component type",
		),
	).toBeInTheDocument();
});
