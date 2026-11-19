import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { getListAllNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const problem = (status: number, detail: string) =>
	HttpResponse.json(
		{ status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

function network(
	name: string,
	minutesAgo: number,
	project = "gb",
): NetworkSummary {
	return {
		project,
		name,
		framework: "PyPSA",
		created_at: new Date(Date.now() - 600 * 60_000).toISOString(),
		updated_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
		version_id: "v1",
		status: "not_run",
		unfinished_run_status: null,
		component_counts: { buses: 3, lines: 2, generators: 1 },
		snapshot_count: 24,
	};
}

let networks: NetworkSummary[];
let requests: URLSearchParams[];

beforeEach(() => {
	networks = Array.from({ length: 120 }, (_, i) =>
		network(`n${String(i + 1).padStart(3, "0")}`, i),
	);
	requests = [];
	server.use(
		getListProjectsMockHandler({ items: [], total: 0, limit: 6, offset: 0 }),
		getListAllNetworksMockHandler(({ request }) => {
			const params = new URL(request.url).searchParams;
			requests.push(params);
			const search = params.get("search")?.toLowerCase() ?? "";
			const offset = Number(params.get("offset") ?? 0);
			const limit = Number(params.get("limit") ?? 50);
			const sort = params.get("sort") ?? "name";
			const key = sort.replace(/^-/, "") as "name" | "project" | "updated_at";
			const sign = sort.startsWith("-") ? -1 : 1;
			const matches = networks
				.filter((n) => n.name.toLowerCase().includes(search))
				.sort((a, b) => sign * a[key].localeCompare(b[key]));
			return {
				items: matches.slice(offset, offset + limit),
				total: matches.length,
				limit,
				offset,
			};
		}),
	);
});

const byAria = (attribute: string) => (a: Element, b: Element) =>
	Number(a.getAttribute(attribute)) - Number(b.getAttribute(attribute));

const rowNames = () =>
	within(screen.getByRole("grid", { name: "Networks" }))
		.getAllByRole("row")
		.filter((row) => row.hasAttribute("row-id"))
		.sort(byAria("aria-rowindex"))
		.map((row) => row.getAttribute("row-id"));

const clickHeader = (name: string) =>
	userEvent.click(
		within(
			screen.getByRole("columnheader", { name: new RegExp(`^${name}`) }),
		).getByText(name),
	);

test("with 120 networks, the page shows the 50 updated last and 1–50 of 120", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/networks" });

	// Assert
	expect(await screen.findByText("1–50 of 120")).toBeVisible();
	await screen.findByRole("grid", { name: "Networks" });
	expect(rowNames()).toEqual(
		networks.slice(0, 50).map((n) => `${n.project}/${n.name}`),
	);
	expect(Object.fromEntries(requests[0] ?? [])).toEqual({
		sort: "-updated_at",
		limit: "50",
		offset: "0",
	});
	expect(screen.getByRole("link", { name: "Networks" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(screen.getByRole("heading", { name: "Networks" })).toBeVisible();
});

test("Next opens page 2, showing networks 51 to 100", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");

	// Act
	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));

	// Assert
	expect(await screen.findByText("51–100 of 120")).toBeVisible();
	await waitFor(() =>
		expect(rowNames()).toEqual(
			networks.slice(50, 100).map((n) => `${n.project}/${n.name}`),
		),
	);
	expect(router.state.location.search).toEqual({ page: 2 });
	expect(requests.at(-1)?.get("offset")).toBe("50");
});

test("clicking Name orders every network A to Z from page 1, and Buses does not sort", async () => {
	// Arrange
	networks = [...networks, network("beta", 500), network("Alpha", 501)];
	const { router } = await renderWithRouter({
		initialLocation: "/networks?page=2",
	});
	await screen.findByRole("grid", { name: "Networks" });

	// Act
	await clickHeader("Name");

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ sort: "name" }),
	);
	await waitFor(() =>
		expect(rowNames().slice(0, 3)).toEqual(["gb/Alpha", "gb/beta", "gb/n001"]),
	);
	expect(requests.at(-1)?.get("sort")).toBe("name");
	expect(requests.at(-1)?.get("offset")).toBe("0");
	expect(screen.getByRole("columnheader", { name: /^Name/ })).toHaveAttribute(
		"aria-sort",
		"ascending",
	);

	const asked = requests.length;
	await clickHeader("Buses");
	expect(router.state.location.search).toEqual({ sort: "name" });
	expect(requests).toHaveLength(asked);
	expect(rowNames().slice(0, 3)).toEqual(["gb/Alpha", "gb/beta", "gb/n001"]);
});

