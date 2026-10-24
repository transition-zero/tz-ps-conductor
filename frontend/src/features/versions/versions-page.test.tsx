import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { getGetCapabilitiesMockHandler } from "#/sdk/generated/capabilities/capabilities.msw";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "#/sdk/generated/registry/registry.msw";
import { getGetRunMockHandler } from "#/sdk/generated/runs/runs.msw";
import {
	capabilities,
	componentTypeSummary,
	componentTypeSummaryPage,
	network,
	networkPage,
	run,
	version,
} from "#/test/fixtures";
import {
	act,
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
		getListNetworkVersionsMockHandler({ items }),
		getGetCapabilitiesMockHandler(
			capabilities(keepsHistory ? "kept" : "one version"),
		),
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
	expect(within(current).queryByRole("button", { name: "Compare" })).toBeNull();
	for (const id of ["v-3", "v-3-run", "v-2", "v-1"]) {
		const row = rowOf(items, id);
		expect(row).not.toHaveAttribute("aria-current");
		expect(within(row).getByRole("button", { name: "Compare" })).toBeVisible();
	}
});

test("a version row's actions carry short names on one line", async () => {
	// Arrange
	serveHistory();

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	const row = rowOf(await rows(), "v-3");
	const compare = within(row).getByRole("button", { name: "Compare" });
	expect(compare).toHaveAttribute("title", "Compare with current");
	const save = within(row).getByRole("button", { name: "Save as…" });
	const restore = within(row).getByRole("button", { name: "Restore…" });
	expect(save.parentElement).toBe(compare.parentElement);
	expect(restore.parentElement).toBe(compare.parentElement);
	expect(compare.parentElement).toHaveClass("flex-nowrap");
	expect(compare.parentElement).not.toHaveClass("flex-wrap");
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
	expect(
		within(rowOf(items, "v-3")).queryByRole("link", { name: /^run / }),
	).toBeNull();
});

test("each version links to its own page", async () => {
	// Arrange
	serveHistory();

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	const items = await rows();
	expect(
		within(rowOf(items, "v-3-run")).getByRole("link", {
			name: `Open v3 results of run ${RUN_OVERTAKEN.slice(0, 8)}`,
		}),
	).toHaveAttribute("href", `${VERSIONS_PAGE}/v-3-run`);
	expect(
		within(rowOf(items, "v-4")).getByRole("link", {
			name: `Open v4 results of run ${RUN_CURRENT.slice(0, 8)}`,
		}),
	).toHaveAttribute("href", `${VERSIONS_PAGE}/v-4`);
});

test("compare with current opens the comparison from that version to the current one", async () => {
	// Arrange
	serveHistory();
	const { router } = await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const items = await rows();

	// Act
	await userEvent.click(
		within(rowOf(items, "v-2")).getByRole("button", {
			name: "Compare",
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
	expect(screen.queryByText(/\d+ versions$/)).toBeNull();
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
	const [row] = await rows();
	expect(
		screen.getByText("This storage keeps only the current version."),
	).toBeVisible();
	expect(row).toHaveTextContent("Current version");
	expect(row).not.toHaveTextContent("v1");
	expect(screen.queryByText("current v1")).toBeNull();
});

test("a navigation after a restart onto storage that keeps one version lists the server's versions, not the cached ones", async () => {
	// Arrange
	serveHistory();
	const { router } = await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	expect(await rows()).toHaveLength(HISTORY.length);
	serveHistory(
		[version(1, "", { version_id: "f-1", parent_version_id: null })],
		"f-1",
		false,
	);

	// Act
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "Iberia 2035", name: "iberia-base" },
		}),
	);
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name/versions",
			params: { project: "Iberia 2035", name: "iberia-base" },
		}),
	);

	// Assert
	await screen.findByText("This storage keeps only the current version.");
	const listed = await rows();
	expect(listed).toHaveLength(1);
	expect(listed[0]?.dataset.versionId).toBe("f-1");
});

test("a storage chosen for want of git says what to do", async () => {
	// Arrange
	serveHistory([HISTORY[4] as NetworkVersion], "v-4", false);
	server.use(getGetCapabilitiesMockHandler(capabilities("git missing")));

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	expect(
		await screen.findByText(
			"This storage keeps only the current version. git is not on the path. Install git, or set storage.warehouse_kind.",
		),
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
			name: "Save as…",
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
			name: "Save as…",
		}),
	).toBeVisible();
});

