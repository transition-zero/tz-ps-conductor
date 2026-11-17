import type { NetworkCopy } from "@tz-ps-composer/sdk/generated/model/networkCopy";
import type { NetworkSummary } from "@tz-ps-composer/sdk/generated/model/networkSummary";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionResponseMock,
	getListAllNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-composer/sdk/generated/runs/runs.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { useNewNetwork } from "@/features/networks/use-new-network";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const empty = { items: [], total: 0, limit: 0, offset: 0 };

function problem(status: number, slug: string, detail: string) {
	return HttpResponse.json(
		{ type: `/problems/${slug}`, status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

function network(
	project: string,
	name: string,
	minutesAgo: number,
): NetworkSummary {
	return {
		project,
		name,
		framework: "PyPSA",
		created_at: "2026-11-01T00:00:00Z",
		updated_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
		version_id: "id2",
		status: "not_run",
		unfinished_run_status: null,
		component_counts: {},
		snapshot_count: 24,
	};
}

function holding(networks: NetworkSummary[]) {
	return getListAllNetworksMockHandler(({ request }) => {
		const params = new URL(request.url).searchParams;
		const limit = Number(params.get("limit") ?? 50);
		const offset = Number(params.get("offset") ?? 0);
		const newest = [...networks];
		if (params.get("sort") === "-updated_at")
			newest.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
		return {
			items: newest.slice(offset, offset + limit),
			total: networks.length,
			limit,
			offset,
		};
	});
}

let sent: { from: string; data: NetworkCopy } | undefined;

const NETWORKS = [
	network("gb", "Base case", 30),
	network("vn", "Peak demand", 10),
	network("gb", "Zonal 2030", 20),
	network("_unassigned", "Scratch", 40),
];

beforeEach(() => {
	useNewNetwork.getState().close();
	sent = undefined;
	server.use(
		getListRunsMockHandler(empty),
		getListProjectsMockHandler({
			items: [getGetProjectResponseMock({ name: "gb", network_count: 2 })],
			total: 1,
			limit: 1,
			offset: 0,
		}),
		holding(NETWORKS),
		getListNetworkVersionsMockHandler({
			items: [
				getGetNetworkVersionResponseMock({
					version_id: "id2",
					version_number: 2,
					title: "Cheaper gas",
				}),
			],
		}),
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
				version_id: "id2",
			}),
		),
		getCopyNetworkMockHandler(async ({ request, params }) => {
			const data = await request.json();
			sent = { from: `${params.project}/${params.name}`, data };
			return getGetNetworkResponseMock({
				project: data.project,
				name: data.name,
			});
		}),
	);
});

async function openPicker() {
	const rendered = await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", { name: "More ways to make a network" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Copy a network…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Copy a network" }),
	);
	return { ...rendered, dialog };
}

const rowNames = (dialog: ReturnType<typeof within>) =>
	within(dialog.getByRole("group", { name: "Networks" }))
		.queryAllByRole("button")
		.map((row) => row.firstElementChild?.textContent);

test("the rows list every network, newest first, each with its project", async () => {
	// Arrange
	const { dialog } = await openPicker();

	// Act
	await dialog.findByRole("button", { name: /Peak demand/ });

	// Assert
	expect(rowNames(dialog)).toEqual([
		"Peak demand",
		"Zonal 2030",
		"Base case",
		"Scratch",
	]);
	expect(
		within(dialog.getByRole("button", { name: /Peak demand/ })).getByText("vn"),
	).toBeVisible();
});

test("a network in the Unassigned project shows the word, not the stored name", async () => {
	// Arrange
	const { dialog } = await openPicker();

	// Act
	const row = await dialog.findByRole("button", { name: /Scratch/ });

	// Assert
	expect(within(row).getByText("Unassigned")).toBeVisible();
	expect(within(row).queryByText("_unassigned")).toBeNull();
});

test("typing filters the rows by name, ignoring case", async () => {
	// Arrange
	const { dialog } = await openPicker();
	await dialog.findByRole("button", { name: /Peak demand/ });

	// Act
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Search networks" }),
		"ZONAL",
	);

	// Assert
	expect(rowNames(dialog)).toEqual(["Zonal 2030"]);
});

test("typing filters the rows by project, ignoring case", async () => {
	// Arrange
	const { dialog } = await openPicker();
	await dialog.findByRole("button", { name: /Peak demand/ });

	// Act
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Search networks" }),
		"GB",
	);

	// Assert
	expect(rowNames(dialog)).toEqual(["Zonal 2030", "Base case"]);
});

test("typing Unassigned finds the networks in the Unassigned project", async () => {
	// Arrange
	const { dialog } = await openPicker();
	await dialog.findByRole("button", { name: /Peak demand/ });

	// Act
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Search networks" }),
		"unassigned",
	);

	// Assert
	expect(rowNames(dialog)).toEqual(["Scratch"]);
});

