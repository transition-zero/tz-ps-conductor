import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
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
import { getListWorkflowsMockHandler } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { beforeEach, expect, test } from "vitest";
import { overviewReads } from "@/test/overview-reads";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { capabilities, server } from "@/test/server";

const storedWorkflow = (name: string) => ({
	name,
	version: {
		version_id: `${name}-v1`,
		version_number: 1,
		title: "",
		description: "",
		author: null,
		code_hash: "hash",
		created_at: "2026-12-01T10:00:00Z",
		parent_version_id: null,
		restored_from: null,
		copied_from: null,
	},
	latest_run: null,
});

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
		getListWorkflowsMockHandler({
			items: ["sweep-carbon-price", "raise-gas"].map(storedWorkflow),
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
			name: "Network zonal 2030, switch network or workflow",
		}),
	);
	await screen.findByRole("menuitem", { name: "zonal 2019" });

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search networks and workflows" }),
		"2030",
	);

	// Assert
	expect(menuItems()).toEqual([
		"zonal 2030",
		"zonal 2030 storage",
		"All networks and workflows in this project",
		"New workflow",
	]);
});

test("the network switcher lists the networks, then the workflows, each with its icon", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal%202030",
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Network zonal 2030, switch network or workflow",
		}),
	);
	await screen.findByRole("menuitem", { name: "raise-gas" });

	// Assert
	expect(menuItems()).toEqual([
		"zonal 2030",
		"zonal 2030 storage",
		"zonal 2019",
		"sweep-carbon-price",
		"raise-gas",
		"All networks and workflows in this project",
		"New workflow",
	]);
	const iconOf = (name: string) =>
		screen
			.getByRole("menuitem", { name })
			.querySelector("svg")
			?.getAttribute("class");
	expect(iconOf("zonal 2019")).toContain("lucide-custom-network");
	expect(iconOf("raise-gas")).toContain("lucide-workflow");
});

test("typing in the network switcher filters the workflows too", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal%202030",
	});
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Network zonal 2030, switch network or workflow",
		}),
	);
	await screen.findByRole("menuitem", { name: "raise-gas" });

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search networks and workflows" }),
		"a",
	);

	// Assert
	expect(menuItems()).toEqual([
		"zonal 2030",
		"zonal 2030 storage",
		"zonal 2019",
		"sweep-carbon-price",
		"raise-gas",
		"All networks and workflows in this project",
		"New workflow",
	]);

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search networks and workflows" }),
		"rbon",
	);

	// Assert
	expect(menuItems()).toEqual([
		"sweep-carbon-price",
		"All networks and workflows in this project",
		"New workflow",
	]);
});

test("the network switcher lists the networks alone where workflows are unavailable", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler({
			...capabilities(),
			workflow_runs: {
				is_available: false,
				reason: "workflow-engine-not-installed",
				detail: "Install the engine.",
			},
		}),
	);
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal%202030",
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Network zonal 2030, switch network or workflow",
		}),
	);
	await screen.findByRole("menuitem", { name: "zonal 2019" });

	// Assert
	expect(menuItems()).toEqual([
		"zonal 2030",
		"zonal 2030 storage",
		"zonal 2019",
		"All networks in this project",
	]);
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toBeVisible();
});

test.each([
	[
		"Network zonal 2030, switch network or workflow",
		"Search networks and workflows",
		"No networks or workflows match “hydro”",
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
			name: "Network zonal 2030, switch network or workflow",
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
			name: "Network zonal 2030, switch network or workflow",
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
