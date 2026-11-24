import { onlineManager } from "@tanstack/react-query";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import { getListAllNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useProjectsView } from "@/features/projects/use-projects-view";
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
			const sort = params.get("sort") ?? "name";
			const key = sort.replace(/^-/, "") as keyof Project;
			const sign = sort.startsWith("-") ? -1 : 1;
			const matches = projects
				.filter((p) => p.name.toLowerCase().includes(search))
				.sort(
					(a, b) =>
						sign *
						String(a[key]).localeCompare(String(b[key]), "en", {
							numeric: true,
						}),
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
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(cardNames()).toEqual(projects.slice(0, 48).map((p) => p.name));
	expect(Object.fromEntries(requests[0] ?? [])).toEqual({
		sort: "-last_updated_at",
		limit: "48",
		offset: "0",
	});

	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));

	expect(await screen.findByText("49–50 of 50")).toBeVisible();
	expect(cardNames()).toEqual(["p49", "p50"]);
	expect(router.state.location.search).toEqual({ page: 2 });
	expect(requests.at(-1)?.get("offset")).toBe("48");
});

test("a page past the end opens the last page", async () => {
	const { router } = await renderWithRouter({
		initialLocation: "/projects?page=9",
	});

	expect(await screen.findByText("49–50 of 50")).toBeVisible();
	expect(router.state.location.search).toEqual({ page: 2 });
});

test.each(["-2", "200000000000000000"])(
	"a page of %s, not a whole number that makes an offset, opens the first page",
	async (page) => {
		const { router } = await renderWithRouter({
			initialLocation: `/projects?page=${page}`,
		});

		expect(await screen.findByText("1–48 of 50")).toBeVisible();
		expect(router.state.location.search).toEqual({});
	},
);

test("a failed read shows the server's detail, and Retry shows the cards once it answers", async () => {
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

	await userEvent.click(screen.getByRole("button", { name: "Retry" }));

	await waitFor(() => expect(cardNames()).toEqual(["p1", "p2"]));
	expect(screen.queryByText("Could not load projects")).toBeNull();
	expect(
		screen.getByRole("searchbox", { name: "Search projects" }),
	).toHaveFocus();
});

test("typing a search waits, then shows the first page of matches and drops the page", async () => {
	projects = [
		...projects,
		project("Wind farms", 1),
		project("offshore WIND", 2),
		project("solar"),
	];
	const { router } = await renderWithRouter({
		initialLocation: "/projects?page=2",
	});
	await screen.findByText("49–53 of 53");
	const historyLength = router.history.length;

	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search projects" }),
		"wind",
	);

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
	projects = [];
	await renderWithRouter({ initialLocation: "/projects" });
	const empty = await screen.findByText("No projects yet");
	expect(
		screen.getByText("A project holds your networks and their versions."),
	).toBeVisible();
	expect(
		screen.getByRole("searchbox", { name: "Search projects" }),
	).toBeVisible();

	await userEvent.click(
		within(empty.closest("[data-slot=empty]") as HTMLElement).getByRole(
			"button",
			{ name: "New project" },
		),
	);

	expect(
		await screen.findByRole("dialog", { name: "New project" }),
	).toBeVisible();
});

test("a search that matches nothing says so, and Clear search shows every project", async () => {
	const { router } = await renderWithRouter({
		initialLocation: "/projects?search=zzz",
	});
	expect(await screen.findByText("No projects found")).toBeVisible();
	expect(
		screen.getByText("Try a different name, or start a new project."),
	).toBeVisible();
	const box = screen.getByRole("searchbox", { name: "Search projects" });
	expect(box).toHaveValue("zzz");

	await userEvent.click(screen.getByRole("button", { name: "Clear search" }));

	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(router.state.location.search).toEqual({});
	expect(box).toHaveValue("");
	expect(box).toHaveFocus();
});

test("a further key in a search that matches nothing keeps saying so while it loads", async () => {
	await renderWithRouter({ initialLocation: "/projects?search=zzz" });
	expect(await screen.findByText("No projects found")).toBeVisible();
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let asked = false;
	server.use(
		getListProjectsMockHandler(async () => {
			asked = true;
			await held;
			return { items: [], total: 0, limit: 48, offset: 0 };
		}),
	);

	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search projects" }),
		"z",
	);

	await waitFor(() => expect(asked).toBe(true));
	expect(document.querySelector("[data-slot=skeleton]")).toBeNull();
	expect(screen.getByText("No projects found")).toBeVisible();
	answer();
});

