import { expect, test } from "vitest";
import { getListProjectsMockHandler } from "#/sdk/generated/projects/projects.msw";
import { project, projectPage } from "#/test/fixtures";
import { renderWithRouter, screen, userEvent } from "#/test/render";
import { server } from "#/test/server";

test("the project crumb's picker filters the projects and opens the one picked", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("_unassigned"),
				project("Iberia 2035"),
				project("Java-Bali dispatch"),
			]),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Switch project" }));
	await userEvent.type(
		await screen.findByRole("combobox", { name: "Filter projects" }),
		"java",
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Java-Bali dispatch" }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Java-Bali dispatch" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("option", { name: "Iberia 2035" }),
	).not.toBeInTheDocument();
});

test("the picker lists the reserved project as <No Project>", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("Acme"), project("_unassigned")]),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/Acme" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Switch project" }));

	// Assert
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual([
		"<No Project>",
		"Acme",
	]);
});
