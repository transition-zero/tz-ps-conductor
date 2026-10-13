import { expect, test } from "vitest";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import { network, networkPage, version } from "#/test/fixtures";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const RUN_OVERTAKEN = "81bb02aa-5c1e-4c47-9a0e-2f4b7d1c6e90";
const RUN_CURRENT = "3f2a91c4-0d6b-4f7e-8a1c-93e5b2d7f014";

const HISTORY: NetworkVersion[] = [
	version(1, "create network", {
		version_id: "v-1",
		created_at: "2026-10-04T09:00:00Z",
	}),
	version(2, "Edit 4 generators", {
		version_id: "v-2",
		parent_version_id: "v-1",
		created_at: "2026-10-07T17:31:00Z",
	}),
	version(3, `results of run ${RUN_OVERTAKEN.slice(0, 8)}`, {
		version_id: "v-3-run",
		parent_version_id: "v-2",
		authoring_run_id: RUN_OVERTAKEN,
		status: "infeasible",
		created_at: "2026-10-07T17:40:00Z",
	}),
	version(3, "Edit 3 generators", {
		version_id: "v-3",
		parent_version_id: "v-2",
		created_at: "2026-10-07T17:58:00Z",
	}),
	version(4, `results of run ${RUN_CURRENT.slice(0, 8)}`, {
		version_id: "v-4",
		parent_version_id: "v-3",
		authoring_run_id: RUN_CURRENT,
		status: "succeeded",
		created_at: "2026-10-07T18:06:00Z",
	}),
];

const VERSIONS_PAGE = "/projects/Iberia%202035/networks/iberia-base/versions";
const COMPARE_PATH =
	"/projects/Iberia 2035/networks/iberia-base/versions/compare";

function serveHistory(
	items: NetworkVersion[] = HISTORY,
	current = "v-4",
	keepsHistory = true,
) {
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: current }),
		),
		getListNetworkVersionsMockHandler({
			items,
			keeps_history: keepsHistory,
		}),
	);
}

async function rows() {
	const list = await screen.findByRole("list", { name: "Versions" });
	return within(list).getAllByRole("listitem");
}

function rowOf(items: HTMLElement[], id: string) {
	const row = items.find((item) => item.dataset.versionId === id);
	if (row === undefined) {
		throw new Error(`no row for ${id}`);
	}
	return row;
}

test("the versions page lists the history newest first, with an overtaken run on a branch", async () => {
	// Arrange
	serveHistory();

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	const items = await rows();
	expect(items.map((item) => item.dataset.versionId)).toEqual([
		"v-4",
		"v-3",
		"v-3-run",
		"v-2",
		"v-1",
	]);
	expect(items.map((item) => item.dataset.lane)).toEqual([
		"0",
		"0",
		"1",
		"0",
		"0",
	]);
	expect(within(rowOf(items, "v-3-run")).getByText(/overtaken/)).toBeVisible();
	expect(within(rowOf(items, "v-4")).queryByText(/overtaken/)).toBeNull();
	expect(within(rowOf(items, "v-3-run")).getByText("infeasible")).toBeVisible();
});

test("a person's save off the current line is not labelled overtaken, a run's version is", async () => {
	// Arrange
	serveHistory(
		[
			version(1, "create network", {
				version_id: "v-1",
				created_at: "2026-10-04T09:00:00Z",
			}),
			version(2, "Edit 4 generators", {
				version_id: "v-2-side",
				parent_version_id: "v-1",
				created_at: "2026-10-07T17:31:00Z",
			}),
			version(2, `results of run ${RUN_OVERTAKEN.slice(0, 8)}`, {
				version_id: "v-2-run",
				parent_version_id: "v-1",
				authoring_run_id: RUN_OVERTAKEN,
				status: "succeeded",
				created_at: "2026-10-07T17:40:00Z",
			}),
			version(2, "Edit 3 generators", {
				version_id: "v-2",
				parent_version_id: "v-1",
				created_at: "2026-10-07T17:58:00Z",
			}),
		],
		"v-2",
	);

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	const items = await rows();
	expect(within(rowOf(items, "v-2-side")).queryByText(/overtaken/)).toBeNull();
	expect(within(rowOf(items, "v-2-run")).getByText(/overtaken/)).toBeVisible();
});

test("the current version is marked current and offers no compare with current", async () => {
	// Arrange
	serveHistory();

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	const items = await rows();
	const current = rowOf(items, "v-4");
	expect(current).toHaveAttribute("aria-current", "true");
	expect(within(current).getByText("current")).toBeVisible();
	expect(
		within(current).queryByRole("button", { name: "Compare with current" }),
	).toBeNull();
	for (const id of ["v-3", "v-3-run", "v-2", "v-1"]) {
		const row = rowOf(items, id);
		expect(row).not.toHaveAttribute("aria-current");
		expect(
			within(row).getByRole("button", { name: "Compare with current" }),
		).toBeVisible();
	}
});

test("a run's version links to its run and names the version it ran from", async () => {
	// Arrange
	serveHistory();

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	const items = await rows();
	const overtaken = rowOf(items, "v-3-run");
	expect(
		within(overtaken).getByRole("link", { name: "run 81bb02aa" }),
	).toHaveAttribute("href", `/runs/${RUN_OVERTAKEN}`);
	expect(within(overtaken).getByText(/from v2/)).toBeVisible();
	expect(
		within(rowOf(items, "v-4")).getByRole("link", { name: "run 3f2a91c4" }),
	).toHaveAttribute("href", `/runs/${RUN_CURRENT}`);
	expect(within(rowOf(items, "v-3")).queryByRole("link")).toBeNull();
});

