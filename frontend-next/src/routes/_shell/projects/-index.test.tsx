import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import { getListAllNetworksMockHandler } from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-composer/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import {
	fireEvent,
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

function project(name: string, minutesAgo = 5): Project {
	return getGetProjectResponseMock({
		name,
		network_count: 1,
		last_updated_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
	});
}

let projects: Project[];
let requests: URLSearchParams[];

beforeEach(() => {
	projects = Array.from({ length: 50 }, (_, i) => project(`p${i + 1}`, i));
	requests = [];
	server.use(
		getListRunsMockHandler({ items: [], total: 0, limit: 10, offset: 0 }),
		getListAllNetworksMockHandler({
			items: [],
			total: 0,
			limit: 10,
			offset: 0,
		}),
		getListProjectsMockHandler(({ request }) => {
			const params = new URL(request.url).searchParams;
			requests.push(params);
			const search = params.get("search")?.toLowerCase() ?? "";
			const offset = Number(params.get("offset") ?? 0);
			const limit = Number(params.get("limit") ?? 50);
			const matches = projects.filter((p) =>
				p.name.toLowerCase().includes(search),
			);
			return {
				items: matches.slice(offset, offset + limit),
				total: matches.length,
				limit,
				offset,
			};
		}),
	);
});

const cardNames = () =>
	screen
		.getAllByRole("link", { name: /networks? ·/ })
		.map((card) => card.firstChild?.textContent);

test("48 cards a page, newest updated first, with a pager to the rest", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(cardNames()).toEqual(projects.slice(0, 48).map((p) => p.name));
	expect(Object.fromEntries(requests[0] ?? [])).toEqual({
		sort: "-last_updated_at",
		limit: "48",
		offset: "0",
	});

	// Act
	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));

	// Assert
	expect(await screen.findByText("49–50 of 50")).toBeVisible();
	expect(cardNames()).toEqual(["p49", "p50"]);
	expect(router.state.location.search).toEqual({ page: 2 });
	expect(requests.at(-1)?.get("offset")).toBe("48");
});

test("a page past the end opens the last page", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: "/projects?page=9",
	});

	// Assert
	expect(await screen.findByText("49–50 of 50")).toBeVisible();
	expect(router.state.location.search).toEqual({ page: 2 });
});

test("a page that is not a positive whole number opens the first page", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: "/projects?page=-2",
	});

	// Assert
	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(router.state.location.search).toEqual({});
});

test("a failed read shows the server's detail, and Retry shows the cards once it answers", async () => {
	// Arrange
	const answered = projects;
	projects = [];
	server.use(
		http.get("*/projects", () => problem(500, "The warehouse is locked.")),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	expect(await screen.findByText("Could not load projects")).toBeVisible();
	expect(screen.getByText("The warehouse is locked.")).toBeVisible();
	server.resetHandlers();
	projects = answered;
	server.use(
		getListProjectsMockHandler(() => ({
			items: answered.slice(0, 2),
			total: 2,
			limit: 48,
			offset: 0,
		})),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Retry" }));

	// Assert
	await waitFor(() => expect(cardNames()).toEqual(["p1", "p2"]));
	expect(screen.queryByText("Could not load projects")).toBeNull();
});

test("typing a search waits, then shows the first page of matches and drops the page", async () => {
	// Arrange
	projects = [
		...projects,
		project("Wind farms"),
		project("offshore WIND"),
		project("solar"),
	];
	const { router } = await renderWithRouter({
		initialLocation: "/projects?page=2",
	});
	await screen.findByText("49–53 of 53");
	const historyLength = router.history.length;

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search projects" }),
		"wind",
	);

	// Assert
	await waitFor(() =>
		expect(cardNames()).toEqual(["Wind farms", "offshore WIND"]),
	);
	expect(router.state.location.search).toEqual({ search: "wind" });
	expect(router.history.length).toBe(historyLength);
	expect(requests.flatMap((params) => params.get("search") ?? [])).toEqual([
		"wind",
	]);
	expect(requests.at(-1)?.get("offset")).toBe("0");
});

test("with no projects, the page says so and New project opens the dialog", async () => {
	// Arrange
	projects = [];
	await renderWithRouter({ initialLocation: "/projects" });
	const empty = await screen.findByText("No projects yet");
	expect(
		screen.getByText("A project holds your networks and their versions."),
	).toBeVisible();
	expect(
		screen.getByRole("searchbox", { name: "Search projects" }),
	).toBeVisible();

	// Act
	await userEvent.click(
		within(empty.closest("[data-slot=empty]") as HTMLElement).getByRole(
			"button",
			{ name: "New project" },
		),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New project" }),
	).toBeVisible();
});

test("a search that matches nothing says so, and Clear search shows every project", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: "/projects?search=zzz",
	});
	expect(await screen.findByText("No projects found")).toBeVisible();
	expect(
		screen.getByText("Try a different name, or start a new project."),
	).toBeVisible();
	const box = screen.getByRole("searchbox", { name: "Search projects" });
	expect(box).toHaveValue("zzz");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Clear search" }));

	// Assert
	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(router.state.location.search).toEqual({});
	expect(box).toHaveValue("");
});

