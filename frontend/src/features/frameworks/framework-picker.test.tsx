import { expect, test } from "vitest";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
	getListFrameworksMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import {
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	framework,
	frameworkPage,
} from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";
import { server } from "#/test/server";

function trail() {
	return within(screen.getByRole("navigation", { name: "breadcrumb" }));
}

test("the breadcrumbs on a type page read Frameworks, the framework, then the type", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler(frameworkPage([framework("PyPSA")])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(
			componentTypeDescription("Generator", "generators"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/frameworks/PyPSA/component-types/generators",
	});

	// Assert
	await screen.findByRole("heading", { name: "Generator" });
	expect(trail().getByRole("link", { name: "Frameworks" })).toHaveAttribute(
		"href",
		"/frameworks",
	);
	expect(trail().getByRole("link", { name: "PyPSA" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA",
	);
	expect(trail().getByText("Generator")).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(
		trail().queryByRole("link", { name: "Projects" }),
	).not.toBeInTheDocument();
});

test("with one framework installed the framework crumb has no picker", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler(frameworkPage([framework("PyPSA")])),
		getGetFrameworkMockHandler(framework("PyPSA")),
	);

	// Act
	await renderWithRouter({ initialLocation: "/frameworks/PyPSA" });

	// Assert
	await screen.findByRole("heading", { name: "PyPSA" });
	await trail().findByText("PyPSA");
	expect(
		trail().queryByRole("button", { name: "Switch framework" }),
	).not.toBeInTheDocument();
});

test("with more than one framework the picker lists them and opens the one picked", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler(
			frameworkPage([framework("PyPSA"), framework("Toy")]),
		),
		getGetFrameworkMockHandler(({ params }) =>
			framework(String(params.framework)),
		),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/frameworks/PyPSA",
	});

	// Act
	await userEvent.click(
		await trail().findByRole("button", { name: "Switch framework" }),
	);
	const options = (await screen.findAllByRole("option")).map(
		(option) => option.textContent,
	);
	await userEvent.click(screen.getByRole("option", { name: "Toy" }));

	// Assert
	expect(options).toEqual(["PyPSA (current)", "Toy"]);
	expect(
		await screen.findByRole("heading", { name: "Toy" }),
	).toBeInTheDocument();
	expect(router.state.location.pathname).toBe("/frameworks/Toy");
});
