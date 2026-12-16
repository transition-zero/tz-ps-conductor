import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
	getListProjectsResponseMock,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { beforeEach, expect, test } from "vitest";
import { overviewReads } from "@/test/overview-reads";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

beforeEach(() => {
	overviewReads();
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
				framework: "PyPSA",
				version_id: "v1",
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: 1,
				title: "",
			}),
		),
		getListNetworksMockHandler({
			items: ["zonal 2030", "zonal 2030 storage", "zonal 2019"].map((name) =>
				getGetNetworkResponseMock({ project: "gb", name }),
			),
		}),
		getListProjectsMockHandler(
			getListProjectsResponseMock({
				items: ["gb", "Aurelia · small demo networks"].map((name) =>
					getGetProjectResponseMock({ name }),
				),
			}),
		),
	);
});

function menuItems() {
	return within(screen.getByRole("menu"))
		.getAllByRole("menuitem")
		.map((item) => item.textContent);
}

test("typing 2030 in the network switcher leaves the two 2030 networks", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal%202030",
	});
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Network zonal 2030, switch network",
		}),
	);
	await screen.findByRole("menuitem", { name: "zonal 2019" });

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search networks" }),
		"2030",
	);

	// Assert
	expect(menuItems()).toEqual([
		"zonal 2030",
		"zonal 2030 storage",
		"All networks in this project",
	]);
});

test.each([
	[
		"Network zonal 2030, switch network",
		"Search networks",
		"No networks match “hydro”",
	],
	[
		"Project gb, switch project",
		"Search projects",
		"No projects match “hydro”",
	],
])(
	"%s says so when nothing matches the search",
	async (button, search, empty) => {
		// Arrange
		await renderWithRouter({
			initialLocation: "/projects/gb/networks/zonal%202030",
		});
		await userEvent.click(await screen.findByRole("button", { name: button }));
		await screen.findAllByRole("menuitem");

		// Act
		await userEvent.type(
			screen.getByRole("searchbox", { name: search }),
			"hydro",
		);

		// Assert
		expect(await screen.findByText(empty)).toBeVisible();
	},
);

test("the network crumb holds the full name as its tooltip", async () => {
	// Act
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal%202030",
	});

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Network zonal 2030, switch network",
		}),
	).toHaveAttribute("title", "zonal 2030");
});

test("picking another network from its map opens that network's map", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal%202030/map",
	});
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Network zonal 2030, switch network",
		}),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "zonal 2019" }),
	);

	// Assert
	expect(router.state.location.pathname).toBe(
		"/projects/gb/networks/zonal 2019/map",
	);
});

test("the project switcher lists the projects and opens the one chosen", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Project gb, switch project" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: "Aurelia · small demo networks",
		}),
	);

	// Assert
	expect(router.state.location.pathname).toBe(
		"/projects/Aurelia · small demo networks",
	);
});

test("inside a network the project switcher lists the projects and All projects", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Project gb, switch project" }),
	);
	await screen.findByRole("menuitem", { name: "gb" });

	// Assert
	expect(menuItems()).toEqual([
		"gb",
		"Aurelia · small demo networks",
		"All projects",
	]);
});

test("the version badge reads the current version's number", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });

	// Assert
	expect(await screen.findByText("V1")).toBeVisible();
});

test("outside a network the bar names Conductor over the Home, Projects and Networks tabs", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	const tabs = within(screen.getByRole("navigation", { name: "Workspace" }));
	expect(screen.getByRole("link", { name: "Conductor" })).toHaveAttribute(
		"href",
		"/",
	);
	expect(
		tabs
			.getAllByRole("link")
			.map((link) => [link.textContent, link.getAttribute("aria-current")]),
	).toEqual([
		["Home", "page"],
		["Projects", null],
		["Networks", null],
	]);
});

test("Documentation links to the wiki in a new tab", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	const link = await screen.findByRole("link", {
		name: "Documentation (opens in a new tab)",
	});
	expect(link).toHaveAttribute(
		"href",
		"https://github.com/transition-zero/tz-ps-conductor/wiki",
	);
	expect(link).toHaveAttribute("target", "_blank");
});

test("the Conductor link home sends breadcrumb_used for home", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });

	// Act
	await userEvent.click(await screen.findByRole("link", { name: "Conductor" }));

	// Assert
	expect(track.mock.calls).toEqual([["breadcrumb_used", { part: "home" }]]);
});

test.each([
	[
		"Project gb, switch project",
		"Aurelia · small demo networks",
		"project_switcher",
	],
	["Project gb, switch project", "All projects", "project_switcher"],
	["Network zonal, switch network", "zonal 2019", "network_switcher"],
	[
		"Network zonal, switch network",
		"All networks in this project",
		"network_switcher",
	],
])(
	"picking %s → %s sends breadcrumb_used for %s",
	async (crumb, item, part) => {
		// Arrange
		const track = startUserpilot();
		await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });
		await userEvent.click(await screen.findByRole("button", { name: crumb }));

		// Act
		await userEvent.click(await screen.findByRole("menuitem", { name: item }));

		// Assert
		expect(track.mock.calls).toEqual([["breadcrumb_used", { part }]]);
	},
);

test("Documentation sends docs_opened", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: "/" });
	const link = await screen.findByRole("link", {
		name: "Documentation (opens in a new tab)",
	});
	link.addEventListener("click", (event) => event.preventDefault());

	// Act
	await userEvent.click(link);

	// Assert
	expect(track.mock.calls).toEqual([["docs_opened"]]);
});

test("picking Dark, then Dark again, sends theme_changed once", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(await screen.findByRole("button", { name: "Theme" }));

	// Act
	await userEvent.click(await screen.findByRole("radio", { name: "Dark" }));
	await userEvent.click(screen.getByRole("radio", { name: "Dark" }));

	// Assert
	expect(track.mock.calls).toEqual([["theme_changed", { theme: "dark" }]]);
});
