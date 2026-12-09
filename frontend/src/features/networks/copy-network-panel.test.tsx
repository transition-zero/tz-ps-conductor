import type { NetworkCopy } from "@tz-ps-conductor/sdk/generated/model/networkCopy";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionResponseMock,
	getListAllNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getCreateProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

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
];

beforeEach(() => {
	overviewReads();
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
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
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
		await screen.findByRole("button", {
			name: "More ways to create a network",
		}),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Copy a network…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	return { ...rendered, dialog };
}

async function makeCopyOf(row: RegExp) {
	const opened = await openPicker();
	await userEvent.click(
		await opened.dialog.findByRole("button", { name: row }),
	);
	await userEvent.click(opened.dialog.getByRole("button", { name: "Next" }));
	return opened;
}

const rowNames = (dialog: ReturnType<typeof within>) =>
	within(dialog.getByRole("group", { name: "Network to copy" }))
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

test("the list shows no form, and Next waits for a row, which shows a tick", async () => {
	// Arrange
	const { dialog } = await openPicker();
	const next = dialog.getByRole("button", { name: "Next" });
	expect(next).toBeDisabled();
	expect(dialog.queryByRole("textbox", { name: "Name" })).toBeNull();

	// Act
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));

	// Assert
	expect(next).toBeEnabled();
	expect(dialog.getByRole("button", { name: /Zonal/ })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

test("Next shows Make a copy for the chosen network, in place of the title and tabs", async () => {
	// Arrange
	const { dialog } = await openPicker();
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Next" }));

	// Assert
	const sheet = await screen.findByRole("dialog", { name: "Make a copy" });
	expect(sheet).toHaveAccessibleDescription("Zonal 2030");
	expect(dialog.queryByRole("tab")).toBeNull();
	expect(dialog.queryByRole("textbox", { name: "Search networks" })).toBeNull();
	expect(dialog.getByRole("combobox", { name: "Project" })).toBeVisible();
	expect(
		await dialog.findByRole("combobox", { name: "From version" }),
	).toHaveAccessibleDescription(
		"Copies that version's inputs. Drafts, results and History stay with the original.",
	);
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveFocus(),
	);
});

test("Back returns to the list with the search and the row kept, and the tabs back", async () => {
	// Arrange
	const { dialog } = await openPicker();
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Search networks" }),
		"zon",
	);
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));
	await userEvent.click(dialog.getByRole("button", { name: "Next" }));

	// Act
	await userEvent.click(await dialog.findByRole("button", { name: "Back" }));

	// Assert
	const search = dialog.getByRole("textbox", { name: "Search networks" });
	expect(search).toHaveValue("zon");
	await waitFor(() => expect(search).toHaveFocus());
	expect(dialog.getByRole("button", { name: /Zonal/ })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(dialog.getByRole("tab", { name: "Copy existing" })).toBeVisible();
	expect(dialog.getByRole("button", { name: "Next" })).toBeEnabled();
});

test("choosing a network names the copy for it, and Make a copy copies the version shown", async () => {
	// Arrange
	const { dialog, router } = await makeCopyOf(/Zonal/);
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
			"Copy of Zonal 2030",
		),
	);
	expect(
		await dialog.findByRole("combobox", { name: "From version" }),
	).toHaveTextContent("Current");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe(
			"/projects/gb/networks/Copy%20of%20Zonal%202030",
		),
	);
	expect(sent).toEqual({
		from: "gb/Zonal 2030",
		data: { project: "gb", name: "Copy of Zonal 2030", version_id: "id2" },
	});
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
});

test("Make a copy waits for the version to copy to show", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async ({ params }) => {
			await answered;
			return getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
				version_id: "id2",
			});
		}),
	);
	const { dialog } = await openPicker();
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Next" }));
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
			"Copy of Zonal 2030",
		),
	);

	// Assert
	expect(dialog.getByRole("button", { name: "Make a copy" })).toBeDisabled();
	answer();
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Make a copy" })).toBeEnabled(),
	);
});

