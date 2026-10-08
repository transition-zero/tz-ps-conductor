import { expect, test } from "vitest";
import { getListFrameworksMockHandler } from "#/sdk/generated/registry/registry.msw";
import { framework, frameworkPage } from "#/test/fixtures";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

function trail() {
	return within(screen.getByRole("navigation", { name: "breadcrumb" }));
}

async function optionNames() {
	return (await screen.findAllByRole("option")).map(
		(option) => option.textContent,
	);
}

test("the root crumb's switcher offers both sections and opens each", async () => {
	// Arrange
	server.use(getListFrameworksMockHandler(frameworkPage([framework("PyPSA")])));
	const { router } = await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await trail().findByRole("button", { name: "Switch section" }),
	);
	const fromProjects = await optionNames();
	await userEvent.click(screen.getByRole("option", { name: "Frameworks" }));

	// Assert
	expect(fromProjects).toEqual(["Projects (current)", "Frameworks"]);
	expect(
		await screen.findByRole("heading", { name: "Frameworks" }),
	).toBeInTheDocument();
	expect(router.state.location.pathname).toBe("/frameworks");
	await waitFor(() =>
		expect(screen.queryByRole("option")).not.toBeInTheDocument(),
	);

	// Act
	await userEvent.click(
		trail().getByRole("button", { name: "Switch section" }),
	);
	const fromFrameworks = await optionNames();
	await userEvent.click(screen.getByRole("option", { name: "Projects" }));

	// Assert
	expect(fromFrameworks).toEqual(["Projects", "Frameworks (current)"]);
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
	expect(router.state.location.pathname).toBe("/projects");
});

test("on a section's own page, clicking its crumb opens the switcher", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(await trail().findByText("Projects"));

	// Assert
	expect(await optionNames()).toEqual(["Projects (current)", "Frameworks"]);
});

test("below a section's page, its crumb links back to it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/frameworks/PyPSA" });

	// Assert
	expect(
		await trail().findByRole("link", { name: "Frameworks" }),
	).toHaveAttribute("href", "/frameworks");
});
