import { getGetCapabilitiesQueryKey } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionResponseMock,
	getListAllNetworksMockHandler,
	getListNetworkVersionsMockHandler,
	getWriteNetworkTimestepsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunResponseMock,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { READ_RUNS } from "@/features/home/constants";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isActivityRead } from "@/test/activity";
import { heardElsewhere } from "@/test/other-tabs";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { capabilities, server } from "@/test/server";
import { anotherTab, holdElsewhere } from "@/test/web-locks";

const minutesAgo = (minutes: number) =>
	new Date(Date.now() - minutes * 60_000).toISOString();

function run(id: string, status: Run["status"], startedMinutesAgo: number) {
	return getGetRunResponseMock({
		id,
		status,
		network: { project: "gb", name: id, version_id: "v1" },
		is_network_absent: false,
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
		latest_run_status: null,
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

const lastSolves = async () => (await networkRows()).map((cells) => cells[6]);

function serveSolving(
	networks = [network("solving", { latest_run_status: "running" })],
	latest = run("first", "running", 1),
) {
	const served = {
		networks,
		latest,
		networkReads: 0,
		runReads: [] as string[],
	};
	server.use(
		getListAllNetworksMockHandler(() => {
			served.networkReads += 1;
			return page(served.networks);
		}),
		getListRunsMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			if (!asked.has("network")) return page([]);
			served.runReads.push(`${asked.get("project")}/${asked.get("network")}`);
			return page([served.latest]);
		}),
	);
	return served;
}

function declared(...tokens: string[]) {
	return getListFrameworkComponentTypesMockHandler({
		items: tokens.map((token) => ({
			url_token: token,
			component_type: token,
			field_count: 1,
			display: {
				glyph: "generic",
				rank: 0,
				visibility: "always",
				section: { slug: "other", rank: 0 },
				parent: null,
			},
		})),
	});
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
		getListFrameworkComponentTypesMockHandler({ items: [] }),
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
	expect(cards[0]).toHaveAttribute(
		"href",
		"/projects/gb/networks/r1/solve?run=r1",
	);
	answer = [run("r1", "succeeded", 1), run("r2", "succeeded", 10)];

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(
		await (await section("Recent runs")).findByRole("link", {
			name: /^r1Succeeded/,
		}),
	).toBeVisible();
	const settled = requests;
	await act(async () => vi.advanceTimersByTimeAsync(20_000));
	expect(requests).toBe(settled);
});

test("while MCP is served, the project list picks up a project saved while Home is open, and a refusal stops the poll", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let projects = [project("gb")];
	let reads = 0;
	let refused = false;
	server.use(
		getGetCapabilitiesMockHandler(capabilities({ mcp: true })),
		http.get("*/projects", () => {
			reads += 1;
			if (refused) {
				return HttpResponse.json(
					{
						type: "/problems/invalid",
						title: "invalid",
						status: 422,
						detail: "no",
					},
					{
						status: 422,
						headers: { "content-type": "application/problem+json" },
					},
				);
			}
			return HttpResponse.json(page(projects));
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await (await section("Projects")).findByRole("link", { name: /^gb/ });
	const first = reads;
	projects = [project("gb"), project("fr")];

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

	// Assert
	expect(
		await (await section("Projects")).findByRole("link", { name: /^fr/ }),
	).toBeVisible();
	expect(reads).toBeGreaterThan(first);
	refused = true;
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
	const stopped = reads;
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 3));
	expect(reads).toBe(stopped);
});

test("while MCP is not served, Home does not poll the project list", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let reads = 0;
	server.use(
		http.get("*/projects", () => {
			reads += 1;
			return HttpResponse.json(page([project("gb")]));
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await (await section("Projects")).findByRole("link", { name: /^gb/ });
	const first = reads;

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 3));

	// Assert
	expect(reads).toBe(first);
});

