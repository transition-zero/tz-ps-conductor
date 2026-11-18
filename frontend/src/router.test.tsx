import { afterEach, expect, test, vi } from "vitest";
import { renderWithRouter, screen, within } from "#/test/render";

afterEach(() => {
	vi.unstubAllEnvs();
});

test("the root under the base path sends the browser to the projects page under it", async () => {
	// Arrange
	vi.stubEnv("BASE_URL", "/tz-ps-composer/");

	// Act
	const { router } = await renderWithRouter({
		initialLocation: "/tz-ps-composer/",
	});

	// Assert
	expect(router.history.location.pathname).toBe("/tz-ps-composer/projects");
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
});

test("a deep route under the base path renders its page and links under the base path", async () => {
	// Arrange
	vi.stubEnv("BASE_URL", "/tz-ps-composer/");

	// Act
	await renderWithRouter({
		initialLocation:
			"/tz-ps-composer/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	const trail = await screen.findByRole("navigation", { name: "breadcrumb" });
	expect(within(trail).getByRole("link", { name: "Projects" })).toHaveAttribute(
		"href",
		"/tz-ps-composer/projects",
	);
	expect(
		within(trail).getByText("iberia-base").closest("[aria-current]"),
	).toHaveAttribute("aria-current", "page");
});