test("the _unassigned card reads _unassigned, and the server's refusal to delete it shows in the dialog with the card kept", async () => {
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

	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"project '_unassigned' is the unassigned project and cannot be changed",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(cardNames()).toEqual(["_unassigned"]));
});

test("leaving a search by the Projects tab empties the box and keeps every project", async () => {
	const { router } = await renderWithRouter({
		initialLocation: "/projects?search=zzz",
	});
	await screen.findByText("No projects found");

	await userEvent.click(screen.getByRole("link", { name: "Projects" }));

	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(
		screen.getByRole("searchbox", { name: "Search projects" }),
	).toHaveValue("");
	expect(router.state.location.search).toEqual({});
});

test("New project opened while the first page loads keeps its draft when the page arrives", async () => {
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

	answer();
	await rendered;

	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(screen.getByRole("dialog", { name: "New project" })).toBeVisible();
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(
		"keep this draft",
	);
});

test("a search with spaces round it, or a number, is read as typed and keeps its page", async () => {
	projects = Array.from({ length: 50 }, (_, i) => project(`wind 2030 ${i}`, i));

	const { router } = await renderWithRouter({
		initialLocation: "/projects?search=%20wind%20&page=2",
	});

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
	await router.navigate({ href: "/projects?search=1e2" });
	await waitFor(() => expect(requests.at(-1)?.get("search")).toBe("1e2"));
});

test("while the next page loads, the old cards stay and one page is current", async () => {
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

	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));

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
	projects = [project("wind"), project("wine"), project("x")];
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	await waitFor(() => expect(cardNames()).toHaveLength(3));
	const box = screen.getByRole("searchbox", { name: "Search projects" });
	const unsubscribe = router.subscribe("onBeforeNavigate", () => {
		unsubscribe();
		fireEvent.change(box, { target: { value: "win" } });
	});

	fireEvent.change(box, { target: { value: "wi" } });

	await waitFor(() =>
		expect(router.state.location.search).toEqual({ search: "win" }),
	);
	expect(box).toHaveValue("win");
});

const columnHeaders = () =>
	screen
		.getAllByRole("columnheader")
		.map((header) => header.textContent?.trim());

const clickHeader = (name: string) =>
	userEvent.click(
		within(
			screen.getByRole("columnheader", { name: new RegExp(`^${name}`) }),
		).getByText(name),
	);

test("choosing Table shows Name, Description, Networks and Updated, with a ⋯ per row", async () => {
	await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByText("1–48 of 50");

	await userEvent.click(screen.getByRole("button", { name: "Table" }));

	await screen.findByRole("grid", { name: "Projects" });
	expect(columnHeaders()).toEqual([
		"",
		"Name",
		"Description",
		"Networks",
		"Updated",
		"",
	]);
	expect(
		screen.getByRole("button", { name: "Actions for p1" }),
	).toBeInTheDocument();
});

test("a table chosen in an earlier visit opens as a table", async () => {
	localStorage.setItem(
		"conductor:projects-view",
		JSON.stringify({ state: { view: "table" }, version: 0 }),
	);
	await act(() => useProjectsView.persist.rehydrate());

	await renderWithRouter({ initialLocation: "/projects" });

	expect(
		await screen.findByRole("grid", { name: "Projects" }),
	).toBeInTheDocument();
});

test("Networks sorts most first, then fewest, then back to newest updated", async () => {
	projects = [
		{ ...project("small", 5), network_count: 1 },
		{ ...project("big", 9), network_count: 8 },
		{ ...project("mid", 1), network_count: 4 },
	];
	useProjectsView.setState({ view: "table" });
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByRole("grid", { name: "Projects" });
	const order = () =>
		screen
			.getAllByRole("row")
			.slice(1)
			.sort(
				(a, b) =>
					Number(a.getAttribute("aria-rowindex")) -
					Number(b.getAttribute("aria-rowindex")),
			)
			.map((row) => row.getAttribute("row-id"));

	await clickHeader("Networks");

	await waitFor(() => expect(order()).toEqual(["big", "mid", "small"]));
	expect(router.state.location.search).toEqual({ sort: "-network_count" });
	expect(
		screen.getByRole("columnheader", { name: /^Networks/ }),
	).toHaveAttribute("aria-sort", "descending");

	await clickHeader("Networks");
	await waitFor(() => expect(order()).toEqual(["small", "mid", "big"]));
	expect(router.state.location.search).toEqual({ sort: "network_count" });

	await clickHeader("Networks");
	await waitFor(() => expect(order()).toEqual(["mid", "small", "big"]));
	expect(router.state.location.search).toEqual({});
	expect(
		screen.getByRole("columnheader", { name: /^Networks/ }),
	).toHaveAttribute("aria-sort", "none");
});

