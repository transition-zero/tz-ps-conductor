import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { getListAllNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getDeleteNetworkMockHandler,
	getListAllNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { holdNetwork } from "@/features/drafts/draft-lock";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import {
	heldIndexedDbRequests,
	holdIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { holdElsewhere } from "@/test/web-locks";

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
		getListAllNetworksMockHandler(listNetworks),
	);
});

function listNetworks({ request }: { request: Request }) {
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
}

const byAria = (attribute: string) => (a: Element, b: Element) =>
	Number(a.getAttribute(attribute)) - Number(b.getAttribute(attribute));

const rowNames = () =>
	within(screen.getByRole("grid", { name: "Networks" }))
		.getAllByRole("row")
		.filter((row) => row.hasAttribute("row-id"))
		.sort(byAria("aria-rowindex"))
		.map((row) => row.getAttribute("row-id"));

// AG Grid builds its header cells after the grid's own element, so a query for one
// waits.
const clickHeader = async (name: string) =>
	userEvent.click(
		within(
			await screen.findByRole("columnheader", { name: new RegExp(`^${name}`) }),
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
	await waitFor(() =>
		expect(screen.getByRole("columnheader", { name: /^Name/ })).toHaveAttribute(
			"aria-sort",
			"ascending",
		),
	);

	const asked = requests.length;
	await clickHeader("Buses");
	expect(router.state.location.search).toEqual({ sort: "name" });
	expect(requests).toHaveLength(asked);
	expect(rowNames().slice(0, 3)).toEqual(["gb/Alpha", "gb/beta", "gb/n001"]);
});

test("clicking Project asks the server to sort by project, and the rows keep the server's order", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler((info) => {
			if (new URL(info.request.url).searchParams.get("sort") !== "project")
				return listNetworks(info);
			requests.push(new URL(info.request.url).searchParams);
			return {
				items: [network("b", 1, "zeta"), network("a", 2, "acme")],
				total: 2,
				limit: 50,
				offset: 0,
			};
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");

	// Act
	await clickHeader("Project");

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["zeta/b", "acme/a"]));
	expect(router.state.location.search).toEqual({ sort: "project" });
	expect(requests.at(-1)?.get("sort")).toBe("project");
});

test("Updated shows newest first with no sort, then oldest, then the default again", async () => {
	// Arrange
	networks = [network("new", 1), network("old", 9), network("mid", 5)];
	const { router } = await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByRole("grid", { name: "Networks" });
	expect(
		await screen.findByRole("columnheader", { name: /^Updated/ }),
	).toHaveAttribute("aria-sort", "descending");

	// Act
	await clickHeader("Updated");

	// Assert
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

test("a search whose wait ends while another page opens leaves the person going there", async () => {
	// Arrange
	let releaseProjects = () => {};
	const projectsHeld = new Promise<void>((resolve) => {
		releaseProjects = resolve;
	});
	let holdProjects = false;
	server.use(
		getListProjectsMockHandler(async () => {
			if (holdProjects) await projectsHeld;
			return { items: [], total: 0, limit: 6, offset: 0 };
		}),
	);
	onTestFinished(releaseProjects);
	const { router } = await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	holdProjects = true;
	const going = router.navigate({ to: "/projects" });
	await waitFor(() => expect(router.state.status).toBe("pending"));
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	fireEvent.change(screen.getByRole("searchbox", { name: "Search networks" }), {
		target: { value: "wind" },
	});

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(400));
	vi.useRealTimers();
	releaseProjects();
	await act(async () => going);

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
	expect(router.state.location.search).toEqual({});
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
		await screen.findByRole("columnheader", { name: /^Name/ }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toHaveValue("offshore");
	expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
});

test("a link whose search reads as a number searches for it as written, and so does a typed one", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: "/networks?search=1e2",
	});

	// Assert
	await waitFor(() => expect(requests.at(-1)?.get("search")).toBe("1e2"));
	expect(
		screen.getByRole("searchbox", { name: "Search networks" }),
	).toHaveValue("1e2");
	await router.navigate({ to: "/networks", search: { search: "1.50" } });
	await router.navigate({ href: router.state.location.href });
	await waitFor(() => expect(requests.at(-1)?.get("search")).toBe("1.50"));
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

test("a failed read shows the server's detail, and Try again shows the networks once it answers", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(() => {
			throw problem(500, "The warehouse is locked.");
		}),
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
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() => expect(rowNames()).toEqual(["gb/n001", "gb/n002"]));
	expect(screen.queryByText("Could not load your networks")).toBeNull();
});

