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
	expect(
		within(trail).getByText("iberia-base").closest("[aria-current]"),
	).toHaveAttribute("aria-current", "page");
});

test("on a type's page only the project's crumb shrinks to fit, and the network's and type's are capped", async () => {
	// Arrange
	const location =
		"/projects/Iberia%202035/networks/iberia-base/components/generators";

	// Act
	await renderWithRouter({ initialLocation: location });

	// Assert
	const trail = await screen.findByRole("navigation", { name: "breadcrumb" });
	const project = within(trail)
		.getByRole("link", { name: "Iberia 2035" })
		.closest("li");
	const network = within(trail)
		.getByRole("link", { name: "iberia-base" })
		.closest("li");
	const crumbs = within(trail).getAllByRole("listitem");
	const type = crumbs[crumbs.length - 1];
	expect(project).toHaveClass("min-w-0");
	expect(project).not.toHaveClass("shrink-0");
	expect(network).toHaveClass("shrink-0", "max-w-[40%]");
	expect(type).toHaveClass("shrink-0", "max-w-[30%]");
});

test.each([
	["/projects", "Projects"],
	["/projects/Iberia%202035", "Iberia 2035"],
])(
	"on %s the crumb %s is marked as the current page",
	async (location, crumb) => {
		// Act
		await renderWithRouter({ initialLocation: location });

		// Assert
		const trail = await screen.findByRole("navigation", { name: "breadcrumb" });
		const text = await within(trail).findByText(crumb);
		expect(text.closest("[aria-current]")).toHaveAttribute(
			"aria-current",
			"page",
		);
	},
);

test.each(["/projects", "/projects/Iberia%202035"])(
	"on %s the breadcrumbs offer no way to a Frameworks section",
	async (location) => {
		// Act
		await renderWithRouter({ initialLocation: location });

		// Assert
		const trail = within(
			await screen.findByRole("navigation", { name: "breadcrumb" }),
		);
		expect(await trail.findByText("Projects")).toBeInTheDocument();
		expect(trail.queryByText("Frameworks")).not.toBeInTheDocument();
		expect(
			trail.queryByRole("button", { name: "Switch section" }),
		).not.toBeInTheDocument();
		expect(
			trail.queryByRole("button", { name: "Projects" }),
		).not.toBeInTheDocument();
	},
);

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

test("the theme toggle switches to the dark theme", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Switch to dark theme" }),
	);

	// Assert
	expect(
		screen.getByRole("button", { name: "Switch to light theme" }),
	).toBeInTheDocument();
});

test("the chosen theme survives a reload", async () => {
	// Arrange
	const { unmount } = await renderWithRouter({ initialLocation: "/projects" });
	await userEvent.click(
		await screen.findByRole("button", { name: "Switch to dark theme" }),
	);
	unmount();
	document.documentElement.className = "";

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Switch to light theme" }),
	).toBeInTheDocument();
});

test("hiding the rail moves the mark and the home link into the header", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Hide sidebar" }),
	);

	// Assert
	const rail = screen.getByRole("complementary");
	expect(within(rail).queryByRole("link", { name: "Composer" })).toBeNull();
	const header = screen.getByRole("banner");
	const home = within(header).getByRole("link", { name: "Composer" });
	expect(home.querySelector("svg")).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Show sidebar" }),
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
	expect(
		within(screen.getByRole("main")).getByRole("button", {
			name: "New project",
		}),
	).toBeInTheDocument();
});

test("the shell renders and its rail still toggles when localStorage throws", async () => {
	// Arrange
	const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	Object.defineProperty(globalThis, "localStorage", {
		get() {
			throw new DOMException("denied", "SecurityError");
		},
		configurable: true,
	});
	try {
		await renderWithRouter({ initialLocation: "/projects" });

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Hide sidebar" }),
		);

		// Assert
		expect(
			screen.getByRole("heading", { name: "Projects" }),
		).toBeInTheDocument();
		expect(screen.getByRole("complementary")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Show sidebar" }),
		).toBeInTheDocument();
	} finally {
		if (original) {
			Object.defineProperty(globalThis, "localStorage", original);
		} else {
			Reflect.deleteProperty(globalThis, "localStorage");
		}
	}
});