test("compare with current opens the comparison from that version to the current one", async () => {
	// Arrange
	serveHistory();
	const { router } = await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const items = await rows();

	// Act
	await userEvent.click(
		within(rowOf(items, "v-2")).getByRole("button", {
			name: "Compare with current",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(COMPARE_PATH),
	);
	expect(router.state.location.search).toEqual({ from: "v-2", to: "v-4" });
	expect(
		await screen.findByRole("heading", { name: "Compare versions" }),
	).toBeVisible();
});

test("compare 2 selected needs exactly two and compares the older to the newer", async () => {
	// Arrange
	serveHistory();
	const { router } = await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const items = await rows();
	const compare = screen.getByRole("button", { name: "Compare 2 selected" });
	const pick = (id: string) =>
		userEvent.click(within(rowOf(items, id)).getByRole("checkbox"));

	// Act
	await pick("v-4");
	const afterOne = compare.hasAttribute("disabled");
	await pick("v-1");
	const afterTwo = compare.hasAttribute("disabled");
	await pick("v-2");
	const afterThree = compare.hasAttribute("disabled");
	await pick("v-2");
	await userEvent.click(compare);

	// Assert
	expect([afterOne, afterTwo, afterThree]).toEqual([true, false, true]);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(COMPARE_PATH),
	);
	expect(router.state.location.search).toEqual({ from: "v-1", to: "v-4" });
});

test("the versions page's breadcrumb leads back to the network", async () => {
	// Arrange
	serveHistory();

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	await rows();
	const crumbs = screen.getByRole("navigation", { name: "breadcrumb" });
	expect(
		within(crumbs).getByRole("link", { name: "iberia-base" }),
	).toHaveAttribute("href", "/projects/Iberia%202035/networks/iberia-base");
	expect(within(crumbs).getByText("Versions")).toHaveAttribute(
		"aria-current",
		"page",
	);
});

test("the network page's version links to its versions, with no count beside it", async () => {
	// Arrange
	serveHistory();

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(
		await screen.findByRole("link", { name: "v4 results of run 3f2a91c4" }),
	).toHaveAttribute("href", VERSIONS_PAGE);
	expect(screen.queryByText(/versions$/)).toBeNull();
});

test("a storage that keeps no history shows its one version and says so", async () => {
	// Arrange
	const shaped = "2fd4e1c67a2d28fced849ee1bb76e7391b93eb12";
	serveHistory(
		[version(1, "", { version_id: shaped, parent_version_id: null })],
		shaped,
		false,
	);

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	expect(await rows()).toHaveLength(1);
	expect(
		screen.getByText("This storage keeps only the current version."),
	).toBeVisible();
});

test("a storage that keeps history shows no note for a network with one version", async () => {
	// Arrange
	const token = "9f86d081884c4d659a2feaa0c55ad015";
	serveHistory(
		[version(1, "create network", { version_id: token })],
		token,
		true,
	);

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	expect(await rows()).toHaveLength(1);
	expect(
		screen.queryByText("This storage keeps only the current version."),
	).toBeNull();
});

test("a restored version names the version it restored", async () => {
	// Arrange
	const unlisted = "0123456789abcdef0123456789abcdef01234567";
	serveHistory(
		[
			version(1, "create network", { version_id: "v-1" }),
			version(2, "Edit 4 generators", {
				version_id: "v-2",
				parent_version_id: "v-1",
				created_at: "2026-10-07T17:31:00Z",
			}),
			version(3, "Restore v1: create network", {
				version_id: "v-3",
				parent_version_id: "v-2",
				restored_from: "v-1",
				created_at: "2026-10-07T17:40:00Z",
			}),
			version(4, "Restore an old one", {
				version_id: "v-4",
				parent_version_id: "v-3",
				restored_from: unlisted,
				created_at: "2026-10-07T17:50:00Z",
			}),
		],
		"v-4",
	);

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	const items = await rows();
	expect(
		within(rowOf(items, "v-3")).getByText("restored from v1"),
	).toBeVisible();
	expect(
		within(rowOf(items, "v-4")).getByText("restored from 01234567"),
	).toBeVisible();
	expect(within(rowOf(items, "v-2")).queryByText(/restored from/)).toBeNull();
});

test("save as new network on a row opens the dialog on that version and copies it", async () => {
	// Arrange
	serveHistory();
	const sent: { version_id?: string } = {};
	server.use(
		getListNetworksMockHandler(
			networkPage([network("Iberia 2035", "iberia-base")]),
		),
		getCopyNetworkMockHandler(async ({ request }) => {
			const body = (await request.json()) as {
				name: string;
				project: string;
				version_id?: string;
			};
			sent.version_id = body.version_id;
			return network(body.project, body.name);
		}),
	);
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const items = await rows();

	// Act
	await userEvent.click(
		within(rowOf(items, "v-3")).getByRole("button", {
			name: "Save as new network…",
		}),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save as new network",
	});
	await waitFor(() =>
		expect(within(dialog).getByLabelText("From version")).toHaveTextContent(
			"v3 Edit 3 generators",
		),
	);
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 2"),
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await waitFor(() => expect(sent.version_id).toBe("v-3"));
});

test("a storage that keeps only the current version offers save as new network on that row alone", async () => {
	// Arrange
	serveHistory([HISTORY[4] as NetworkVersion], "v-4", false);

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	const items = await rows();
	expect(items).toHaveLength(1);
	expect(
		within(items[0] as HTMLElement).getByRole("button", {
			name: "Save as new network…",
		}),
	).toBeVisible();
});