async function tickRow(name: string) {
	const id = gridTestId.selectionColumnCheckbox(`gb/${name}`);
	await waitFor(() => expect(screen.getAllByTestId(id)).toHaveLength(1));
	await userEvent.click(screen.getByTestId(id));
}

const bar = () => screen.queryByRole("toolbar", { name: "Selected" });

async function confirmDelete(count: number) {
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: count === 1 ? "Delete 1 network" : `Delete ${count} networks`,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
}

test("ticking three and deleting them removes all three at once, and the pager's count drops by three", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const started: string[] = [];
	server.use(
		getDeleteNetworkMockHandler(async ({ params }) => {
			started.push(`${params.project}/${params.name}`);
			await held;
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	for (const name of ["n001", "n003", "n005"]) await tickRow(name);
	expect(bar()).toHaveTextContent("3 selected");

	// Act
	await confirmDelete(3);

	// Assert
	await waitFor(() => expect(rowNames()).not.toContain("gb/n001"));
	expect(rowNames()).not.toContain("gb/n003");
	expect(rowNames()).not.toContain("gb/n005");
	expect(rowNames()).toHaveLength(47);
	expect(screen.getByText("1–50 of 117")).toBeVisible();
	expect(bar()).toBeNull();
	await waitFor(() =>
		expect(started.sort()).toEqual(["gb/n001", "gb/n003", "gb/n005"]),
	);
	release();
	await waitFor(() => expect(rowNames()).toHaveLength(50));
	expect(screen.getByText("1–50 of 117")).toBeVisible();
});

const anyDraft = { baseVersion: "v1", entries: [], series: {} };

test("deleting a network forgets its draft, and an untouched neighbour keeps its own", async () => {
	// Arrange
	for (const name of ["n001", "n002"])
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", name), anyDraft);
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");

	// Act
	await confirmDelete(1);

	// Assert
	await screen.findByText("Deleted 1 network");
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "n001")),
	).toBeUndefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "n002")),
	).toBeDefined();
});

test("a network already gone counts as deleted, with no error, and its draft goes, but only the one the server deleted is sent", async () => {
	// Arrange
	const track = startUserpilot();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "n003"), anyDraft);
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			networks = networks.filter((n) => n.name !== params.name);
			if (params.name === "n003") throw problem(404, "No such network.");
		}),
	);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	for (const name of ["n001", "n003"]) await tickRow(name);

	// Act
	await confirmDelete(2);

	// Assert
	expect(await screen.findByText("Deleted 2 networks")).toBeVisible();
	expect(screen.queryByText(/Could not delete/)).toBeNull();
	await waitFor(() => expect(rowNames()).not.toContain("gb/n003"));
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "n003")),
	).toBeUndefined();
	expect(track).toHaveBeenCalledWith("networks_deleted", { count: 1 });
});

