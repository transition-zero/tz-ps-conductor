import { QueryClient } from "@tanstack/react-query";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, http } from "msw";
import { afterEach, expect, test } from "vitest";
import { componentRowsWithOutputsQueryOptions } from "#/features/components/rows/component-rows";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	network,
} from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, waitFor } from "#/test/render";
import { server } from "#/test/server";
import { prefetchComponentGrids } from "./prefetch-component-grids";

const PROJECT = "Iberia 2035";
const NAME = "iberia-base";
const NETWORK_PAGE = "/projects/Iberia%202035/networks/iberia-base";
const ROWS_ROUTE = "*/projects/:project/networks/:name/components/:type";

afterEach(() => {
	server.events.removeAllListeners("request:start");
});

// Retries on, unlike the test render's client, so a prefetch that does not turn them
// off repeats a failed read.
function clientThatRetries() {
	return new QueryClient({
		defaultOptions: { queries: { staleTime: 30_000, retry: 2 } },
	});
}

function held(counts: Record<string, number>) {
	return network(PROJECT, NAME, { component_counts: counts });
}

function rowsOf(queryClient: QueryClient, type: string) {
	return queryClient.getQueryData(
		componentRowsWithOutputsQueryOptions(PROJECT, NAME, type).queryKey,
	);
}

// A started request is not enough: a grid that joins one still in flight makes no
// request of its own.
function areRowsRead(queryClient: QueryClient, type: string): boolean {
	const state = queryClient.getQueryState(
		componentRowsWithOutputsQueryOptions(PROJECT, NAME, type).queryKey,
	);
	return state?.status === "success" && state.fetchStatus === "idle";
}

function fieldsOf(queryClient: QueryClient, type: string) {
	return queryClient.getQueryData(
		getGetFrameworkComponentTypeQueryOptions("PyPSA", type).queryKey,
	);
}

function pathsRequested() {
	const paths: string[] = [];
	server.events.on("request:start", ({ request }) => {
		if (request.method === "GET") {
			paths.push(new URL(request.url).pathname);
		}
	});
	return paths;
}

function rowsAsked(paths: string[]): string[] {
	return paths.flatMap(
		(path) => path.match(/\/components\/([^/]+)$/)?.[1] ?? [],
	);
}

function fieldsAsked(paths: string[]): string[] {
	return paths.flatMap(
		(path) => path.match(/\/component-types\/([^/]+)$/)?.[1] ?? [],
	);
}

// Each answer is held open, so a second request of the same batch overlaps the first.
function serveSlowRows() {
	const open = { now: 0, most: 0 };
	server.use(
		http.get(ROWS_ROUTE, async () => {
			open.now += 1;
			open.most = Math.max(open.most, open.now);
			await delay(10);
			open.now -= 1;
			return Response.json(componentPage([]));
		}),
	);
	return open;
}

test("the prefetch fills the rows and the fields the component grid reads", async () => {
	// Arrange
	const queryClient = clientThatRetries();

	// Act
	await prefetchComponentGrids(queryClient, held({ generators: 4, buses: 2 }));

	// Assert
	expect(rowsOf(queryClient, "generators")).toBeDefined();
	expect(rowsOf(queryClient, "buses")).toBeDefined();
	expect(fieldsOf(queryClient, "generators")).toBeDefined();
	expect(fieldsOf(queryClient, "buses")).toBeDefined();
});

test("a type the network holds none of is not prefetched", async () => {
	// Arrange
	const queryClient = clientThatRetries();

	// Act
	await prefetchComponentGrids(queryClient, held({ generators: 4, lines: 0 }));

	// Assert
	expect(rowsOf(queryClient, "lines")).toBeUndefined();
	expect(fieldsOf(queryClient, "lines")).toBeUndefined();
});

test("a type with more than 100,000 components gets its fields and not its rows", async () => {
	// Arrange
	const queryClient = clientThatRetries();

	// Act
	await prefetchComponentGrids(queryClient, held({ generators: 100_001 }));

	// Assert
	expect(rowsOf(queryClient, "generators")).toBeUndefined();
	expect(fieldsOf(queryClient, "generators")).toBeDefined();
});

test("a type with exactly 100,000 components still gets its rows", async () => {
	// Arrange
	const queryClient = clientThatRetries();

	// Act
	await prefetchComponentGrids(queryClient, held({ generators: 100_000 }));

	// Assert
	expect(rowsOf(queryClient, "generators")).toBeDefined();
});

test("a failed rows prefetch is read once and not repeated", async () => {
	// Arrange
	const queryClient = clientThatRetries();
	server.use(http.get(ROWS_ROUTE, () => Response.json({}, { status: 500 })));
	const paths = pathsRequested();

	// Act
	await prefetchComponentGrids(queryClient, held({ generators: 4 }));

	// Assert
	expect(rowsAsked(paths)).toEqual(["generators"]);
	expect(rowsOf(queryClient, "generators")).toBeUndefined();
});

test("no more than two rows requests are open together", async () => {
	// Arrange
	const queryClient = clientThatRetries();
	const open = serveSlowRows();

	// Act
	await prefetchComponentGrids(
		queryClient,
		held({
			generators: 4,
			buses: 4,
			lines: 4,
			links: 4,
			loads: 4,
			stores: 4,
		}),
	);

	// Assert
	expect(open.most).toBe(2);
	expect(rowsOf(queryClient, "stores")).toBeDefined();
});

function serveIberiaComponents() {
	server.use(
		getGetNetworkMockHandler(held({ buses: 2, generators: 4, lines: 0 })),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Line", "lines"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(({ params }) =>
			componentTypeDescription(String(params.type), String(params.type)),
		),
		getListComponentsMockHandler(
			componentPage([component("Generator", "ES1-solar")]),
		),
	);
}

test("the network page's load asks for the rows and the fields of each type it holds", async () => {
	// Arrange
	serveIberiaComponents();
	const paths = pathsRequested();

	// Act
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Assert
	await waitFor(() =>
		expect(rowsAsked(paths).sort()).toEqual(["buses", "generators"]),
	);
	expect(fieldsAsked(paths).sort()).toEqual(["buses", "generators"]);
});

test("the network page shows its name while the rows are still unread", async () => {
	// Arrange
	serveIberiaComponents();
	server.use(http.get(ROWS_ROUTE, () => delay("infinite")));
	const paths = pathsRequested();

	// Act
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: NAME }),
	).toBeVisible();
	expect(
		await screen.findByRole("region", { name: "Components" }),
	).toBeVisible();
	expect(rowsAsked(paths)).toContain("generators");
});

test("a failed rows prefetch leaves the network page whole", async () => {
	// Arrange
	serveIberiaComponents();
	server.use(http.get(ROWS_ROUTE, () => Response.json({}, { status: 500 })));
	const paths = pathsRequested();

	// Act
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: NAME }),
	).toBeVisible();
	expect(await screen.findByRole("link", { name: /^Generator/ })).toBeVisible();
	expect(rowsAsked(paths)).toContain("generators");
});

test("a component type card opens its grid without reading the rows again", async () => {
	// Arrange
	serveIberiaComponents();
	const paths = pathsRequested();
	const { queryClient } = await renderWithRouter({
		initialLocation: NETWORK_PAGE,
	});
	await waitFor(() =>
		expect(areRowsRead(queryClient, "generators")).toBe(true),
	);
	const card = await screen.findByRole("link", { name: /^Generator/ });
	paths.length = 0;

	// Act
	await userEvent.click(card);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("ES1-solar")),
	).toBeInTheDocument();
	expect(rowsAsked(paths)).toEqual([]);
});
