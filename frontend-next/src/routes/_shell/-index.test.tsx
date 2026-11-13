import type { NetworkSummary } from "@tz-ps-composer/sdk/generated/model/networkSummary";
import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import {
	getGetNetworkMockHandler,
	getListAllNetworksMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import {
	getGetRunResponseMock,
	getListRunsMockHandler,
} from "@tz-ps-composer/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const minutesAgo = (minutes: number) =>
	new Date(Date.now() - minutes * 60_000).toISOString();

function run(id: string, status: Run["status"], startedMinutesAgo: number) {
	return getGetRunResponseMock({
		id,
		status,
		network: { project: "gb", name: id, version_id: "v1" },
		started_at: minutesAgo(startedMinutesAgo),
		submitted_at: minutesAgo(startedMinutesAgo),
	});
}

function project(name: string, overrides: Partial<Project> = {}): Project {
	return getGetProjectResponseMock({
		name,
		network_count: 1,
		last_updated_at: minutesAgo(5),
		...overrides,
	});
}

function network(
	name: string,
	overrides: Partial<NetworkSummary> = {},
): NetworkSummary {
	return {
		project: "gb",
		name,
		framework: "PyPSA",
		created_at: minutesAgo(60),
		updated_at: minutesAgo(5),
		version_id: "v1",
		status: "not_run",
		unfinished_run_status: null,
		component_counts: { buses: 3, lines: 2, generators: 1 },
		snapshot_count: 24,
		...overrides,
	};
}

const byAria = (attribute: string) => (a: Element, b: Element) =>
	Number(a.getAttribute(attribute)) - Number(b.getAttribute(attribute));

async function networkRows() {
	const networks = await section("Networks");
	await networks.findAllByRole("gridcell");
	return networks
		.getAllByRole("row")
		.filter((row) => within(row).queryAllByRole("gridcell").length > 0)
		.sort(byAria("aria-rowindex"))
		.map((row) =>
			within(row)
				.getAllByRole("gridcell")
				.sort(byAria("aria-colindex"))
				.map((cell) => cell.textContent),
		);
}

function page<T>(items: T[]) {
	return { items, total: items.length, limit: items.length, offset: 0 };
}

async function section(name: string) {
	return within(await screen.findByRole("region", { name }));
}

let listProjectsUrls: URL[];

beforeEach(() => {
	listProjectsUrls = [];
	server.use(
		getListRunsMockHandler(page([])),
		getListProjectsMockHandler(({ request }) => {
			listProjectsUrls.push(new URL(request.url));
			return page([project("gb")]);
		}),
		getListAllNetworksMockHandler(page([])),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

test("recent runs show the latest first, and a running one settles without more requests", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let answer = [run("r1", "running", 1), run("r2", "succeeded", 10)];
	let requests = 0;
	server.use(
		getListRunsMockHandler(() => {
			requests += 1;
			return page(answer);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	const cards = await (await section("Recent runs")).findAllByRole("link");
	expect(cards.map((card) => card.textContent)).toEqual([
		expect.stringMatching(/^r1Running/),
		expect.stringMatching(/^r2Succeeded/),
	]);
	expect(cards[0]).toHaveAttribute("href", "/projects/gb/networks/r1");
	answer = [run("r1", "succeeded", 1), run("r2", "succeeded", 10)];

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(
		await (await section("Recent runs")).findByRole("link", {
			name: /^r1Succeeded/,
		}),
	).toBeVisible();
	const settled = requests;
	await act(() => vi.advanceTimersByTimeAsync(20_000));
	expect(requests).toBe(settled);
});

test("opening Home reads each list once", async () => {
	// Arrange
	let runReads = 0;
	server.use(
		getListRunsMockHandler(() => {
			runReads += 1;
			return page([run("r1", "succeeded", 1)]);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	await (await section("Recent runs")).findByRole("link", { name: /^r1/ });
	await (await section("Projects")).findByRole("link", { name: /^gb/ });
	expect(runReads).toBe(1);
	expect(listProjectsUrls).toHaveLength(1);
});

test("a run that lands reads the projects again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let answer = [run("r1", "running", 1)];
	server.use(getListRunsMockHandler(() => page(answer)));
	await renderWithRouter({ initialLocation: "/" });
	await (await section("Recent runs")).findByRole("link", {
		name: /^r1Running/,
	});
	const before = listProjectsUrls.length;
	answer = [run("r1", "succeeded", 1)];

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await (await section("Recent runs")).findByRole("link", {
		name: /^r1Succeeded/,
	});
	await waitFor(() => expect(listProjectsUrls.length).toBe(before + 1));
});

test("a run that lands and leaves the latest four reads the projects again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let answer = [run("r1", "running", 1)];
	server.use(getListRunsMockHandler(() => page(answer)));
	await renderWithRouter({ initialLocation: "/" });
	await (await section("Recent runs")).findByRole("link", {
		name: /^r1Running/,
	});
	const before = listProjectsUrls.length;
	answer = ["r2", "r3", "r4", "r5"].map((id) => run(id, "succeeded", 0));

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await (await section("Recent runs")).findByRole("link", {
		name: /^r5Succeeded/,
	});
	await waitFor(() => expect(listProjectsUrls.length).toBe(before + 1));
});

test("a poll answered 4xx keeps the cards and stops polling", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let requests = 0;
	server.use(
		getListRunsMockHandler(() => {
			requests += 1;
			return page([run("r1", "running", 1)]);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await (await section("Recent runs")).findByRole("link", { name: /^r1/ });
	server.use(
		http.get("*/runs", () => {
			requests += 1;
			return HttpResponse.json(
				{ title: "Not Found", status: 404, detail: "Gone." },
				{ status: 404 },
			);
		}),
	);
	const before = requests;

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await act(() => vi.advanceTimersByTimeAsync(20_000));

	// Assert
	expect(requests).toBe(before + 1);
	expect(
		(await section("Recent runs")).getByRole("link", { name: /^r1Running/ }),
	).toBeVisible();
	expect(screen.queryByText("Gone.")).toBeNull();
});

test("a run with no stored network reads Workflow run and does not link", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler(
			page([getGetRunResponseMock({ status: "succeeded", network: null })]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(
		await (await section("Recent runs")).findByText("Workflow run"),
	).toBeVisible();
	expect((await section("Recent runs")).queryByRole("link")).toBeNull();
});

test("projects come newest first with their counts, and Unassigned only while it holds networks", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(({ request }) => {
			listProjectsUrls.push(new URL(request.url));
			return page([
				project("gb", { network_count: 2, last_updated_at: minutesAgo(1) }),
				project("_unassigned", { network_count: 1 }),
				project("vn"),
			]);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	const cards = await (await section("Projects")).findAllByRole("link", {
		name: /networks? ·/,
	});
	expect(cards.map((card) => card.textContent)).toEqual([
		"gb2 networks · Updated 1 minute ago",
		"Unassigned1 network · Updated 5 minutes ago",
		"vn1 network · Updated 5 minutes ago",
	]);
	expect(cards[1]).toHaveAttribute("href", "/projects/_unassigned");
	expect(
		(await section("Projects")).getByRole("link", { name: "View all" }),
	).toHaveAttribute("href", "/projects");
	expect(listProjectsUrls[0]?.searchParams.get("sort")).toBe(
		"-last_updated_at",
	);
	expect(screen.queryByRole("region", { name: "Recent runs" })).toBeNull();
});

test("an empty Unassigned project gets no card, and six projects are shown at most", async () => {
	// Arrange
	const names = ["a", "b", "c", "d", "e", "f", "g"];
	server.use(
		getListProjectsMockHandler(
			page([
				project("_unassigned", { network_count: 0 }),
				...names.map((name) => project(name)),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	const cards = await (await section("Projects")).findAllByRole("link", {
		name: /network ·/,
	});
	expect(cards.map((card) => card.getAttribute("href"))).toEqual(
		names.slice(0, 6).map((name) => `/projects/${name}`),
	);
});

test("the Unassigned project's page names it Unassigned", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/projects/_unassigned" });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Unassigned" }),
	).toBeVisible();
});

test("a slow load shows four placeholder runs and three placeholder projects", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		http.get("*/runs", async () => {
			await answered;
			return HttpResponse.json(page([]));
		}),
		http.get("*/projects", async () => {
			await answered;
			return HttpResponse.json(page([]));
		}),
	);

	// Act
	// Not awaited yet: the router's load waits on the loader, which waits on `answered`.
	const rendered = renderWithRouter({ initialLocation: "/" });

	// Assert
	const placeholders = async (name: string) =>
		(await screen.findByRole("region", { name })).querySelectorAll(
			"[data-slot=skeleton]",
		).length;
	expect(await placeholders("Recent runs")).toBe(4);
	expect(await placeholders("Projects")).toBe(3);
	answer();
	await rendered;
});

test("a failed project read shows its detail in Projects alone", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler(page([run("r1", "succeeded", 1)])),
		http.get("*/projects", () =>
			HttpResponse.json(
				{
					title: "Server error",
					status: 500,
					detail: "The warehouse is down.",
				},
				{ status: 500 },
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(
		await (await section("Projects")).findByText("The warehouse is down."),
	).toBeVisible();
	expect(
		await (await section("Recent runs")).findByRole("link", { name: /^r1/ }),
	).toBeVisible();
});

test("networks list as the server orders them, each with its project, counts and last solve", async () => {
	// Arrange
	let listed: URL | undefined;
	server.use(
		getListAllNetworksMockHandler(({ request }) => {
			listed = new URL(request.url);
			return page([
				network("zonal", {
					updated_at: minutesAgo(1),
					status: "infeasible",
					component_counts: { buses: 1200, generators: 4 },
					snapshot_count: 8760,
				}),
				network("draft", { project: "_unassigned" }),
				network("base", { project: "vn", status: "succeeded" }),
			]);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(await networkRows()).toEqual([
		[
			"zonal",
			"gb",
			"1,200",
			"0",
			"4",
			"8,760",
			"Infeasible",
			"1 minute ago",
			"",
		],
		[
			"draft",
			"Unassigned",
			"3",
			"2",
			"1",
			"24",
			"Not run",
			"5 minutes ago",
			"",
		],
		["base", "vn", "3", "2", "1", "24", "Succeeded", "5 minutes ago", ""],
	]);
	expect(listed?.searchParams.get("sort")).toBe("-updated_at");
	expect(listed?.searchParams.get("limit")).toBe("6");
	expect(
		(await section("Networks")).queryByRole("link", { name: "View all" }),
	).toBeNull();
});

test("a network's bus count opens its buses, and the rest of its row opens the network", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(page([network("base")])),
		getGetNetworkMockHandler(),
	);
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const networks = await section("Networks");
	expect(await networks.findByRole("link", { name: "3" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/base/components/buses",
	);
	expect(networks.getByRole("link", { name: "2" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/base/components/lines",
	);
	expect(networks.getByRole("link", { name: "1" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/base/components/generators",
	);

	// Act
	await userEvent.click(networks.getByText("5 minutes ago"));

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/gb/networks/base"),
	);
});

test("clicking a Networks header does not reorder the rows", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(
			page([network("b"), network("a"), network("c")]),
		),
	);
	await renderWithRouter({ initialLocation: "/" });
	const networks = await section("Networks");

	const name = await networks.findByRole("columnheader", { name: "Name" });

	// Act
	await userEvent.click(within(name).getByText("Name"));
	name.focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect((await networkRows()).map(([first]) => first)).toEqual([
		"b",
		"a",
		"c",
	]);
});

test("a solving network reads Running from its own run, and its outcome once that run ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const settledNetwork = network("settled", { status: "succeeded" });
	let networks = [
		network("solving", { unfinished_run_status: "running" }),
		settledNetwork,
	];
	let latest = run("solving", "running", 1);
	let networkReads = 0;
	const runReads: (string | null)[] = [];
	server.use(
		getListAllNetworksMockHandler(() => {
			networkReads += 1;
			return page(networks);
		}),
		getListRunsMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			if (!asked.has("network")) return page([]);
			runReads.push(`${asked.get("project")}/${asked.get("network")}`);
			return page([latest]);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	expect((await networkRows()).map((cells) => cells[6])).toEqual([
		"Running",
		"Succeeded",
	]);
	await waitFor(() => expect(runReads).toHaveLength(1));
	networks = [network("solving", { status: "failed" }), settledNetwork];
	latest = run("solving", "failed", 1);

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(async () =>
		expect((await networkRows()).map((cells) => cells[6])).toEqual([
			"Failed",
			"Succeeded",
		]),
	);
	expect(networkReads).toBe(2);
	const settled = runReads.length;
	await act(() => vi.advanceTimersByTimeAsync(20_000));
	expect(runReads).toHaveLength(settled);
	expect(new Set(runReads)).toEqual(new Set(["gb/solving"]));
	expect(networkReads).toBe(2);
});

test("a network solved again reads Running, not its earlier run's end, and the list is not read again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let networks = [network("solving", { unfinished_run_status: "running" })];
	let latest = run("first", "running", 1);
	let networkReads = 0;
	server.use(
		getListAllNetworksMockHandler(() => {
			networkReads += 1;
			return page(networks);
		}),
		getListRunsMockHandler(({ request }) =>
			page(new URL(request.url).searchParams.has("network") ? [latest] : []),
		),
	);
	await renderWithRouter({ initialLocation: "/" });
	await networkRows();
	networks = [network("solving", { status: "succeeded" })];
	latest = run("first", "succeeded", 1);
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(async () =>
		expect((await networkRows()).map((cells) => cells[6])).toEqual([
			"Succeeded",
		]),
	);
	networks = [network("solving", { unfinished_run_status: "running" })];
	latest = run("second", "running", 0);

	// Act
	await act(() => vi.advanceTimersByTimeAsync(60_000));
	await act(() => window.dispatchEvent(new Event("visibilitychange")));

	// Assert
	await waitFor(async () =>
		expect((await networkRows()).map((cells) => cells[6])).toEqual(["Running"]),
	);
	await act(() => vi.advanceTimersByTimeAsync(4_000));
	expect(networkReads).toBe(3);
});

test("a run that starts as the last one ends keeps its row polled until it too ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let networks = [network("solving", { unfinished_run_status: "running" })];
	let latest = run("first", "running", 1);
	server.use(
		getListAllNetworksMockHandler(() => page(networks)),
		getListRunsMockHandler(({ request }) =>
			page(new URL(request.url).searchParams.has("network") ? [latest] : []),
		),
	);
	await renderWithRouter({ initialLocation: "/" });
	await networkRows();
	latest = run("first", "succeeded", 1);
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	latest = run("second", "running", 0);
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	networks = [network("solving", { status: "failed" })];
	latest = run("second", "failed", 0);

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(async () =>
		expect((await networkRows()).map((cells) => cells[6])).toEqual(["Failed"]),
	);
});

test("a list re-read slower than the poll still lands its outcome", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let networks = [network("solving", { unfinished_run_status: "running" })];
	let latest = run("first", "running", 1);
	let slow = false;
	server.use(
		getListAllNetworksMockHandler(async () => {
			if (slow) await new Promise((resolve) => setTimeout(resolve, 6_000));
			return page(networks);
		}),
		getListRunsMockHandler(({ request }) =>
			page(new URL(request.url).searchParams.has("network") ? [latest] : []),
		),
	);
	await renderWithRouter({ initialLocation: "/" });
	await networkRows();
	latest = run("first", "failed", 1);
	networks = [network("solving", { status: "failed" })];
	slow = true;
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Act
	await act(() => vi.advanceTimersByTimeAsync(7_000));

	// Assert
	expect((await networkRows()).map((cells) => cells[6])).toEqual(["Failed"]);
});

test("a queued network reads Queued before its run is read", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(
			page([network("waiting", { unfinished_run_status: "queued" })]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect((await networkRows()).map((cells) => cells[6])).toEqual(["Queued"]);
});

test("a slow load shows six placeholder networks", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		http.get("*/networks", async () => {
			await answered;
			return HttpResponse.json(page([]));
		}),
	);

	// Act
	const rendered = renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(
		(await screen.findByRole("region", { name: "Networks" })).querySelectorAll(
			"[data-slot=skeleton]",
		),
	).toHaveLength(6);
	answer();
	await rendered;
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Networks" })).toBeNull(),
	);
});

test("a failed network read shows its detail in Networks alone", async () => {
	// Arrange
	server.use(
		http.get("*/networks", () =>
			HttpResponse.json(
				{ title: "Server error", status: 500, detail: "No networks today." },
				{ status: 500 },
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(
		await (await section("Networks")).findByText("No networks today."),
	).toBeVisible();
	expect(
		await (await section("Projects")).findByRole("link", { name: /^gb/ }),
	).toBeVisible();
});

test("a first visit shows how to build a first network, with the header's buttons and no sections", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(page([project("_unassigned")])),
		getListRunsMockHandler(page([run("orphan", "succeeded", 1)])),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Build your first network" }),
	).toBeVisible();
	expect(
		screen.getByRole("button", { name: /^Import a network/ }),
	).toBeDisabled();
	expect(screen.getByRole("button", { name: /^Blank network/ })).toBeDisabled();
	expect(screen.getByRole("button", { name: "New network" })).toBeVisible();
	expect(screen.getByRole("button", { name: "New project" })).toBeVisible();
	for (const name of ["Recent runs", "Projects", "Networks"])
		expect(screen.queryByRole("region", { name })).toBeNull();
});

test("a project with no networks shows Projects, not the first visit", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(page([project("gb", { network_count: 0 })])),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(await screen.findByRole("region", { name: "Projects" })).toBeVisible();
	expect(
		screen.queryByRole("heading", { name: "Build your first network" }),
	).toBeNull();
});