test("a new sort while a delete is in flight does not bring the deleted row back", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getDeleteNetworkMockHandler(async ({ params }) => {
			await held;
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	onTestFinished(release);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");
	await confirmDelete(1);
	await waitFor(() => expect(rowNames()).not.toContain("gb/n001"));

	// Act
	await clickHeader("Name");

	// Assert
	await waitFor(() => expect(requests.at(-1)?.get("sort")).toBe("name"));
	await waitFor(() => expect(rowNames()).toContain("gb/n002"));
	expect(rowNames()).not.toContain("gb/n001");
	release();
	await waitFor(() => expect(screen.getByText("1–50 of 119")).toBeVisible());
	expect(rowNames()).not.toContain("gb/n001");
});

test("when one of three answers 409, it comes back with a toast naming it and the problem's detail, and the two deleted are counted", async () => {
	// Arrange
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			if (params.name === "n003")
				throw problem(409, "A run of this network is still solving.");
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	for (const name of ["n001", "n003", "n005"]) await tickRow(name);

	// Act
	await confirmDelete(3);

	// Assert
	expect(
		await screen.findByText(
			"Could not delete n003: A run of this network is still solving.",
		),
	).toBeVisible();
	expect(await screen.findByText("Deleted 2 networks")).toBeVisible();
	await waitFor(() =>
		expect(rowNames().slice(0, 3)).toEqual(["gb/n002", "gb/n003", "gb/n004"]),
	);
	expect(await screen.findByText("1–50 of 118")).toBeVisible();
});

test("a bulk delete leaves a network another tab has open, says so, and deletes the rest", async () => {
	// Arrange
	const deleted: string[] = [];
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			deleted.push(String(params.name));
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	holdElsewhere("conductor.draft/gb/n003");
	holdElsewhere("conductor.draft/gb/n004");
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	for (const name of ["n001", "n003", "n004", "n005"]) await tickRow(name);

	// Act
	await confirmDelete(4);

	// Assert
	expect(
		await screen.findByText("n003, n004 were left: other tabs have them open."),
	).toBeVisible();
	expect(screen.queryByText("Another tab has n003 open.")).toBeNull();
	expect(await screen.findByText("Deleted 2 networks")).toBeVisible();
	expect(deleted.sort()).toEqual(["n001", "n005"]);
	await waitFor(() =>
		expect(rowNames().slice(0, 4)).toEqual([
			"gb/n002",
			"gb/n003",
			"gb/n004",
			"gb/n006",
		]),
	);
});

test("a bulk delete keeps a network's lock until its draft is deleted", async () => {
	// Arrange
	let release = () => {};
	server.use(
		getDeleteNetworkMockHandler(() => {
			release = holdIndexedDbWrites();
			onTestFinished(release);
		}),
	);
	const locked = async () =>
		((await navigator.locks.query()).held ?? []).some(
			({ name }) => name === "conductor.draft/gb/n001",
		);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");

	// Act
	await confirmDelete(1);
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

	// Assert
	expect(await locked()).toBe(true);
	release();
	await waitFor(async () => expect(await locked()).toBe(false));
});

test("a bulk delete leaves a network whose lock the browser refuses, says so, and deletes the rest", async () => {
	// Arrange
	const deleted: string[] = [];
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			deleted.push(String(params.name));
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	const request = navigator.locks.request.bind(navigator.locks) as (
		...args: unknown[]
	) => Promise<unknown>;
	const refuse = vi
		.spyOn(navigator.locks, "request")
		.mockImplementation(((name: string, ...rest: unknown[]) =>
			name === "conductor.draft/gb/n003"
				? Promise.reject(new DOMException("Not active.", "InvalidStateError"))
				: request(name, ...rest)) as typeof navigator.locks.request);
	onTestFinished(() => refuse.mockRestore());
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	for (const name of ["n001", "n003", "n005"]) await tickRow(name);

	// Act
	await confirmDelete(3);

	// Assert
	expect(await screen.findByText("n003 was left. Try again.")).toBeVisible();
	expect(await screen.findByText("Deleted 2 networks")).toBeVisible();
	expect(deleted.sort()).toEqual(["n001", "n005"]);
});

test("a bulk delete leaves a network a write in this tab still holds, and says it is still being saved", async () => {
	// Arrange
	const deleted: string[] = [];
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			deleted.push(String(params.name));
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	let finish = () => {};
	void holdNetwork(
		"gb",
		"n003",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	onTestFinished(() => finish());
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	for (const name of ["n001", "n003"]) await tickRow(name);

	// Act
	await confirmDelete(2);

	// Assert
	expect(
		await screen.findByText(
			"n003 was left: it is still being saved here. Try again.",
		),
	).toBeVisible();
	expect(await screen.findByText("Deleted 1 network")).toBeVisible();
	expect(deleted).toEqual(["n001"]);
});

test("a refused delete whose page was read again meanwhile does not come back a second time", async () => {
	// Arrange
	let refuse = () => {};
	const deleteHeld = new Promise<void>((resolve) => {
		refuse = resolve;
	});
	let releaseLists = () => {};
	const listsHeld = new Promise<void>((resolve) => {
		releaseLists = resolve;
	});
	let holdLists = false;
	server.use(
		getDeleteNetworkMockHandler(async () => {
			await deleteHeld;
			throw problem(409, "A run of this network is still solving.");
		}),
		getListAllNetworksMockHandler(async (info) => {
			if (holdLists) await listsHeld;
			return listNetworks(info);
		}),
	);
	onTestFinished(releaseLists);
	const { queryClient } = await renderWithRouter({
		initialLocation: "/networks",
	});
	await screen.findByText("1–50 of 120");
	await tickRow("n050");
	await confirmDelete(1);
	await waitFor(() => expect(rowNames()).not.toContain("gb/n050"));
	networks = [network("n000", -1), ...networks];
	await queryClient.invalidateQueries({
		queryKey: [getListAllNetworksQueryKey()[0]],
	});
	await screen.findByText("1–50 of 121");
	holdLists = true;

	// Act
	refuse();

	// Assert
	expect(
		await screen.findByText(
			"Could not delete n050: A run of this network is still solving.",
		),
	).toBeVisible();
	expect(rowNames()).toHaveLength(50);
	expect(rowNames()).not.toContain("gb/n050");
	expect(screen.getByText("1–50 of 121")).toBeVisible();
});

test("ticking two and moving to page 2 leaves none ticked", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");
	await tickRow("n002");
	expect(bar()).toHaveTextContent("2 selected");

	// Act
	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));

	// Assert
	expect(await screen.findByText("51–100 of 120")).toBeVisible();
	await waitFor(() => expect(bar()).toBeNull());
	await userEvent.click(
		screen.getByRole("link", { name: "Go to previous page" }),
	);
	await screen.findByText("1–50 of 120");
	expect(
		await screen.findByTestId(gridTestId.selectionColumnCheckbox("gb/n001")),
	).not.toBeChecked();
});