test("Name sorts A to Z, and the cards keep that order", async () => {
	projects = [project("Zeta"), project("alpha", 9), project("Mid", 5)];
	useProjectsView.setState({ view: "table" });
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByRole("grid", { name: "Projects" });

	await clickHeader("Name");
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ sort: "name" }),
	);
	await userEvent.click(screen.getByRole("button", { name: "Cards" }));

	await waitFor(() => expect(cardNames()).toEqual(["alpha", "Mid", "Zeta"]));
	expect(router.state.location.search).toEqual({ sort: "name" });
	expect(requests.at(-1)?.get("sort")).toBe("name");
});

test("a project without a description has a blank Description cell", async () => {
	projects = [
		{ ...project("bare"), description: "" },
		{ ...project("told"), description: "Least-cost pathway to 2040" },
	];
	useProjectsView.setState({ view: "table" });

	await renderWithRouter({ initialLocation: "/projects" });

	expect(
		await screen.findByTestId(gridTestId.cell("told", "description")),
	).toHaveTextContent("Least-cost pathway to 2040");
	expect(
		screen.getByTestId(gridTestId.cell("bare", "description")),
	).toHaveTextContent(/^$/);
});

test("a row opens its project, and a new order starts at the first page", async () => {
	useProjectsView.setState({ view: "table" });
	const { router } = await renderWithRouter({
		initialLocation: "/projects?page=2",
	});
	await screen.findByRole("grid", { name: "Projects" });

	await clickHeader("Name");

	await waitFor(() =>
		expect(router.state.location.search).toEqual({ sort: "name" }),
	);
	expect(requests.at(-1)?.get("offset")).toBe("0");
	await userEvent.click(
		await screen.findByTestId(gridTestId.cell("p10", "description")),
	);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/p10"),
	);
});

test("a stored view this page does not know shows the cards, with Cards pressed", async () => {
	localStorage.setItem(
		"conductor:projects-view",
		JSON.stringify({ state: { view: "list" }, version: 0 }),
	);
	await act(() => useProjectsView.persist.rehydrate());

	await renderWithRouter({ initialLocation: "/projects" });

	expect(await screen.findByText("1–48 of 50")).toBeVisible();
	expect(screen.getByRole("button", { name: "Cards" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.getByRole("group", { name: "View" })).toBeVisible();
});

async function tickRow(name: string) {
	const id = gridTestId.selectionColumnCheckbox(name);
	await waitFor(() => expect(screen.getAllByTestId(id)).toHaveLength(1));
	await userEvent.click(screen.getByTestId(id));
}

const rowNames = () =>
	screen
		.getAllByRole("row")
		.slice(1)
		.sort(
			(a, b) =>
				Number(a.getAttribute("aria-rowindex")) -
				Number(b.getAttribute("aria-rowindex")),
		)
		.map((row) => row.getAttribute("row-id"));

function holdDeletes(refused: Record<string, number> = {}) {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const deleted: string[] = [];
	server.use(
		http.delete("*/projects/:project", async ({ params, request }) => {
			await held;
			const name = String(params.project);
			const status = refused[name];
			if (status) return problem(status, `${name} is in use.`);
			deleted.push(`${name}?${new URL(request.url).searchParams}`);
			projects = projects.filter((p) => p.name !== name);
			return new HttpResponse(null, { status: 204 });
		}),
	);
	return { release, deleted };
}

async function openTable(location = "/projects") {
	useProjectsView.setState({ view: "table" });
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("grid", { name: "Projects" });
	return rendered;
}

test("ticking two rows shows the bar with Delete…, and Esc clears them", async () => {
	await openTable();
	await tickRow("p1");
	await tickRow("p2");
	const bar = screen.getByRole("toolbar", { name: "Selected" });
	expect(bar).toHaveTextContent("2 selected");
	expect(within(bar).getByRole("button", { name: "Delete…" })).toBeVisible();
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.selectionColumnCheckbox("p2")),
		).toHaveFocus(),
	);

	await userEvent.keyboard("{Escape}");

	await waitFor(() =>
		expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull(),
	);
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("p1")),
	).not.toBeChecked();
});

