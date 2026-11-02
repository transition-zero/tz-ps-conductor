import { expect, test } from "vitest";
import { getGetFrameworkMockHandler } from "#/sdk/generated/registry/registry.msw";
import { framework } from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";
import { server } from "#/test/server";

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

test.each([
	["/projects", "Projects"],
	["/projects/Iberia%202035", "Iberia 2035"],
	["/frameworks/PyPSA", "PyPSA"],
])(
	"on %s the crumb %s is marked as the current page",
	async (location, crumb) => {
		// Arrange
		server.use(getGetFrameworkMockHandler(framework("PyPSA")));

		// Act
		await renderWithRouter({ initialLocation: location });

		// Assert
		const trail = await screen.findByRole("navigation", { name: "breadcrumb" });
		expect(await within(trail).findByText(crumb)).toHaveAttribute(
			"aria-current",
			"page",
		);
	},
);

test.each(["/projects", "/projects/Iberia%202035", "/frameworks/PyPSA"])(
	"on %s the breadcrumbs offer no way to a Frameworks section",
	async (location) => {
		// Arrange
		server.use(getGetFrameworkMockHandler(framework("PyPSA")));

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

test("the collapsed rail keeps the mark and the home link's name", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Hide sidebar" }),
	);

	// Assert
	const rail = screen.getByRole("complementary");
	const home = within(rail).getByRole("link", { name: "Composer" });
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