test("while page 2 loads, the ticks left on page 1's rows cannot be deleted", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListAllNetworksMockHandler(async (info) => {
			if (new URL(info.request.url).searchParams.get("offset") === "50")
				await held;
			return listNetworks(info);
		}),
	);
	onTestFinished(release);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");
	expect(bar()).toHaveTextContent("1 selected");

	// Act
	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));

	// Assert
	expect(await screen.findByText("51–100 of 120")).toBeVisible();
	expect(rowNames()).toContain("gb/n001");
	expect(bar()).toBeNull();
});

test("when page 2 fails to load, page 1's ticks do not come back, before or after Try again", async () => {
	// Arrange
	let failed = false;
	server.use(
		getListAllNetworksMockHandler((info) => {
			if (
				failed ||
				new URL(info.request.url).searchParams.get("offset") !== "50"
			)
				return listNetworks(info);
			failed = true;
			throw problem(400, "The page could not be read.");
		}),
	);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");

	// Act
	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));

	// Assert
	expect(await screen.findByText("The page could not be read.")).toBeVisible();
	expect(bar()).toBeNull();
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	await waitFor(() => expect(rowNames()).toContain("gb/n051"));
	expect(bar()).toBeNull();
});

test("going back to page 1 after page 2 fails to load leaves nothing selected", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler((info) => {
			if (new URL(info.request.url).searchParams.get("offset") === "50")
				throw problem(400, "The page could not be read.");
			return listNetworks(info);
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");
	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));
	await screen.findByText("The page could not be read.");

	// Act
	router.history.back();

	// Assert
	expect(await screen.findByText("1–50 of 120")).toBeVisible();
	expect(
		await screen.findByTestId(gridTestId.selectionColumnCheckbox("gb/n001")),
	).not.toBeChecked();
	expect(bar()).toBeNull();
});

