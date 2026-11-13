import { getListNetworksMockHandler } from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { networkPage, project, projectPage } from "#/test/fixtures";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

function threeProjects() {
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("_unassigned"),
				project("Iberia 2035"),
				project("Java-Bali dispatch"),
			]),
		),
	);
}

test("typing in the project crumb's picker filters the projects", async () => {
	// Arrange
	threeProjects();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	await userEvent.click(screen.getByRole("button", { name: "Iberia 2035" }));

	// Act
	await userEvent.type(
		await screen.findByRole("combobox", { name: "Filter projects" }),
		"java",
	);

	// Assert
	expect(
		screen.getByRole("combobox", { name: "Filter projects" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("option", { name: "Java-Bali dispatch" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("option", { name: /Iberia 2035/ }),
	).not.toBeInTheDocument();
});

test("the project crumb's picker leaves out <No Project> while it holds no networks", async () => {
	// Arrange
	threeProjects();
	server.use(getListNetworksMockHandler(networkPage([])));
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Iberia 2035" }));

	// Assert
	expect(
		await screen.findByRole("option", { name: "Java-Bali dispatch" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("option", { name: "<No Project>" }),
	).not.toBeInTheDocument();
});

test("the project crumb's picker leaves out <No Project> while its listing loads", async () => {
	// Arrange
	threeProjects();
	server.use(
		http.get("*/projects/_unassigned/networks", async () => {
			await delay("infinite");
			return HttpResponse.json(networkPage([]));
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Iberia 2035" }));

	// Assert
	expect(
		await screen.findByRole("option", { name: "Java-Bali dispatch" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("option", { name: "<No Project>" }),
	).not.toBeInTheDocument();
});

test("picking a project in the picker opens it", async () => {
	// Arrange
	threeProjects();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	await userEvent.click(screen.getByRole("button", { name: "Iberia 2035" }));

	// Act
	await userEvent.click(
		await screen.findByRole("option", { name: "Java-Bali dispatch" }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Java-Bali dispatch" }),
	).toBeInTheDocument();
	await waitFor(() =>
		expect(
			screen.queryByRole("combobox", { name: "Filter projects" }),
		).not.toBeInTheDocument(),
	);
});

test("the picker marks the current project", async () => {
	// Arrange
	threeProjects();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Iberia 2035" }));

	// Assert
	expect(
		await screen.findByRole("option", { name: "Iberia 2035 (current)" }),
	).toHaveAttribute("data-checked", "true");
	expect(
		screen.getByRole("option", { name: "Java-Bali dispatch" }),
	).toHaveAttribute("data-checked", "false");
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
	await userEvent.click(screen.getByRole("button", { name: "Acme" }));

	// Assert
	await screen.findByRole("option", { name: "<No Project>" });
	const options = screen.getAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual([
		"<No Project>",
		"Acme (current)",
		"New project",
	]);
});

test("the picker's New project item opens the New project dialog", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Acme")]),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/Acme" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Acme" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "New project" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New project" }),
	).toBeInTheDocument();
	expect(screen.queryByRole("option")).not.toBeInTheDocument();
});

test("on a project's page, clicking its crumb opens the picker", async () => {
	// Arrange
	threeProjects();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(
		await within(
			screen.getByRole("navigation", { name: "breadcrumb" }),
		).findByText("Iberia 2035"),
	);

	// Assert
	expect(
		await screen.findByRole("combobox", { name: "Filter projects" }),
	).toBeInTheDocument();
});

test("the picker's popover is named after its trigger", async () => {
	// Arrange
	threeProjects();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Iberia 2035" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Switch project" }),
	).toBeInTheDocument();
});

test("the picker's list exposes no separator", async () => {
	// Arrange
	threeProjects();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Iberia 2035" }));

	// Assert
	const list = await screen.findByRole("listbox");
	expect(within(list).queryByRole("separator")).not.toBeInTheDocument();
});