test("ticks are dropped by a new page, a new search and a switch to cards", async () => {
	await openTable();
	await tickRow("p1");
	await tickRow("p2");

	await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));

	await screen.findByText("49–50 of 50");
	await waitFor(() =>
		expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull(),
	);
	await tickRow("p49");
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search projects" }),
		"p4",
	);
	await waitFor(() =>
		expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull(),
	);
	await waitFor(() => expect(rowNames()).toContain("p40"));
	await tickRow("p4");
	await userEvent.click(screen.getByRole("button", { name: "Cards" }));
	expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull();
});

test("a new search clears the ticks before its rows arrive", async () => {
	await openTable();
	await tickRow("p1");
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get("*/projects", async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held;
		}),
	);

	await userEvent.type(
		screen.getByRole("searchbox", { name: "Search projects" }),
		"p4",
	);

	await waitFor(() =>
		expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull(),
	);
	expect(requests.some((params) => params.has("search"))).toBe(false);
	release();
	await waitFor(() => expect(rowNames()).toContain("p40"));
});

test("the dialog lists the projects with their networks and counts them", async () => {
	projects = [
		{ ...project("gb"), network_count: 4 },
		{ ...project("vn", 6), network_count: 8 },
	];
	await openTable();
	await tickRow("gb");
	await tickRow("vn");

	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));

	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete 2 projects" }),
	);
	expect(
		dialog.getAllByRole("listitem").map((item) => item.textContent),
	).toEqual(["gb4 networks", "vn8 networks"]);
	expect(
		screen.getByRole("dialog", { name: "Delete 2 projects" }),
	).toHaveAccessibleDescription(
		"Their 12 networks are deleted with them, with every version. This cannot be undone.",
	);
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus(),
	);
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(screen.getByRole("toolbar", { name: "Selected" })).toHaveTextContent(
		"2 selected",
	);
});

test("the dialog for one project says its networks go with it", async () => {
	projects = [{ ...project("gb"), network_count: 4 }];
	await openTable();
	await tickRow("gb");

	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));

	expect(
		await screen.findByRole("dialog", { name: "Delete 1 project" }),
	).toHaveAccessibleDescription(
		"Its 4 networks are deleted with it, with every version. This cannot be undone.",
	);
});

test("deleting three takes them off at once, and the one the server refuses comes back with a toast", async () => {
	projects = [
		{ ...project("a", 1), network_count: 2 },
		{ ...project("b", 2), network_count: 0 },
		{ ...project("c", 3), network_count: 1 },
		project("d", 4),
	];
	const { release, deleted } = holdDeletes({ b: 500 });
	await openTable();
	for (const name of ["a", "b", "c"]) await tickRow(name);
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 3 projects",
	});

	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	await waitFor(() => expect(rowNames()).toEqual(["d"]));
	expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull();
	await waitFor(() =>
		expect(document.activeElement?.closest("[role=grid]")).not.toBeNull(),
	);
	release();
	await waitFor(() => expect(rowNames()).toEqual(["b", "d"]));
	expect(deleted.sort()).toEqual(["a?cascade=true", "c?cascade=true"]);
	expect(screen.getByText("Could not delete b: b is in use.")).toBeVisible();
	expect(screen.getAllByText(/^Could not delete/)).toHaveLength(1);
});

test("deleting every project on the last page moves to the new last page", async () => {
	projects = Array.from({ length: 98 }, (_, i) => project(`p${i + 1}`, i));
	const { release } = holdDeletes();
	const { router } = await openTable("/projects?page=3");
	await screen.findByText("97–98 of 98");
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 projects",
	});

	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	await waitFor(() =>
		expect(screen.queryByRole("grid", { name: "Projects" })).toBeNull(),
	);
	expect(screen.queryByText("97–96 of 96")).toBeNull();
	expect(
		screen.getByRole("searchbox", { name: "Search projects" }),
	).toHaveFocus();
	release();
	expect(await screen.findByText("49–96 of 96")).toBeVisible();
	expect(router.state.location.search).toEqual({ page: 2 });
});

test("a refusal that settles first does not bring back a project still being deleted", async () => {
	projects = [project("a", 1), project("b", 2), project("c", 3)];
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.delete("*/projects/b", () => problem(500, "b is in use.")),
		http.delete("*/projects/a", async () => {
			await held;
			projects = projects.filter((p) => p.name !== "a");
			return new HttpResponse(null, { status: 204 });
		}),
	);
	await openTable();
	await tickRow("a");
	await tickRow("b");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 projects",
	});

	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	expect(
		await screen.findByText("Could not delete b: b is in use."),
	).toBeVisible();
	await waitFor(() => expect(rowNames()).toEqual(["c"]));
	const reads = requests.length;
	release();
	await waitFor(() => expect(rowNames()).toEqual(["b", "c"]));
	expect(requests.length).toBe(reads + 1);
});