test("deleting the only network keeps the search box and placeholder rows until the server answers", async () => {
	// Arrange
	networks = networks.slice(0, 1);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getDeleteNetworkMockHandler(async ({ params }) => {
			await held;
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	onTestFinished(release);
	await renderWithRouter({ initialLocation: "/networks" });
	await tickRow("n001");

	// Act
	await confirmDelete(1);

	// Assert
	await waitFor(() => expect(rowNames()).toHaveLength(0));
	expect(screen.queryByText("No networks yet")).toBeNull();
	expect(screen.queryByText("No networks found")).toBeNull();
	expect(
		document.querySelectorAll("[data-slot=skeleton]").length,
	).toBeGreaterThan(0);
	expect(screen.getByRole("searchbox")).toBeVisible();
	release();
	expect(await screen.findByText("No networks yet")).toBeVisible();
});

test("leaving during a refused delete of the last page's only network and coming back stays on that page", async () => {
	// Arrange
	networks = networks.slice(0, 51);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let answer = () => {};
	let listing: Promise<void> | undefined;
	let refetching = false;
	server.use(
		getDeleteNetworkMockHandler(async () => {
			await held;
			throw problem(409, "A run of this network is still solving.");
		}),
		getListAllNetworksMockHandler(async (info) => {
			if (listing) refetching = true;
			await listing;
			return listNetworks(info);
		}),
	);
	onTestFinished(release);
	onTestFinished(() => answer());
	const { router } = await renderWithRouter({
		initialLocation: "/networks?page=2",
	});
	await screen.findByText("51–51 of 51");
	await tickRow("n051");
	await confirmDelete(1);
	await waitFor(() => expect(rowNames()).toHaveLength(0));

	// Act
	await router.navigate({ to: "/projects" });
	router.history.back();
	await waitFor(() => expect(router.state.location.pathname).toBe("/networks"));
	listing = new Promise<void>((resolve) => {
		answer = resolve;
	});
	release();

	// Assert
	expect(
		await screen.findByText(
			"Could not delete n051: A run of this network is still solving.",
		),
	).toBeVisible();
	await waitFor(() => expect(refetching).toBe(true));
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(router.state.location.search).toEqual({ page: 2 });
	answer();
	await waitFor(() => expect(rowNames()).toEqual(["gb/n051"]));
	expect(router.state.location.search).toEqual({ page: 2 });
});

test("deleting the last match shows placeholder rows, not No networks found, and a refused one comes back", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getDeleteNetworkMockHandler(async () => {
			await held;
			throw problem(409, "A run of this network is still solving.");
		}),
	);
	onTestFinished(release);
	await renderWithRouter({ initialLocation: "/networks?search=n120" });
	await tickRow("n120");

	// Act
	await confirmDelete(1);

	// Assert
	await waitFor(() => expect(rowNames()).toHaveLength(0));
	expect(screen.queryByText("No networks found")).toBeNull();
	expect(
		document.querySelectorAll("[data-slot=skeleton]").length,
	).toBeGreaterThan(0);
	expect(screen.getByRole("searchbox")).toBeVisible();
	release();
	expect(
		await screen.findByText(
			"Could not delete n120: A run of this network is still solving.",
		),
	).toBeVisible();
	await waitFor(() => expect(rowNames()).toEqual(["gb/n120"]));
});