test("Updated sorts newest first, then oldest, then back to the default", async () => {
	// Arrange
	networks = [network("new", 1), network("old", 9), network("mid", 5)];
	const { router } = await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByRole("grid", { name: "Networks" });

	// Act
	await clickHeader("Updated");

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ sort: "-updated_at" }),
	);
	await clickHeader("Updated");
	await waitFor(() =>
		expect(rowNames()).toEqual(["gb/old", "gb/mid", "gb/new"]),
	);
	expect(router.state.location.search).toEqual({ sort: "updated_at" });
	await clickHeader("Updated");
	await waitFor(() =>
		expect(rowNames()).toEqual(["gb/new", "gb/mid", "gb/old"]),
	);
	expect(router.state.location.search).toEqual({});
});

test("typing wind shows only networks whose name holds it in any case, from page 1", async () => {
	// Arrange
	networks = [
		...networks,
		network("Offshore WIND", 200),
		network("wind farm", 201),
		network("solar", 202, "wind-farms"),
	];
	const { router } = await renderWithRouter({
		initialLocation: "/networks?page=2",
	});
	await screen.findByText("51–100 of 123");
	const historyLength = router.history.length;

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search networks" }),
		"wind",
	);

	// Assert
	await waitFor(() =>
		expect(rowNames()).toEqual(["gb/Offshore WIND", "gb/wind farm"]),
	);
	expect(router.state.location.search).toEqual({ search: "wind" });
	expect(router.history.length).toBe(historyLength);
	expect(requests.flatMap((params) => params.get("search") ?? [])).toEqual([
		"wind",
	]);
	expect(requests.at(-1)?.get("offset")).toBe("0");
});

test("a page past the end, with three pages, shows page 3", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: "/networks?page=9",
	});

	// Assert
	expect(await screen.findByText("101–120 of 120")).toBeVisible();
	expect(router.state.location.search).toEqual({ page: 3 });
});

test("a search that matches nothing says so under the table's header, and keeps the box", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/networks?search=offshore" });

	// Assert
	expect(await screen.findByText("No networks found")).toBeVisible();
	expect(screen.getByText("Try a different name.")).toBeVisible();
	expect(
		screen.getByRole("columnheader", { name: /^Name/ }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toHaveValue("offshore");
	expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
});

test("with no networks, the page says so with no search box and keeps New network", async () => {
	// Arrange
	networks = [];

	// Act
	await renderWithRouter({ initialLocation: "/networks" });

	// Assert
	expect(await screen.findByText("No networks yet")).toBeVisible();
	expect(
		screen.getByText("Networks you create or import appear here."),
	).toBeVisible();
	expect(screen.queryByRole("searchbox")).toBeNull();
	expect(screen.queryByRole("grid")).toBeNull();
	expect(screen.getByRole("button", { name: "New network" })).toBeEnabled();
});

test("while the networks load, the table's header is drawn over placeholder rows", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListAllNetworksMockHandler(async () => {
			await held;
			return { items: networks.slice(0, 50), total: 120, limit: 50, offset: 0 };
		}),
	);

	// Act
	const rendered = renderWithRouter({ initialLocation: "/networks" });
	onTestFinished(async () => {
		release();
		await rendered;
	});

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "Networks" }),
	).toBeVisible();
	expect(
		await screen.findByRole("columnheader", { name: /^Name/ }),
	).toBeInTheDocument();
	expect(
		document.querySelectorAll("[data-slot=skeleton]").length,
	).toBeGreaterThan(0);
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "New network" })).toBeVisible();
	release();
	await rendered;
	expect(await screen.findByText("1–50 of 120")).toBeVisible();
	expect(document.querySelectorAll("[data-slot=skeleton]")).toHaveLength(0);
});

test("a failed read shows the server's detail, and Retry shows the networks once it answers", async () => {
	// Arrange
	server.use(
		http.get("*/networks", () => problem(500, "The warehouse is locked.")),
	);
	await renderWithRouter({ initialLocation: "/networks" });
	expect(await screen.findByText("Could not load your networks")).toBeVisible();
	expect(screen.getByText("The warehouse is locked.")).toBeVisible();
	server.resetHandlers();
	server.use(
		getListAllNetworksMockHandler({
			items: networks.slice(0, 2),
			total: 2,
			limit: 50,
			offset: 0,
		}),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Retry" }));

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["gb/n001", "gb/n002"]));
	expect(screen.queryByText("Could not load your networks")).toBeNull();
});