test.each([
	["running", /^r1Running/],
	["succeeded", /^r1Succeeded/],
] as const)(
	"while MCP is served, a solve started elsewhere that is %s at the next read appears in the recent runs",
	async (status, name) => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let answer: Run[] = [];
		server.use(
			getGetCapabilitiesMockHandler(capabilities({ mcp: true })),
			getListRunsMockHandler(() => page(answer)),
		);
		await renderWithRouter({ initialLocation: "/" });
		await (await section("Projects")).findByRole("link", { name: /^gb/ });
		expect(screen.queryByRole("region", { name: "Recent runs" })).toBeNull();
		answer = [run("r1", status, 1)];

		// Act
		await act(async () => vi.advanceTimersByTimeAsync(5_000));

		// Assert
		expect(
			await (await section("Recent runs")).findByRole("link", { name }),
		).toBeVisible();
	},
);

test("while MCP is served, a failed read of the capabilities stops the project list poll", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let reads = 0;
	let unavailable = false;
	server.use(
		http.get("*/capabilities", () =>
			unavailable
				? HttpResponse.json(
						{
							type: "/problems/unavailable",
							title: "unavailable",
							status: 503,
							detail: "busy",
						},
						{
							status: 503,
							headers: { "content-type": "application/problem+json" },
						},
					)
				: HttpResponse.json(capabilities({ mcp: true })),
		),
		http.get("*/projects", () => {
			reads += 1;
			return HttpResponse.json(page([project("gb")]));
		}),
	);
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	await (await section("Projects")).findByRole("link", { name: /^gb/ });
	unavailable = true;

	// Act
	await act(async () =>
		queryClient.refetchQueries({ queryKey: getGetCapabilitiesQueryKey() }),
	);
	const stopped = reads;
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 3));

	// Assert
	expect(reads).toBe(stopped);
});

test("Recent runs leaves out a run of a deleted network and fills its place", async () => {
	// Arrange
	const listed = [
		{ ...run("gone", "succeeded", 1), is_network_absent: true },
		...["r1", "r2", "r3", "r4"].map((id, at) => run(id, "succeeded", at + 2)),
	];
	// The handler honours `limit`, so the section only fills its four cards if it reads
	// more runs than it draws.
	server.use(
		getListRunsMockHandler(({ request }) => {
			const asked = Number(new URL(request.url).searchParams.get("limit"));
			return page(listed.slice(0, asked));
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	const cards = await (await section("Recent runs")).findAllByRole("link");
	expect(cards.map((card) => card.textContent)).toEqual([
		expect.stringMatching(/^r1/),
		expect.stringMatching(/^r2/),
		expect.stringMatching(/^r3/),
		expect.stringMatching(/^r4/),
	]);
});

test("Recent runs does not poll for a queued run it read but does not draw", async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	// Arrange
	let reads = 0;
	const listed = [
		...["r1", "r2", "r3", "r4"].map((id, at) => run(id, "succeeded", at + 2)),
		run("queued-but-unseen", "queued", 1),
	];
	// Only Home's own read: the tray keys its list on a different limit, and it polls for
	// the queued run by design.
	server.use(
		getListRunsMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("limit") === String(READ_RUNS))
				reads += 1;
			return page(listed);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await (await section("Recent runs")).findByRole("link", { name: /^r1/ });
	const stopped = reads;

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 3));

	// Assert
	expect(reads).toBe(stopped);
});