test("a first click on Updated, the order already shown, still clears the ticks", async () => {
	await openTable();
	await tickRow("p1");

	await clickHeader("Updated");

	await waitFor(() =>
		expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull(),
	);
});

test("Clear selection clears the ticks and keeps keyboard focus on the row it was on", async () => {
	await openTable();
	await tickRow("p40");

	await userEvent.click(
		screen.getByRole("button", { name: "Clear selection" }),
	);

	expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull();
	expect(
		document.activeElement?.closest("[role=row]")?.getAttribute("row-id"),
	).toBe("p40");
});

test("new rows that clear the ticks move keyboard focus from the bar to the table", async () => {
	const { router } = await openTable();
	await tickRow("p1");
	act(() => screen.getByRole("button", { name: "Delete…" }).focus());

	await router.navigate({ to: "/projects", search: { page: 2 } });

	await waitFor(() =>
		expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull(),
	);
	expect(document.activeElement?.closest("[role=grid]")).not.toBeNull();
});

test("Back to a search the box wrote shows it again and keeps it", async () => {
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	const box = await screen.findByRole("searchbox", { name: "Search projects" });
	await userEvent.type(box, "p4");
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ search: "p4" }),
	);
	await userEvent.click(screen.getByRole("link", { name: "Projects" }));
	await waitFor(() => expect(box).toHaveValue(""));

	router.history.back();

	await waitFor(() => expect(box).toHaveValue("p4"));
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(router.state.location.search).toEqual({ search: "p4" });
});

test("deleting a whole first page stays on the first page", async () => {
	projects = Array.from({ length: 110 }, (_, i) => project(`p${i + 1}`, i));
	const { release } = holdDeletes();
	const { router } = await openTable();
	await screen.findByText("1–48 of 110");
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 48 projects",
	});

	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	release();

	expect(await screen.findByText("1–48 of 62")).toBeVisible();
	expect(router.state.location.search).toEqual({});
});

test("new rows close a delete dialog whose ticks they cleared", async () => {
	const { router } = await openTable();
	await tickRow("p1");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	await screen.findByRole("dialog", { name: "Delete 1 project" });

	await router.navigate({ to: "/projects", search: { page: 2 } });

	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull();
	await waitFor(() =>
		expect(document.activeElement?.closest("[role=grid]")).not.toBeNull(),
	);
});

test("Back to a search the page opened with shows it again and keeps it", async () => {
	const { router } = await renderWithRouter({
		initialLocation: "/projects?search=p4",
	});
	const box = await screen.findByRole("searchbox", { name: "Search projects" });
	await waitFor(() => expect(box).toHaveValue("p4"));
	await userEvent.click(screen.getByRole("link", { name: "Projects" }));
	await waitFor(() => expect(box).toHaveValue(""));

	router.history.back();

	await waitFor(() => expect(box).toHaveValue("p4"));
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(router.state.location.search).toEqual({ search: "p4" });
});

test("a refused delete on the last page keeps the page it is on", async () => {
	const { release } = holdDeletes({ p49: 409 });
	const { router } = await openTable("/projects?page=2");
	await screen.findByText("49–50 of 50");
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 projects",
	});

	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	release();

	expect(await screen.findByText("49–49 of 49")).toBeVisible();
	expect(router.state.location.search).toEqual({ page: 2 });
});

test("a refresh paused offline keeps a refused delete's page until it lands", async () => {
	const { release } = holdDeletes({ p49: 409 });
	const { router } = await openTable("/projects?page=2");
	await screen.findByText("49–50 of 50");
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Delete 2 projects",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	onTestFinished(() => onlineManager.setOnline(true));
	onlineManager.setOnline(false);

	release();
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(screen.queryByRole("grid", { name: "Projects" })).toBeNull();
	onlineManager.setOnline(true);

	expect(await screen.findByText("49–49 of 49")).toBeVisible();
	expect(router.state.location.search).toEqual({ page: 2 });
});

test("new rows that keep the ticked project close the dialog with focus in the table", async () => {
	const { router } = await openTable();
	await tickRow("p48");
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	await screen.findByRole("dialog", { name: "Delete 1 project" });

	await router.navigate({ to: "/projects", search: { search: "p48" } });

	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await waitFor(() =>
		expect(document.activeElement?.closest("[role=grid]")).not.toBeNull(),
	);
});
