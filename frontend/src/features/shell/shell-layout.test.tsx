import { expect, test } from "vitest";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";

test("the root sends the browser to the projects page", async () => {
	// Arrange
	const location = "/";

	// Act
	const { router } = await renderWithRouter({ initialLocation: location });

	// Assert
	expect(router.state.location.pathname).toBe("/projects");
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
});

test("the breadcrumbs follow the route down to a network", async () => {
	// Arrange
	const location = "/projects/Iberia%202035/networks/iberia-base";

	// Act
	await renderWithRouter({ initialLocation: location });

	// Assert
	const trail = await screen.findByRole("navigation", { name: "breadcrumb" });
	expect(within(trail).getByRole("link", { name: "Projects" })).toHaveAttribute(
		"href",
		"/projects",
	);
	expect(
		within(trail).getByRole("link", { name: "Iberia 2035" }),
	).toHaveAttribute("href", "/projects/Iberia%202035");
	expect(within(trail).getByText("iberia-base")).toHaveAttribute(
		"aria-current",
		"page",
	);
});

test("the reserved project is shown as <No Project>, never by its token", async () => {
	// Arrange
	const location = "/projects/_unassigned";

	// Act
	await renderWithRouter({ initialLocation: location });

	// Assert
	const trail = await screen.findByRole("navigation", { name: "breadcrumb" });
	expect(within(trail).getByText("<No Project>")).toBeInTheDocument();
	expect(screen.queryByText("_unassigned")).not.toBeInTheDocument();
});

test("the theme toggle puts the dark class on the root and remembers it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Switch to dark theme" }),
	);

	// Assert
	expect(document.documentElement).toHaveClass("dark");
	expect(localStorage.getItem("theme")).toBe("dark");
	expect(
		screen.getByRole("button", { name: "Switch to light theme" }),
	).toBeInTheDocument();
});

test("an unknown path renders the not-found state inside the shell", async () => {
	// Arrange
	const location = "/nowhere";

	// Act
	await renderWithRouter({ initialLocation: location });

	// Assert
	expect(await screen.findByText("Page not found")).toBeInTheDocument();
	expect(screen.getByRole("link", { name: "Go to Projects" })).toHaveAttribute(
		"href",
		"/projects",
	);
	expect(
		screen.getByRole("navigation", { name: "breadcrumb" }),
	).toBeInTheDocument();
});