test("a run still solving a deleted network keeps its card, and the card links nowhere", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler(
			page([{ ...run("going", "running", 1), is_network_absent: true }]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	const runs = await section("Recent runs");
	expect(await runs.findByText("going")).toBeVisible();
	// The network is gone, so its solve page would answer not found.
	expect(runs.queryByRole("link")).toBeNull();
});

test("Recent runs is not drawn when every run it read names a deleted network", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler(
			page([{ ...run("gone", "succeeded", 1), is_network_absent: true }]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	await screen.findByRole("region", { name: "Projects" });
	expect(screen.queryByRole("region", { name: "Recent runs" })).toBeNull();
});

test("a power flow that partly converged says so on its card, and a clean success does not", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler(
			page([
				{
					...run("r1", "succeeded", 1),
					warnings: [{ type: "pf-not-converged", detail: "Not everywhere." }],
				},
				{ ...run("r2", "succeeded", 10), warnings: [] },
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	const cards = await (await section("Recent runs")).findAllByRole("link");
	expect(cards.map((card) => card.textContent)).toEqual([
		expect.stringMatching(/^r1Succeeded · partly converged\d/),
		expect.stringMatching(/^r2Succeeded\d/),
	]);
});

test("a run card opens that run on its network's Solve page", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler(
			page([run("r1", "succeeded", 1), run("r2", "failed", 10)]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(
		await (await section("Recent runs")).findByRole("link", { name: /^r2/ }),
	).toHaveAttribute("href", "/projects/gb/networks/r2/solve?run=r2");
});

test("opening Home reads each list once", async () => {
	// Arrange
	let runReads = 0;
	server.use(
		getListRunsMockHandler(({ request }) => {
			if (isActivityRead(request)) return page([]);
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
	server.use(
		getListRunsMockHandler(({ request }) =>
			page(isActivityRead(request) ? [] : answer),
		),
	);
	await renderWithRouter({ initialLocation: "/" });
	await (await section("Recent runs")).findByRole("link", {
		name: /^r1Running/,
	});
	const before = listProjectsUrls.length;
	answer = [run("r1", "succeeded", 1)];

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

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
	server.use(
		getListRunsMockHandler(({ request }) =>
			page(isActivityRead(request) ? [] : answer),
		),
	);
	await renderWithRouter({ initialLocation: "/" });
	await (await section("Recent runs")).findByRole("link", {
		name: /^r1Running/,
	});
	const before = listProjectsUrls.length;
	answer = ["r2", "r3", "r4", "r5"].map((id) => run(id, "succeeded", 0));

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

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
		getListRunsMockHandler(({ request }) => {
			if (isActivityRead(request)) return page([]);
			requests += 1;
			return page([run("r1", "running", 1)]);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await (await section("Recent runs")).findByRole("link", { name: /^r1/ });
	server.use(
		http.get("*/runs", ({ request }) => {
			if (!isActivityRead(request)) requests += 1;
			return HttpResponse.json(
				{ title: "Not Found", status: 404, detail: "Gone." },
				{ status: 404 },
			);
		}),
	);
	const before = requests;

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	await act(async () => vi.advanceTimersByTimeAsync(20_000));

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
			page([
				getGetRunResponseMock({
					status: "succeeded",
					network: null,
					is_network_absent: false,
				}),
			]),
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

test("projects come newest first with their counts, each with its menu", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(({ request }) => {
			listProjectsUrls.push(new URL(request.url));
			return page([
				project("gb", { network_count: 2, last_updated_at: minutesAgo(1) }),
				project("za", { network_count: 1 }),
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
		"gb2 networks · Updated 1m ago",
		"za1 network · Updated 5m ago",
		"vn1 network · Updated 5m ago",
	]);
	expect(cards[1]).toHaveAttribute("href", "/projects/za");
	await userEvent.click(screen.getByRole("button", { name: "Actions for za" }));
	expect(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	).toBeVisible();
	expect(
		screen.getByRole("menuitem", { name: "Delete project…" }),
	).toBeVisible();
	expect(
		(await section("Projects")).getByRole("link", { name: "View all" }),
	).toHaveAttribute("href", "/projects");
	expect(listProjectsUrls[0]?.searchParams.get("sort")).toBe(
		"-last_updated_at",
	);
	expect(screen.queryByRole("region", { name: "Recent runs" })).toBeNull();
});

test("six projects are asked for at most", async () => {
	// Arrange
	let listed: URL | undefined;
	server.use(
		getListProjectsMockHandler(({ request }) => {
			listed = new URL(request.url);
			return page([project("a")]);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	await (await section("Projects")).findByRole("link", { name: /network ·/ });
	expect(listed?.searchParams.get("limit")).toBe("6");
});

test("a slow load shows four placeholder runs, three projects and six networks", async () => {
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
		http.get("*/networks", async () => {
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
	expect(await placeholders("Networks")).toBe(6);
	answer();
	await rendered;
});

test("a failed project read shows an alert in Projects alone, and Try again reads it again", async () => {
	// Arrange
	let failing = true;
	server.use(
		getListRunsMockHandler(page([run("r1", "succeeded", 1)])),
		getListProjectsMockHandler(() => {
			if (failing)
				throw HttpResponse.json(
					{
						title: "Server error",
						status: 500,
						detail: "The warehouse is down.",
					},
					{ status: 500 },
				);
			return page([project("gb")]);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	const alert = await (await section("Projects")).findByRole("alert");

	// Assert
	expect(alert).toHaveTextContent("Could not load this section");
	expect(alert).toHaveTextContent("The warehouse is down.");
	expect(
		await (await section("Recent runs")).findByRole("link", { name: /^r1/ }),
	).toBeVisible();

	// Act
	failing = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(
		await (await section("Projects")).findByRole("link", { name: /^gb/ }),
	).toBeVisible();
});

test("networks list as the server orders them, even after a header click, each with its project, counts and last solve", async () => {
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
				network("draft", { project: "za" }),
				network("base", {
					project: "vn",
					status: "succeeded",
					latest_run_status: "succeeded",
				}),
			]);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(await (await section("Networks")).findByText("Name"));

	// Assert
	expect(await networkRows()).toEqual([
		["zonal", "gb", "1,200", "0", "4", "8,760", "Infeasible", "1m ago", ""],
		["draft", "za", "3", "2", "1", "24", "Not run", "5m ago", ""],
		["base", "vn", "3", "2", "1", "24", "Succeeded", "5m ago", ""],
	]);
	expect(listed?.searchParams.get("sort")).toBe("-updated_at");
	expect(listed?.searchParams.get("limit")).toBe("6");
});

test("a network whose version holds results but has no run reads Results, no run", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(
			page([
				network("imported", { status: "succeeded" }),
				network("cancelled", {
					status: "not_run",
					latest_run_status: "cancelled",
				}),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(await lastSolves()).toEqual(["Results, no run", "Cancelled"]);
});

test("a network whose solve ended infeasible reads Infeasible, not the run's Failed", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(
			page([
				network("infeasible", {
					status: "infeasible",
					latest_run_status: "failed",
				}),
				network("broken", { status: "failed", latest_run_status: "failed" }),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(await lastSolves()).toEqual(["Infeasible", "Failed"]);
});

test("the Networks section's View all opens every network with the Networks tab lit", async () => {
	// Arrange
	server.use(getListAllNetworksMockHandler(page([network("base")])));
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const tab = screen.getByRole("link", { name: "Networks" });
	expect(tab).not.toHaveAttribute("aria-current");

	// Act
	await userEvent.click(
		(await section("Networks")).getByRole("link", { name: "View all" }),
	);

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/networks"));
	expect(screen.getByRole("link", { name: "Networks" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(screen.getByRole("link", { name: "Home" })).not.toHaveAttribute(
		"aria-current",
	);
});

test("a count of a type the network's framework does not declare, and the network holds none of, is plain text", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(
			page([network("bare", { framework: "Calliope", component_counts: {} })]),
		),
		declared("nodes", "techs"),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect((await networkRows()).map((row) => row.slice(2, 5))).toEqual([
		["0", "0", "0"],
	]);
	expect(
		(await section("Networks"))
			.getAllByRole("gridcell")
			.flatMap((cell) => within(cell).queryAllByRole("link"))
			.map((link) => link.textContent),
	).toEqual(["bare"]);
});

test("a network's bus count opens its buses, and the rest of its row opens the network", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(page([network("base")])),
		getGetNetworkMockHandler(),
		declared("buses", "lines", "generators"),
	);
	overviewReads();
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
	await userEvent.click(networks.getByText("5m ago"));

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/gb/networks/base"),
	);
});

test("a network the list reports queued reads Running from its own run, and its outcome once that run ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const settledNetwork = network("settled", {
		status: "succeeded",
		latest_run_status: "succeeded",
	});
	const served = serveSolving([
		network("solving", { latest_run_status: "queued" }),
		settledNetwork,
	]);
	await renderWithRouter({ initialLocation: "/" });
	await waitFor(async () =>
		expect(await lastSolves()).toEqual(["Running", "Succeeded"]),
	);
	expect(served.networkReads).toBe(1);
	await waitFor(() => expect(served.runReads).toHaveLength(1));
	served.networks = [
		network("solving", { status: "failed", latest_run_status: "failed" }),
		settledNetwork,
	];
	served.latest = run("first", "failed", 1);
	const projectReads = listProjectsUrls.length;

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(async () =>
		expect(await lastSolves()).toEqual(["Failed", "Succeeded"]),
	);
	expect(served.networkReads).toBe(2);
	expect(listProjectsUrls).toHaveLength(projectReads + 1);
	const settled = served.runReads.length;
	await act(async () => vi.advanceTimersByTimeAsync(20_000));
	expect(served.runReads).toHaveLength(settled);
	expect(new Set(served.runReads)).toEqual(new Set(["gb/solving"]));
	expect(served.networkReads).toBe(2);
});

test("a network solved again reads Running, and its earlier run's end does not re-read the list", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const served = serveSolving();
	await renderWithRouter({ initialLocation: "/" });
	await networkRows();
	served.networks = [
		network("solving", { status: "succeeded", latest_run_status: "succeeded" }),
	];
	served.latest = run("first", "succeeded", 1);
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(async () => expect(await lastSolves()).toEqual(["Succeeded"]));
	served.networks = [
		network("solving", {
			status: "succeeded",
			latest_run_status: "running",
		}),
	];
	served.latest = run("second", "running", 0);

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(60_000));
	await act(async () => window.dispatchEvent(new Event("visibilitychange")));

	// Assert
	await waitFor(async () => expect(await lastSolves()).toEqual(["Running"]));
	await act(async () => vi.advanceTimersByTimeAsync(4_000));
	expect(served.networkReads).toBe(3);
});

test("a run that starts as the last one ends keeps its row polled until it too ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const served = serveSolving();
	await renderWithRouter({ initialLocation: "/" });
	await networkRows();
	served.latest = run("first", "succeeded", 1);
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	served.latest = run("second", "running", 0);
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	served.networks = [network("solving", { status: "failed" })];
	served.latest = run("second", "failed", 0);

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(async () => expect(await lastSolves()).toEqual(["Failed"]));
});

test("a list that still reports a run that ended is read again once, not on every poll", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const served = serveSolving();
	await renderWithRouter({ initialLocation: "/" });
	await networkRows();
	served.latest = run("first", "failed", 1);
	const projectReads = listProjectsUrls.length;

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(30_000));

	// Assert
	expect(served.networkReads).toBe(2);
	expect(listProjectsUrls).toHaveLength(projectReads + 1);
});

test("a list re-read slower than the poll still lands its outcome", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const served = serveSolving();
	let slow = false;
	server.use(
		getListAllNetworksMockHandler(async () => {
			if (slow) await new Promise((resolve) => setTimeout(resolve, 6_000));
			return page(served.networks);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await networkRows();
	served.latest = run("first", "failed", 1);
	served.networks = [network("solving", { status: "failed" })];
	slow = true;
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(7_000));

	// Assert
	expect(await lastSolves()).toEqual(["Failed"]);
});

test("a queued network reads Queued before its run is read", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(
			page([network("waiting", { latest_run_status: "queued" })]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(await lastSolves()).toEqual(["Queued"]);
});

test("an empty network list hides Networks", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	await (await section("Projects")).findByRole("link", { name: /^gb/ });
	expect(screen.queryByRole("region", { name: "Networks" })).toBeNull();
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
		getListProjectsMockHandler(page([])),
		getListRunsMockHandler(page([run("orphan", "succeeded", 1)])),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Build your first network" }),
	).toBeVisible();
	expect(
		screen.getByRole("button", { name: "Import a network" }),
	).toBeEnabled();
	expect(screen.getByRole("button", { name: "Blank network" })).toBeEnabled();
	expect(screen.getByRole("button", { name: "New network" })).toBeVisible();
	expect(screen.getByRole("button", { name: "New project" })).toBeVisible();
	for (const name of ["Recent runs", "Projects", "Networks"])
		expect(screen.queryByRole("region", { name })).toBeNull();
});

test("a failed network read over no projects shows Networks and its detail, not the first visit", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(page([])),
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
		screen.queryByRole("heading", { name: "Build your first network" }),
	).toBeNull();
});

test("a failed project read over no networks shows Projects and its detail, not the first visit", async () => {
	// Arrange
	server.use(
		http.get("*/projects", () =>
			HttpResponse.json(
				{ title: "Server error", status: 500, detail: "No projects today." },
				{ status: 500 },
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(
		await (await section("Projects")).findByText("No projects today."),
	).toBeVisible();
	expect(
		screen.queryByRole("heading", { name: "Build your first network" }),
	).toBeNull();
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

function serveQuickLook(
	read: () => Network = () =>
		getGetNetworkResponseMock({
			project: "gb",
			name: "base",
			framework: "pypsa",
			description: "Great Britain in 20 zones.",
			status: "not_run",
			updated_at: minutesAgo(5),
			timesteps: ["2019-01-01T00:00:00", "2019-01-01T01:00:00"],
			component_counts: { buses: 3, lines: 2, generators: 1 },
		}),
) {
	server.use(
		getListAllNetworksMockHandler(page([network("base")])),
		getGetNetworkMockHandler(read),
		getListNetworkVersionsMockHandler({ items: [] }),
		declared("buses", "lines", "generators"),
		getGetNetworkSnapshotWeightingsMockHandler({
			version_id: "v1",
			weightings: { objective: [1, 1] },
		}),
		getGetCapabilitiesMockHandler(),
	);
}

function problem(status: number, detail: string) {
	return HttpResponse.json(
		{ status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

async function quickLookFromInfo() {
	const networks = await section("Networks");
	await userEvent.click(
		await networks.findByRole("button", { name: "Quick look at base" }),
	);
	return within(await screen.findByRole("dialog", { name: "Quick look" }));
}

test("the ⓘ on a row opens Quick look over Home with the network's name, description, components and facts", async () => {
	// Arrange
	serveQuickLook();
	const { router } = await renderWithRouter({ initialLocation: "/" });

	// Act
	const drawer = await quickLookFromInfo();

	// Assert
	expect(drawer.getByText("base")).toBeVisible();
	expect(await drawer.findByText("Great Britain in 20 zones.")).toBeVisible();
	expect(await drawer.findByRole("link", { name: /^Buses/ })).toHaveAttribute(
		"href",
		"/projects/gb/networks/base/components/buses",
	);
	const facts = within(drawer.getByRole("list", { name: "Facts" }));
	expect(facts.getByRole("link", { name: /^Project/ })).toHaveAttribute(
		"href",
		"/projects/gb",
	);
	expect(facts.getByRole("button", { name: /^Snapshots/ })).toBeVisible();
	expect(facts.getByText("Last solve")).toBeVisible();
	expect(facts.getByText("Last updated")).toBeVisible();
	expect(router.history.location.pathname).toBe("/");
});

test("Quick look in a row's ⋯ opens the same drawer, and Escape closes it with focus back on the ⋯", async () => {
	// Arrange
	serveQuickLook();
	await renderWithRouter({ initialLocation: "/" });
	const networks = await section("Networks");
	const actions = await networks.findByRole("button", {
		name: "Actions for base",
	});
	await userEvent.click(actions);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Quick look" }),
	);
	const drawer = within(
		await screen.findByRole("dialog", { name: "Quick look" }),
	);
	expect(await drawer.findByText("Great Britain in 20 zones.")).toBeVisible();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Quick look" }),
		).not.toBeInTheDocument(),
	);
	expect(actions).toHaveFocus();
});

test("Snapshots in Quick look opens Edit time axis for that network", async () => {
	// Arrange
	serveQuickLook();
	await renderWithRouter({ initialLocation: "/" });
	const drawer = await quickLookFromInfo();

	// Act
	await userEvent.click(
		await drawer.findByRole("button", { name: /^Snapshots/ }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Edit time axis" }),
	).toBeVisible();
});

test("Snapshots in Quick look writes nothing while another tab has the network open, and says so", async () => {
	// Arrange
	serveQuickLook();
	let written = 0;
	server.use(
		getWriteNetworkTimestepsMockHandler(() => {
			written += 1;
			return getGetNetworkVersionResponseMock({ version_id: "v3" });
		}),
	);
	holdElsewhere("conductor.draft/gb/base");
	await renderWithRouter({ initialLocation: "/" });
	const drawer = await quickLookFromInfo();
	await userEvent.click(
		await drawer.findByRole("button", { name: /^Snapshots/ }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Edit time axis" }),
	);
	await userEvent.click(await dialog.findByRole("button", { name: "None" }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save time axis" }));

	// Assert
	expect(await dialog.findByText("Another tab has base open.")).toBeVisible();
	expect(written).toBe(0);
});

test("a slow Quick look write answers another tab's Take over, hands the lock over once it lands, and is saved", async () => {
	// Arrange
	serveQuickLook();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let sent = false;
	server.use(
		getWriteNetworkTimestepsMockHandler(async () => {
			sent = true;
			await answered;
			return getGetNetworkVersionResponseMock({ version_id: "v3" });
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	const drawer = await quickLookFromInfo();
	await userEvent.click(
		await drawer.findByRole("button", { name: /^Snapshots/ }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Edit time axis" }),
	);
	await userEvent.click(await dialog.findByRole("button", { name: "None" }));
	await userEvent.click(dialog.getByRole("button", { name: "Save time axis" }));
	await waitFor(() => expect(sent).toBe(true));
	const heard = heardElsewhere();
	let taken = false;
	void anotherTab()
		.locks.request("conductor.draft/gb/base", () => {
			taken = true;
			return new Promise<void>(() => {});
		})
		.catch(() => undefined);

	// Act
	const taker = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => taker.close());
	taker.postMessage({ kind: "release", key: "gb/base", id: "t1" });

	// Assert
	await waitFor(() =>
		expect(heard).toContainEqual({
			kind: "releasing",
			key: "gb/base",
			id: "t1",
		}),
	);
	expect(taken).toBe(false);
	await act(async () => answer());
	expect(await screen.findByText("Time axis saved")).toBeVisible();
	await waitFor(() => expect(taken).toBe(true));
	expect(heard).toContainEqual({ kind: "released", key: "gb/base", id: "t1" });
});

test("a Quick look write whose lock another tab steals while it is sent is still reported as saved", async () => {
	// Arrange
	serveQuickLook();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let sent = false;
	server.use(
		getWriteNetworkTimestepsMockHandler(async () => {
			sent = true;
			await answered;
			return getGetNetworkVersionResponseMock({ version_id: "v3" });
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	const drawer = await quickLookFromInfo();
	await userEvent.click(
		await drawer.findByRole("button", { name: /^Snapshots/ }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Edit time axis" }),
	);
	await userEvent.click(await dialog.findByRole("button", { name: "None" }));
	await userEvent.click(dialog.getByRole("button", { name: "Save time axis" }));
	await waitFor(() => expect(sent).toBe(true));
	const thief = anotherTab();
	const heldWhileSent = (await navigator.locks.query()).held ?? [];

	// Act
	let stolen = false;
	await act(async () => {
		void thief.locks
			.request("conductor.draft/gb/base", { steal: true }, () => {
				stolen = true;
				return new Promise<void>(() => {});
			})
			.catch(() => undefined);
	});
	await waitFor(() => expect(stolen).toBe(true));
	await act(async () => answer());

	// Assert
	expect(heldWhileSent).toContainEqual(
		expect.objectContaining({ name: "conductor.draft/gb/base" }),
	);
	expect(await screen.findByText("Time axis saved")).toBeVisible();
});

test("Make a copy in Quick look closes it and opens Make a copy for the network", async () => {
	// Arrange
	serveQuickLook();
	await renderWithRouter({ initialLocation: "/" });
	const drawer = await quickLookFromInfo();

	// Act
	await userEvent.click(drawer.getByRole("button", { name: "Make a copy" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	expect(await dialog.findByLabelText("Name")).toHaveValue("base · copy");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Quick look" }),
		).not.toBeInTheDocument(),
	);
});

test("Open in Quick look goes to the network, and Open map to its map", async () => {
	// Arrange
	serveQuickLook();
	overviewReads();
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const drawer = await quickLookFromInfo();
	expect(drawer.getByRole("link", { name: "Open map" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/base/map",
	);

	// Act
	await userEvent.click(drawer.getByRole("link", { name: "Open" }));

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/gb/networks/base"),
	);
});

test("Quick look on a network that no longer exists says so, with only Close", async () => {
	// Arrange
	serveQuickLook(() => {
		throw problem(404, "No such network.");
	});
	await renderWithRouter({ initialLocation: "/" });

	// Act
	const drawer = await quickLookFromInfo();

	// Assert
	expect(
		await drawer.findByText("This network no longer exists."),
	).toBeVisible();
	expect(drawer.queryByRole("link")).not.toBeInTheDocument();
	expect(
		drawer.getAllByRole("button").map((button) => button.textContent),
	).toEqual(["", "Close"]);
});

test("Quick look whose read fails shows the server's detail and tries again", async () => {
	// Arrange
	let fail = true;
	serveQuickLook(() => {
		if (fail) throw problem(500, "The store is down.");
		return getGetNetworkResponseMock({
			project: "gb",
			name: "base",
			framework: "pypsa",
			description: "Great Britain in 20 zones.",
		});
	});
	await renderWithRouter({ initialLocation: "/" });
	const drawer = await quickLookFromInfo();
	expect(await drawer.findByText("The store is down.")).toBeVisible();
	fail = false;

	// Act
	await userEvent.click(drawer.getByRole("button", { name: "Try again" }));

	// Assert
	expect(await drawer.findByText("Great Britain in 20 zones.")).toBeVisible();
});

test("Clicking Buses in Quick look goes to the network's buses and closes it", async () => {
	// Arrange
	serveQuickLook();
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const drawer = await quickLookFromInfo();

	// Act
	await userEvent.click(await drawer.findByRole("link", { name: /^Buses/ }));

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe(
			"/projects/gb/networks/base/components/buses",
		),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Quick look" }),
		).not.toBeInTheDocument(),
	);
});

test("A Ctrl-click on a link in Quick look leaves it open", async () => {
	// Arrange
	serveQuickLook();
	await renderWithRouter({ initialLocation: "/" });
	const drawer = await quickLookFromInfo();
	const buses = await drawer.findByRole("link", { name: /^Buses/ });

	// Act
	const user = userEvent.setup();
	await user.keyboard("{Control>}");
	await user.click(buses);
	await user.keyboard("{/Control}");

	// Assert
	expect(screen.getByRole("dialog", { name: "Quick look" })).toHaveAttribute(
		"data-open",
	);
});

test("Quick look whose weightings answer 404 says the network is gone and stays on Home", async () => {
	// Arrange
	serveQuickLook();
	server.use(
		getGetNetworkSnapshotWeightingsMockHandler(() => {
			throw problem(404, "No such network.");
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: "/" });

	// Act
	const drawer = await quickLookFromInfo();

	// Assert
	expect(
		await drawer.findByText("This network no longer exists."),
	).toBeVisible();
	expect(router.history.location.pathname).toBe("/");
	expect(screen.getByRole("region", { name: "Networks" })).toBeVisible();
});
