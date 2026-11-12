import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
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

test("a project card's menu offers Rename and Delete, not yet available", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await userEvent.click(
		await (await section("Projects")).findByRole("button", {
			name: "Actions for gb",
		}),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		screen.getByRole("menuitem", { name: "Delete project…" }),
	).toHaveAttribute("aria-disabled", "true");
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

test("New network and New project are disabled and say Coming soon", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	const newNetwork = await screen.findByRole("button", { name: "New network" });

	// Act
	await userEvent.hover(newNetwork);

	// Assert
	expect(await screen.findByText("Coming soon")).toBeVisible();
	expect(newNetwork).toHaveAttribute("aria-disabled", "true");
	const more = screen.getByRole("button", {
		name: "More ways to make a network",
	});
	expect(more).toHaveAttribute("aria-disabled", "true");
	expect(screen.getByRole("button", { name: "New project" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});