function hourly(count: number): string[] {
	const start = Date.UTC(2030, 0, 1);
	return Array.from({ length: count }, (_, hour) =>
		new Date(start + hour * 3_600_000).toISOString().slice(0, 16),
	);
}

const MONTHS = Array.from(
	{ length: 12 },
	(_, month) => `2030-${String(month + 1).padStart(2, "0")}-01T00:00`,
);

const BODIES: Record<string, Partial<Network>> = {
	"v-1": {
		timesteps: hourly(8760),
		component_counts: { buses: 1, generators: 32, links: 0, carriers: 1 },
	},
	"v-2": {
		timesteps: MONTHS,
		component_counts: { buses: 2, generators: 32, carriers: 1 },
	},
	"v-3": {
		timesteps: ["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T03:00"],
		component_counts: {},
	},
	"v-3-run": { component_counts: { generators: 1 } },
	"v-4": {
		timesteps: hourly(3),
		component_counts: { buses: 2, generators: 32, links: 2, loads: 2 },
	},
};

function serveBodies() {
	const asked: (string | null)[] = [];
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request }) => {
			const asking = new URL(request.url).searchParams.get("version");
			asked.push(asking);
			const id = asking ?? "v-4";
			return HttpResponse.json(
				network("Iberia 2035", "iberia-base", {
					version_id: id,
					...BODIES[id],
				}),
			);
		}),
		getListNetworkVersionsMockHandler({ items: HISTORY }),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Link", "links"),
				componentTypeSummary("Load", "loads"),
				componentTypeSummary("Carrier", "carriers"),
			]),
		),
	);
	return asked;
}

function summaryToggle(row: HTMLElement, id: string) {
	const shown = HISTORY.find((item) => item.version_id === id);
	return within(row).getByRole("button", {
		name: `Show v${shown?.version_number} ${shown?.title}`,
	});
}

async function openSummary(id: string) {
	await userEvent.click(summaryToggle(rowOf(await rows(), id), id));
	return screen.findByRole("complementary", { name: "Version summary" });
}

test("selecting a version opens its summary: time axis and component counts in the framework's order", async () => {
	// Arrange
	const asked = serveBodies();
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Act
	const panel = await openSummary("v-1");

	// Assert
	expect(await within(panel).findByText(/^8,760 timesteps/)).toHaveTextContent(
		"8,760 timesteps, 2030-01-01T00:00 to 2030-12-31T23:00, hourly",
	);
	expect(
		await within(panel).findByText("1 bus, 32 generators, 1 carrier"),
	).toBeVisible();
	expect(within(panel).getByRole("heading")).toHaveTextContent(
		"v1 create network",
	);
	expect(asked).toContain("v-1");
});

test("selecting another version shows that version's axis and counts", async () => {
	// Arrange
	serveBodies();
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	await openSummary("v-1");

	// Act
	const panel = await openSummary("v-2");

	// Assert
	expect(await within(panel).findByText(/^12 timesteps/)).toHaveTextContent(
		"12 timesteps, 2030-01-01T00:00 to 2030-12-01T00:00, monthly",
	);
	expect(
		await within(panel).findByText("2 buses, 32 generators, 1 carrier"),
	).toBeVisible();
	expect(within(panel).queryByText(/8,760/)).toBeNull();
	expect(summaryToggle(rowOf(await rows(), "v-2"), "v-2")).toHaveAttribute(
		"aria-expanded",
		"true",
	);
});

test("an irregular axis says irregular, and no components says so", async () => {
	// Arrange
	serveBodies();
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Act
	const panel = await openSummary("v-3");

	// Assert
	expect(await within(panel).findByText(/^3 timesteps/)).toHaveTextContent(
		"3 timesteps, 2030-01-01T00:00 to 2030-01-01T03:00, irregular",
	);
	expect(within(panel).getByText("No components")).toBeVisible();
});

test("a version with no time axis says so", async () => {
	// Arrange
	serveBodies();
	server.use(getGetRunMockHandler(run(RUN_OVERTAKEN, { status: "failed" })));
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Act
	const panel = await openSummary("v-3-run");

	// Assert
	expect(await within(panel).findByText("No time axis")).toBeVisible();
	expect(await within(panel).findByText("1 generator")).toBeVisible();
	expect(await within(panel).findByText("Failed")).toBeVisible();
});