test("Make a copy stays off when the versions cannot be read", async () => {
	// Arrange
	server.use(
		getListNetworkVersionsMockHandler(() => {
			throw problem(500, "boom", "The store is down.");
		}),
	);
	const { dialog } = await openPicker();
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Next" }));

	// Assert
	expect(await dialog.findByText("The store is down.")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Make a copy" })).toBeDisabled();
});

test("a failed refetch of the versions keeps the version shown", async () => {
	// Arrange
	const { dialog, queryClient } = await makeCopyOf(/Zonal/);
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Make a copy" })).toBeEnabled(),
	);
	server.use(
		getListNetworkVersionsMockHandler(() => {
			throw problem(500, "boom", "The store is down.");
		}),
	);

	// Act
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(
		dialog.getByRole("combobox", { name: "From version" }),
	).toHaveTextContent("Current");
	expect(dialog.getByRole("button", { name: "Make a copy" })).toBeEnabled();
});

test("a description and an earlier version are sent with the copy", async () => {
	// Arrange
	server.use(
		getListNetworkVersionsMockHandler({
			items: [
				getGetNetworkVersionResponseMock({
					version_id: "id2",
					version_number: 2,
					title: "Cheaper gas",
				}),
				getGetNetworkVersionResponseMock({
					version_id: "id1",
					version_number: 1,
					title: "First",
				}),
			],
		}),
	);
	const { dialog } = await makeCopyOf(/Zonal/);

	// Act
	await userEvent.click(
		await dialog.findByRole("combobox", { name: "From version" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "v1 · First" }),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Add description" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description (optional)" }),
		"  For the review  ",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() =>
		expect(sent).toEqual({
			from: "gb/Zonal 2030",
			data: {
				project: "gb",
				name: "Copy of Zonal 2030",
				version_id: "id1",
				description: "For the review",
			},
		}),
	);
});

test("going Back and choosing the same row again keeps the version picked", async () => {
	// Arrange
	server.use(
		getListNetworkVersionsMockHandler({
			items: [
				getGetNetworkVersionResponseMock({
					version_id: "id2",
					version_number: 2,
					title: "Cheaper gas",
				}),
				getGetNetworkVersionResponseMock({
					version_id: "id1",
					version_number: 1,
					title: "First",
				}),
			],
		}),
	);
	const { dialog } = await makeCopyOf(/Zonal/);
	await userEvent.click(
		await dialog.findByRole("combobox", { name: "From version" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "v1 · First" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Back" }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /Zonal/ }));
	await userEvent.click(dialog.getByRole("button", { name: "Next" }));
	await userEvent.click(
		await dialog.findByRole("button", { name: "Make a copy" }),
	);

	// Assert
	await waitFor(() => expect(sent?.data.version_id).toBe("id1"));
});

test("Copy shows no Framework, since the copy keeps the source's", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler({
			items: [
				getGetFrameworkResponseMock({ name: "calliope" }),
				getGetFrameworkResponseMock({ name: "pypsa" }),
			],
		}),
	);
	const { dialog } = await openPicker();
	await userEvent.click(dialog.getByRole("tab", { name: "Blank" }));
	await dialog.findByRole("combobox", { name: "Framework" });

	// Act
	await userEvent.click(dialog.getByRole("tab", { name: "Copy existing" }));
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));
	await userEvent.click(dialog.getByRole("button", { name: "Next" }));

	// Assert
	await dialog.findByRole("combobox", { name: "From version" });
	expect(dialog.queryByRole("combobox", { name: "Framework" })).toBeNull();
});

test("the menu leaves out Copy a network when there are no networks", async () => {
	// Arrange
	server.use(holding([]));
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "More ways to create a network",
		}),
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
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(
		dialog.getByRole("group", { name: "Network to copy" }),
	).toHaveAttribute("aria-busy", "true");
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
}, 15_000);

test("the chosen network stays chosen once the search hides it", async () => {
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
	await userEvent.click(dialog.getByRole("button", { name: "Next" }));
	expect(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	).toHaveAccessibleDescription("Zonal 2030");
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
		expect(
			dialog.getByRole("group", { name: "Network to copy" }),
		).not.toHaveAttribute("aria-busy", "true"),
	);

	// Assert
	expect(
		rowNames(dialog).filter((name) => name === "Network 199"),
	).toHaveLength(1);
});