test("deleting every row of page 1 shows placeholder rows, not No networks found, until the deletes settle", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getDeleteNetworkMockHandler(async ({ params }) => {
			await held;
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	onTestFinished(release);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await userEvent.click(
		await screen.findByTestId(
			gridTestId.headerCheckbox("ag-Grid-SelectionColumn"),
		),
	);

	// Act
	await confirmDelete(50);

	// Assert
	await waitFor(() => expect(rowNames()).toHaveLength(0));
	expect(screen.queryByText("No networks found")).toBeNull();
	expect(
		document.querySelectorAll("[data-slot=skeleton]").length,
	).toBeGreaterThan(0);
	release();
	await waitFor(() =>
		expect(rowNames()).toEqual(
			networks.slice(0, 50).map((n) => `${n.project}/${n.name}`),
		),
	);
	expect(screen.getByText("1–50 of 70")).toBeVisible();
});

test("a refused delete of the only network on the last page stays on that page", async () => {
	// Arrange
	networks = networks.slice(0, 51);
	server.use(
		getDeleteNetworkMockHandler(() => {
			throw problem(409, "A run of this network is still solving.");
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/networks?page=2",
	});
	await screen.findByText("51–51 of 51");
	await tickRow("n051");

	// Act
	await confirmDelete(1);

	// Assert
	expect(
		await screen.findByText(
			"Could not delete n051: A run of this network is still solving.",
		),
	).toBeVisible();
	await waitFor(() => expect(rowNames()).toEqual(["gb/n051"]));
	expect(router.state.location.search).toEqual({ page: 2 });
});

test("a page too large to make an offset opens page 1", async () => {
	// Act
	await renderWithRouter({
		initialLocation: "/networks?page=200000000000000000",
	});

	// Assert
	expect(await screen.findByText("1–50 of 120")).toBeVisible();
	expect(requests.at(-1)?.get("offset")).toBe("0");
});

test("Esc on a ticked row clears the ticks", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");
	await tickRow("n002");
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("gb/n002")),
	).toHaveFocus();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(bar()).toBeNull());
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("gb/n001")),
	).not.toBeChecked();
});

test("Esc in the dialog closes it with the ticks kept, and Esc again clears the ticks", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");
	await tickRow("n002");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 networks",
	});
	await waitFor(() =>
		expect(
			within(dialog).getByRole("button", { name: "Cancel" }),
		).toHaveFocus(),
	);
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(bar()).toHaveTextContent("2 selected");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(bar()).toBeNull());
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("gb/n001")),
	).not.toBeChecked();
});

test("the Copy a network picker still opens after a bulk delete", async () => {
	// Arrange
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	const openPicker = async () => {
		await userEvent.click(
			screen.getByRole("button", { name: "More ways to create a network" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Copy a network…" }),
		);
		return screen.findByRole("dialog", { name: "New network" });
	};
	const picker = await openPicker();
	await within(picker).findByText("n001");
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await tickRow("n001");
	await tickRow("n002");

	// Act
	await confirmDelete(2);

	// Assert
	await waitFor(() => expect(rowNames()[0]).toBe("gb/n003"));
	expect(await screen.findByText("1–50 of 118")).toBeVisible();
	const reopened = await openPicker();
	expect(await within(reopened).findByText("n003")).toBeVisible();
	expect(within(reopened).queryByText("n001")).toBeNull();
});

test("deleting networks sends networks_deleted with the number that went", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			if (params.name === "n003")
				throw problem(409, "A run of this network is still solving.");
			networks = networks.filter((n) => n.name !== params.name);
		}),
	);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	for (const name of ["n001", "n003", "n005"]) await tickRow(name);

	// Act
	await confirmDelete(3);

	// Assert
	await screen.findByText("Deleted 2 networks");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("networks_deleted", { count: 2 });
});

test("networks all refused send no networks_deleted", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getDeleteNetworkMockHandler(() => {
			throw problem(409, "A run of this network is still solving.");
		}),
	);
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("1–50 of 120");
	await tickRow("n001");

	// Act
	await confirmDelete(1);

	// Assert
	await screen.findByText(/Could not delete n001/);
	expect(track).not.toHaveBeenCalled();
});