test("the _unassigned card reads _unassigned, and the server's refusal to delete it shows in the dialog", async () => {
	// Arrange
	projects = [
		getGetProjectResponseMock({ name: "_unassigned", network_count: 0 }),
	];
	server.use(
		http.delete("*/projects/_unassigned", () =>
			problem(
				409,
				"project '_unassigned' is the unassigned project and cannot be changed",
			),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	await waitFor(() => expect(cardNames()).toEqual(["_unassigned"]));
	await userEvent.click(
		screen.getByRole("button", { name: "Actions for _unassigned" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete project…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete _unassigned?" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"project '_unassigned' is the unassigned project and cannot be changed",
	);
	expect(
		screen.getByRole("link", { name: /^_unassigned0 networks/, hidden: true }),
	).toBeInTheDocument();
});

test("leaving a search by the Projects tab empties the box and keeps every project", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: "/projects?search=zzz",
	});
	await screen.findByText("No projects found");

	// Act
	await userEvent.click(screen.getByRole("link", { name: "Projects" }));

	// Assert
	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(
		screen.getByRole("searchbox", { name: "Search projects" }),
	).toHaveValue("");
	expect(router.state.location.search).toEqual({});
});

test("New project opened while the first page loads keeps its draft when the page arrives", async () => {
	// Arrange
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getListProjectsMockHandler(async () => {
			await held;
			return { items: projects.slice(0, 48), total: 50, limit: 48, offset: 0 };
		}),
	);
	const rendered = renderWithRouter({ initialLocation: "/projects" });
	await userEvent.click(
		await screen.findByRole("button", { name: "New project" }),
	);
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Name" }),
		"keep this draft",
	);

	// Act
	answer();
	await rendered;

	// Assert
	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(screen.getByRole("dialog", { name: "New project" })).toBeVisible();
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(
		"keep this draft",
	);
});

test("a search with spaces round it, or a number, is read as typed and keeps its page", async () => {
	// Arrange
	projects = Array.from({ length: 50 }, (_, i) => project(`wind 2030 ${i}`, i));

	// Act
	const { router } = await renderWithRouter({
		initialLocation: "/projects?search=%20wind%20&page=2",
	});

	// Assert
	expect(await screen.findByText("49–50 of 50")).toBeVisible();
	expect(router.state.location.search).toEqual({ search: "wind", page: 2 });
	expect(
		screen.getByRole("searchbox", { name: "Search projects" }),
	).toHaveValue("wind");
	await router.navigate({ to: "/projects", search: { search: "2030" } });
	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(requests.at(-1)?.get("search")).toBe("2030");
	await router.navigate({ href: "/projects?search=true" });
	await waitFor(() => expect(requests.at(-1)?.get("search")).toBe("true"));
});

test("while the next page loads, the old cards stay and one page is current", async () => {
	// Arrange
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getListProjectsMockHandler(async ({ request }) => {
			const offset = Number(new URL(request.url).searchParams.get("offset"));
			if (offset > 0) await held;
			return {
				items: projects.slice(offset, offset + 48),
				total: 50,
				limit: 48,
				offset,
			};
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByText("1–48 of 50");

	// Act
	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));

	// Assert
	expect(cardNames()).toHaveLength(48);
	expect(
		within(screen.getByRole("navigation", { name: "Pagination" }))
			.getAllByRole("link")
			.filter((link) => link.getAttribute("aria-current") === "page")
			.map((link) => link.textContent),
	).toEqual(["2"]);
	answer();
	expect(await screen.findByText("49–50 of 50")).toBeVisible();
});

test("a key typed while the search is being written to the address is kept", async () => {
	// Arrange
	projects = [project("wind"), project("wine"), project("x")];
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	await waitFor(() => expect(cardNames()).toHaveLength(3));
	const box = screen.getByRole("searchbox", { name: "Search projects" });
	const unsubscribe = router.subscribe("onBeforeNavigate", () => {
		unsubscribe();
		fireEvent.change(box, { target: { value: "win" } });
	});

	// Act
	fireEvent.change(box, { target: { value: "wi" } });

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ search: "win" }),
	);
	expect(box).toHaveValue("win");
});
