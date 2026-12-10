import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetPath } from "@/lib/query-client";
import { mapHandlers, networkMap } from "@/test/network-map";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";

function notFound() {
	return HttpResponse.json(
		{ type: "about:blank", title: "Not Found", status: 404 },
		{ status: 404 },
	);
}

const BUSES = {
	component_type: "Bus",
	url_token: "buses",
	field_count: 1,
	display: {
		glyph: "node",
		rank: 10,
		visibility: "always",
		section: { slug: "nodes", rank: 10 },
		parent: null,
	},
} as const;

beforeEach(() => {
	overviewReads();
	server.use(
		getListFrameworkComponentTypesMockHandler({ items: [BUSES] }),
		getGetFrameworkComponentTypeMockHandler({
			...BUSES,
			fields: [],
			port_families: [],
			referenced_by: [],
		}),
		getListComponentsMockHandler({
			version_id: "v2",
			items: [],
			total: 0,
			limit: null,
			offset: 0,
		}),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: "v2",
			}),
		),
		...mapHandlers(networkMap({ buses: [{ name: "a", x: 1, y: 50 }] })),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: params.versionId === "v1" ? 1 : 2,
			}),
		),
	);
});

function tabs() {
	return within(screen.getByRole("navigation", { name: "Network" }));
}

function selectedTabs() {
	return tabs()
		.getAllByRole("link")
		.filter((link) => link.getAttribute("aria-current") === "page")
		.map((link) => link.textContent);
}

test("a network's map shows with Map selected among six tabs", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(
		await screen.findByRole("region", { name: "Network map" }),
	).toBeVisible();
	expect(
		tabs()
			.getAllByRole("link")
			.map((link) => link.textContent),
	).toEqual([
		"Overview",
		"Map",
		"Components",
		"Statistics",
		"Visualisation",
		"History",
	]);
	expect(selectedTabs()).toEqual(["Map"]);
});

test("clicking History opens the network's versions", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});

	// Act
	await userEvent.click(await screen.findByRole("link", { name: "History" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Version history" }),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(`${NETWORK}/versions`);
});

test("a component type opens under Components", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });

	// Assert
	expect(await screen.findByRole("heading", { name: "Buses" })).toBeVisible();
	expect(selectedTabs()).toEqual(["Components"]);
});

test("an earlier version's map shows the same tabs under the version", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1/map` });

	// Assert
	expect(
		await screen.findByRole("region", { name: "Network map" }),
	).toBeVisible();
	expect(selectedTabs()).toEqual(["Map"]);
	expect(tabs().getByRole("link", { name: "Overview" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v1`,
	);
	expect(tabs().getByRole("link", { name: "Components" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v1/components`,
	);
});

test("the current version's id redirects to the same tab without the version", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v2/map?x=1`,
	});

	// Assert
	expect(
		await screen.findByRole("region", { name: "Network map" }),
	).toBeVisible();
	expect(router.state.location.href).toBe(`${NETWORK}/map?x=1`);
	expect(tabs().getByRole("link", { name: "Overview" })).toHaveAttribute(
		"href",
		NETWORK,
	);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

test("under a base path, the current version's id redirects to the tab under the base path", async () => {
	// Arrange
	vi.stubEnv("BASE_URL", "/tz-ps-conductor/");

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `/tz-ps-conductor${NETWORK}/versions/v2/components/buses?x=1#rows`,
	});

	// Assert
	expect(await screen.findByRole("heading", { name: "Buses" })).toBeVisible();
	expect(router.history.location.href).toBe(
		`/tz-ps-conductor${NETWORK}/components/buses?x=1#rows`,
	);
	expect(tabs().getByRole("link", { name: "Map" })).toHaveAttribute(
		"href",
		`/tz-ps-conductor${NETWORK}/map`,
	);
});

test("a version that answers 404 shows Page not found inside the shell", async () => {
	// Arrange
	server.use(
		http.get(
			"*/projects/:project/networks/:name/versions/:versionId",
			notFound,
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v9/map` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
	expect(screen.getByRole("banner")).toBeInTheDocument();
	expect(screen.queryByRole("region", { name: "Network map" })).toBeNull();
});

test("a network that answers 404 shows Page not found inside the shell", async () => {
	// Arrange
	server.use(http.get("*/projects/:project/networks/:name", notFound));

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
	expect(screen.getByRole("banner")).toBeInTheDocument();
});

test("a URL that is no page shows Page not found inside the shell", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/nowhere" });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
	expect(screen.getByRole("banner")).toBeInTheDocument();
});

test("the redirect reads the network afresh, not a current version cached earlier", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByRole("region", { name: "Network map" });
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: "v3",
			}),
		),
	);

	// Act
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v2/map` }),
	);

	// Assert
	expect(router.state.location.pathname).toBe(`${NETWORK}/versions/v2/map`);
	expect(tabs().getByRole("link", { name: "Overview" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v2`,
	);
});

test("an earlier version's Overview selects Overview alone", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal" }),
	).toBeVisible();
	expect(selectedTabs()).toEqual(["Overview"]);
});

test("History on its own page is the one tab selected", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Version history" }),
	).toBeVisible();
	expect(selectedTabs()).toEqual(["History"]);
});

test("the not-found's Go to Home leads home", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/nowhere" });

	// Assert
	expect(
		await screen.findByRole("link", { name: "Go to Home" }),
	).toHaveAttribute("href", "/");
});

function deferred() {
	let settle: () => void = () => {};
	const promise = new Promise<void>((resolve) => {
		settle = resolve;
	});
	return { promise, settle };
}

test("a reset of a network's path while the route waits still shows the network", async () => {
	// Arrange
	const asked = deferred();
	const held = deferred();
	let waited = false;
	server.use(
		getGetNetworkMockHandler(async ({ params }) => {
			const name = String(params.name);
			if (name === "fresh" && !waited) {
				waited = true;
				asked.settle();
				await held.promise;
			}
			return getGetNetworkResponseMock({ name, version_id: "v2" });
		}),
	);
	const { router, queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});

	// Act
	const landed = act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name/map",
			params: { project: "gb", name: "fresh" },
		}),
	);
	await asked.promise;
	await resetPath(queryClient, "/projects/gb/networks/fresh");
	held.settle();
	await landed;

	// Assert
	expect(
		await screen.findByRole("region", { name: "Network map" }),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(
		"/projects/gb/networks/fresh/map",
	);
});

test("a network that fails to load keeps its tabs above the error page", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(() => {
			throw HttpResponse.json(
				{
					title: "Internal Server Error",
					status: 500,
					detail: "The warehouse is down.",
				},
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("heading", {
			name: "This page could not be loaded",
		}),
	).toBeVisible();
	expect(tabs().getByRole("link", { name: "Map" })).toBeVisible();
});
