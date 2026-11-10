import {
	getGetVersionMockHandler,
	getGetVersionResponseMock,
} from "@tz-ps-composer/sdk/generated/capabilities/capabilities.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworksMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getListProjectsMockHandler,
	getListProjectsResponseMock,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";

const open = vi.fn();

beforeEach(() => {
	vi.stubGlobal("open", open);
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
			}),
		),
		getListNetworksMockHandler({
			items: ["zonal 2030", "zonal 2030 storage", "zonal 2019"].map((name) =>
				getGetNetworkResponseMock({ project: "gb", name }),
			),
		}),
		getListProjectsMockHandler(
			getListProjectsResponseMock({
				items: ["gb", "Aurelia · small demo networks"].map((name) => ({
					name,
					created_at: "2026-11-01T00:00:00Z",
					updated_at: "2026-11-01T00:00:00Z",
				})),
			}),
		),
		getGetVersionMockHandler(getGetVersionResponseMock({ version: "1.2.3" })),
	);
});

afterEach(() => {
	open.mockReset();
	vi.unstubAllGlobals();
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

test("the version badge reads the current version's number", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });

	// Assert
	expect(await screen.findByText("V1")).toBeVisible();
});

test("outside a network the bar names Composer over the Home and Projects tabs", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	const tabs = within(screen.getByRole("navigation", { name: "Workspace" }));
	expect(screen.getByRole("link", { name: "Composer" })).toHaveAttribute(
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
	]);
});

async function reportABug(location: string, mention: boolean) {
	await renderWithRouter({ initialLocation: location });
	await userEvent.click(
		await screen.findByRole("button", { name: "Help and feedback" }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Report a bug" }),
	);
	await userEvent.type(
		screen.getByRole("textbox", { name: "Report a bug" }),
		"The map is blank",
	);
	if (!mention) await userEvent.click(screen.getByRole("checkbox"));
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));
	const [url] = open.mock.calls[0] as [string];
	return new URL(url).searchParams;
}

test("Report a bug on the Map tab names the route pattern, not the project or network", async () => {
	// Act
	const query = await reportABug(
		"/projects/Aurelia/networks/High%20wind%202030/map",
		true,
	);

	// Assert
	expect(query.get("title")).toBe("The map is blank");
	expect(query.get("labels")).toBe("type:bug");
	const body = query.get("body") ?? "";
	expect(body).toContain("- Page: /projects/$project/networks/$name/map");
	expect(body).not.toMatch(/Aurelia|High wind/);
	expect(await screen.findByText("Bug report opened on GitHub")).toBeVisible();
});

test("Report a bug without mentioning the page sends no page details", async () => {
	// Act
	const query = await reportABug("/projects/gb/networks/zonal/map", false);

	// Assert
	expect(query.get("body")).toBe("The map is blank");
});

test("Documentation is disabled with a Coming soon tooltip", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", { name: "Help and feedback" }),
	);
	const documentation = await screen.findByRole("button", {
		name: "Documentation",
	});

	// Act
	await userEvent.hover(documentation);

	// Assert
	expect(documentation).toHaveAttribute("aria-disabled", "true");
	expect(await screen.findByText("Coming soon")).toBeVisible();
});
