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
import { delay, HttpResponse, http } from "msw";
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
	expect(rowNames(dialog)).toEqual(["Peak demand", "Zonal 2030", "Base case"]);
	expect(
		within(dialog.getByRole("button", { name: /Peak demand/ })).getByText("vn"),
	).toBeVisible();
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
		http.get("*/networks", async () => {
			await delay("infinite");
			return HttpResponse.json(empty);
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
		http.get("*/networks", () =>
			HttpResponse.json(
				{ type: "/problems/boom", status: 500, detail: "The store is down." },
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	act(() => useNewNetwork.getState().open("copy"));

	// Assert
	expect(await screen.findByText("The store is down.")).toBeVisible();
});