test("with no networks the list says there is nothing to copy, not that nothing matches", async () => {
	// Arrange
	server.use(holding([]));
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	act(() => useNewNetwork.getState().open("copy"));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await waitFor(() =>
		expect(
			dialog.getByRole("group", { name: "Network to copy" }),
		).not.toHaveAttribute("aria-busy", "true"),
	);
	expect(dialog.queryByText(/No networks match/)).toBeNull();
	expect(dialog.getByText("No networks to copy yet.")).toBeVisible();
});

test("Enter in the search filters and stays on the list", async () => {
	// Arrange
	const { dialog } = await openPicker();
	await userEvent.click(await dialog.findByRole("button", { name: /Zonal/ }));

	// Act
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Search networks" }),
		"Base{Enter}",
	);

	// Assert
	expect(rowNames(dialog)).toEqual(["Base case"]);
	expect(dialog.getByRole("button", { name: "Next" })).toBeVisible();
	expect(screen.getByRole("dialog", { name: "New network" })).toBeVisible();
});

test("opening on Copy puts focus in the search", async () => {
	// Act
	const { dialog } = await openPicker();

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("textbox", { name: "Search networks" }),
		).toHaveFocus(),
	);
});

test("a name edited while Copy waits is kept when the 409 arrives, with the refusal shown", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getCopyNetworkMockHandler(async () => {
			await answered;
			throw problem(409, "network-exists", "That name is taken.");
		}),
	);
	const { dialog } = await makeCopyOf(/Zonal/);
	const name = dialog.getByRole("textbox", { name: "Name" });
	await waitFor(() => expect(name).toHaveValue("Copy of Zonal 2030"));
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Make a copy" })).toBeEnabled(),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Act
	await userEvent.type(name, "{Control>}a{/Control}Mine");
	answer();

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"That name is taken.",
	);
	expect(name).toHaveValue("Mine");
	expect(dialog.getByRole("button", { name: "Make a copy" })).toBeEnabled();
});

test("a name refused with a 409 stays, with the message under Name", async () => {
	// Arrange
	server.use(
		getCopyNetworkMockHandler(() => {
			server.use(
				holding([...NETWORKS, network("gb", "Copy of Zonal 2030", 0)]),
			);
			throw problem(409, "network-exists", "That name is taken.");
		}),
	);
	const { dialog } = await makeCopyOf(/Zonal/);
	const name = dialog.getByRole("textbox", { name: "Name" });
	await waitFor(() => expect(name).toHaveValue("Copy of Zonal 2030"));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() =>
		expect(name).toHaveAccessibleDescription(
			"A network of that name is already in this project.",
		),
	);
	expect(name).toHaveValue("Copy of Zonal 2030");
	expect(dialog.getByRole("button", { name: "Make a copy" })).toBeDisabled();
});

test("a copy can go into a new project", async () => {
	// Arrange
	let made: string | undefined;
	server.use(
		getCreateProjectMockHandler(async ({ request }) => {
			made = (await request.json()).name;
			return getGetProjectResponseMock({ name: made });
		}),
	);
	const { dialog } = await makeCopyOf(/Zonal/);
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "New project" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() =>
		expect(sent).toEqual({
			from: "gb/Zonal 2030",
			data: {
				project: "Project 1",
				name: "Copy of Zonal 2030",
				version_id: "id2",
			},
		}),
	);
	expect(made).toBe("Project 1");
});

test("copying a network sends network_created as a copy, with the source's framework", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getCopyNetworkMockHandler(async ({ request }) => {
			const data = await request.json();
			return getGetNetworkResponseMock({
				project: data.project,
				name: data.name,
				framework: "Calliope",
			});
		}),
	);
	const { dialog } = await makeCopyOf(/Zonal/);
	await dialog.findByRole("combobox", { name: "From version" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	expect(track).toHaveBeenCalledWith("network_created", {
		framework: "calliope",
		source: "copy",
	});
});