test("a version a run wrote shows the run's status and objective", async () => {
	// Arrange
	serveBodies();
	server.use(
		getGetRunMockHandler(
			run(RUN_CURRENT, { status: "succeeded", objective: 1234.5 }),
		),
	);
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Act
	const panel = await openSummary("v-4");

	// Assert
	expect(
		await within(panel).findByText("Succeeded · objective 1,234.5"),
	).toBeVisible();
});

test("a version a person saved shows no outcome", async () => {
	// Arrange
	serveBodies();
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Act
	const panel = await openSummary("v-2");

	// Assert
	expect(await within(panel).findByText(/^12 timesteps/)).toBeVisible();
	expect(within(panel).queryByText("Outcome")).toBeNull();
});

test.each([
	[
		"Close",
		() => userEvent.click(screen.getByRole("button", { name: "Close" })),
	],
	["Escape", () => userEvent.keyboard("{Escape}")],
])(
	"%s closes the summary and returns focus to the version",
	async (_, close) => {
		// Arrange
		serveBodies();
		await renderWithRouter({ initialLocation: VERSIONS_PAGE });
		await openSummary("v-1");

		// Act
		await close();

		// Assert
		expect(
			screen.queryByRole("complementary", { name: "Version summary" }),
		).toBeNull();
		const toggle = summaryToggle(rowOf(await rows(), "v-1"), "v-1");
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(toggle).toHaveFocus();
	},
);

test("restore from the panel restores the shown version", async () => {
	// Arrange
	serveBodies();
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const panel = await openSummary("v-2");

	// Act
	await userEvent.click(
		within(panel).getByRole("button", { name: "Restore…" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Restore v2?" }),
	).toBeVisible();
});

test("with the type listing unavailable, counts fall back to the type tokens and leave out empty types", async () => {
	// Arrange
	serveBodies();
	server.use(
		http.get("*/frameworks/:framework/component-types", () =>
			HttpResponse.json({}, { status: 500 }),
		),
	);
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Act
	const panel = await openSummary("v-1");

	// Assert
	expect(
		await within(panel).findByText("buses: 1, generators: 32, carriers: 1"),
	).toBeVisible();
});

test("a single-timestep axis says 1 timestep and its label", async () => {
	// Arrange
	serveBodies();
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			HttpResponse.json(
				network("Iberia 2035", "iberia-base", {
					version_id: "v-2",
					timesteps: ["2030-01-01T00:00"],
				}),
			),
		),
	);
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Act
	const panel = await openSummary("v-2");

	// Assert
	expect(await within(panel).findByText(/^1 timestep/)).toHaveTextContent(
		/^1 timestep, 2030-01-01T00:00$/,
	);
});

test("a version that cannot be read says so", async () => {
	// Arrange
	serveBodies();
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request }) =>
			new URL(request.url).searchParams.get("version") === "v-2"
				? HttpResponse.json({}, { status: 500 })
				: HttpResponse.json(network("Iberia 2035", "iberia-base")),
		),
	);
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Act
	const panel = await openSummary("v-2");

	// Assert
	expect(
		await within(panel).findByText("Could not read this version."),
	).toBeVisible();
});

test("a run that cannot be looked up shows its outcome as unavailable", async () => {
	// Arrange
	serveBodies();
	server.use(
		http.get("*/runs/:id", () => HttpResponse.json({}, { status: 500 })),
	);
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Act
	const panel = await openSummary("v-4");

	// Assert
	expect(await within(panel).findByText("Unavailable")).toBeVisible();
});

test("with a summary open, the rows drop their actions and the panel offers the shown version's", async () => {
	// Arrange
	serveBodies();
	const { router } = await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const panel = await openSummary("v-2");

	// Assert
	for (const row of await rows()) {
		expect(within(row).queryByRole("button", { name: "Compare" })).toBeNull();
	}
	expect(within(panel).getByRole("button", { name: "Restore…" })).toBeVisible();

	// Act
	await userEvent.click(within(panel).getByRole("button", { name: "Compare" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ from: "v-2", to: "v-4" }),
	);
});