test("a search that matches nothing says so", async () => {
	// Arrange
	const { dialog } = await openPicker();
	await dialog.findByRole("button", { name: /Peak demand/ });

	// Act
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Search networks" }),
		"  nope ",
	);

	// Assert
	expect(dialog.getByText("No networks match “nope”")).toBeVisible();
	expect(rowNames(dialog)).toEqual([]);
});

test("a network on a later page is found", async () => {
	// Arrange
	const many = Array.from({ length: 250 }, (_, index) =>
		network("gb", `Network ${index}`, index + 1),
	);
	server.use(holding(many));
	const { dialog } = await openPicker();

	// Act
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Search networks" }),
		"Network 249",
	);

	// Assert
	expect(
		await dialog.findByRole("button", { name: /Network 249/ }),
	).toBeVisible();
});

test("Next waits for a row, and a chosen row shows a tick", async () => {
	// Arrange
	const { dialog } = await openPicker();
	const next = dialog.getByRole("button", { name: "Next" });
	expect(next).toBeDisabled();

	// Act
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));

	// Assert
	expect(next).toBeEnabled();
	expect(dialog.getByRole("button", { name: /Zonal/ })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

test("Next opens Make a copy for the chosen network, and Make a copy creates the copy", async () => {
	// Arrange
	const { dialog, router } = await openPicker();
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Next" }));
	const copy = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	await userEvent.click(
		await copy.findByRole("button", { name: "Make a copy" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe(
			"/projects/gb/networks/Zonal%202030%20%C2%B7%20copy",
		),
	);
	expect(sent).toEqual({
		from: "gb/Zonal 2030",
		data: { project: "gb", name: "Zonal 2030 · copy", version_id: "id2" },
	});
	expect(screen.queryByRole("dialog", { name: "Copy a network" })).toBeNull();
});

test("the menu leaves out Copy a network when there are no networks", async () => {
	// Arrange
	server.use(holding([]));
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "More ways to make a network" }),
	);

	// Assert
	await screen.findByRole("menuitem", { name: "Blank network" });
	expect(
		screen.queryByRole("menuitem", { name: "Copy a network…" }),
	).toBeNull();
});

test("while the networks load, the list is busy and holds no rows", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(async () => {
			await delay("infinite");
			return empty;
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	act(() => useNewNetwork.getState().open("copy"));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Copy a network" }),
	);
	expect(dialog.getByRole("group", { name: "Networks" })).toHaveAttribute(
		"aria-busy",
		"true",
	);
	expect(rowNames(dialog)).toEqual([]);
});

test("a failed read shows the problem's detail", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(() => {
			throw problem(500, "boom", "The store is down.");
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	act(() => useNewNetwork.getState().open("copy"));

	// Assert
	expect(await screen.findByText("The store is down.")).toBeVisible();
});

test("a failed later page shows the problem's detail and keeps the rows already read", async () => {
	// Arrange
	const first = Array.from({ length: 200 }, (_, index) =>
		network("gb", `Network ${index}`, index + 1),
	);
	server.use(
		getListAllNetworksMockHandler(({ request }) => {
			const offset = Number(new URL(request.url).searchParams.get("offset"));
			if (offset > 0) throw problem(500, "boom", "The store is down.");
			return { items: first, total: 250, limit: 200, offset: 0 };
		}),
	);

	// Act
	const { dialog } = await openPicker();

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The store is down.",
	);
	expect(dialog.getByRole("button", { name: /Network 199/ })).toBeVisible();
});

test("Next stays disabled once the search hides the chosen network", async () => {
	// Arrange
	const { dialog } = await openPicker();
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));

	// Act
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Search networks" }),
		"Base",
	);

	// Assert
	expect(rowNames(dialog)).toEqual(["Base case"]);
	expect(dialog.getByRole("button", { name: "Next" })).toBeDisabled();
});

test("a network that two pages both return is listed once", async () => {
	// Arrange
	const first = Array.from({ length: 200 }, (_, index) =>
		network("gb", `Network ${index}`, index + 1),
	);
	server.use(
		getListAllNetworksMockHandler(({ request }) => {
			const offset = Number(new URL(request.url).searchParams.get("offset"));
			return offset === 0
				? { items: first, total: 201, limit: 200, offset }
				: { items: first.slice(199), total: 201, limit: 200, offset };
		}),
	);

	// Act
	const { dialog } = await openPicker();
	await waitFor(() =>
		expect(dialog.getByRole("group", { name: "Networks" })).not.toHaveAttribute(
			"aria-busy",
			"true",
		),
	);

	// Assert
	expect(
		rowNames(dialog).filter((name) => name === "Network 199"),
	).toHaveLength(1);
});

test("an empty search with no networks does not say nothing matches", async () => {
	// Arrange
	server.use(holding([]));
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	act(() => useNewNetwork.getState().open("copy"));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Copy a network" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("group", { name: "Networks" })).not.toHaveAttribute(
			"aria-busy",
			"true",
		),
	);
	expect(dialog.queryByText(/No networks match/)).toBeNull();
});
