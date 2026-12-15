import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	Network,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCompareNetworkVersionsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay } from "msw";
import { beforeEach, expect, test } from "vitest";
import { overviewReads } from "@/test/overview-reads";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const NETWORK = "/projects/gb/networks/zonal";

let current: Network;
let versions: NetworkVersion[];

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

function version(number: number): NetworkVersion {
	return {
		version_id: `v${number}`,
		version_number: number,
		title: `Edit ${number}`,
		created_at: "2026-11-01T09:30:00Z",
		copied_from: null,
		parent_version_id: number > 1 ? `v${number - 1}` : null,
		status: "not_run",
	};
}

function upTo(count: number) {
	return Array.from({ length: count }, (_, index) => version(index + 1));
}

beforeEach(() => {
	overviewReads();
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v7",
		status: "not_run",
		timesteps: [],
		component_counts: { buses: 2 },
	});
	versions = upTo(7);
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null ? current : { ...current, version_id: asked };
		}),
		getGetNetworkVersionMockHandler(({ params }) => ({
			...version(3),
			version_id: String(params.versionId),
		})),
		getListNetworkVersionsMockHandler(() => ({ items: versions })),
		getCompareNetworkVersionsMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams;
			const span = { count: 0, first: null, last: null };
			const none = { added: [], removed: [], changed: [] };
			return {
				from: { ...version(1), version_id: String(asked.get("from")) },
				to: { ...version(2), version_id: String(asked.get("to")) },
				timesteps: { changed: false, from: span, to: span },
				description: { changed: false, from: "", to: "" },
				components: {},
				series: none,
				constraints: none,
				derived_values: none,
				snapshot_weightings: { changed: false, weightings: [] },
				summary: { added: 0, removed: 0, changed: 0 },
			};
		}),
		getListFrameworkComponentTypesMockHandler({ items: [] }),
		getGetNetworkSnapshotWeightingsMockHandler({
			version_id: "v7",
			weightings: {},
		}),
		getListRunsMockHandler(() => page([])),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler(() => ({
			network_history: {
				is_available: true,
				reason: "configured",
				detail: "",
			},
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: {
				is_available: false,
				reason: "configured",
				detail: "",
				allows_deletes: false,
			},
		})),
	);
});

async function overviewRow(number: number) {
	const list = await screen.findByRole("list", { name: "Newest versions" });
	const item = within(list)
		.getAllByRole("listitem")
		.find((each) => within(each).queryByText(`v${number}`) !== null);
	if (item === undefined) throw new Error(`No row for v${number}`);
	return item;
}

async function readout(side: "Base" | "Compare") {
	const term = (await screen.findAllByRole("term")).find(
		(each) => each.textContent === side,
	);
	return within(term?.parentElement as HTMLElement);
}

async function expectComparing(base: string, compare: string) {
	await waitFor(async () =>
		expect(
			(await readout("Base")).getByRole("link", { name: `Open zonal ${base}` }),
		).toBeVisible(),
	);
	expect(
		(await readout("Compare")).getByRole("link", {
			name: `Open zonal ${compare}`,
		}),
	).toBeVisible();
}

function where(router: {
	state: { location: { pathname: string; search: unknown } };
}) {
	return router.state.location.pathname;
}

async function openSwitcher() {
	await screen.findByText(/^V\d/);
	await userEvent.click(
		within(screen.getByRole("banner")).getByRole("button", {
			name: /open versions$/,
		}),
	);
	return within(await screen.findByRole("menu"));
}

// Overview card

test("an Overview card row's Changes opens that version against its parent", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	const row = within(await overviewRow(6));

	// Act
	await userEvent.click(
		row.getByRole("link", { name: "Changes in v6, Edit 6" }),
	);

	// Assert
	await expectComparing("v5", "v6");
	expect(where(router)).toBe(`${NETWORK}/versions`);
	expect(router.state.location.search).toEqual({ from: "v5", to: "v6" });
});

test("the Current row and the first version have no Changes", async () => {
	// Arrange
	versions = upTo(3);
	current = { ...current, version_id: "v3" };
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		within(await overviewRow(3)).queryByRole("link", { name: /^Changes/ }),
	).toBeNull();
	expect(
		within(await overviewRow(2)).getByRole("link", {
			name: "Changes in v2, Edit 2",
		}),
	).toBeInTheDocument();
	expect(
		within(await overviewRow(1)).queryByRole("link", { name: /^Changes/ }),
	).toBeNull();
});

test("Tab reaches an Overview row's Restore and then its Changes, right after its row", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	const row = within(await overviewRow(6));
	const link = row.getAllByRole("link")[0] as HTMLElement;

	// Act
	link.focus();
	await userEvent.tab();

	// Assert
	expect(row.getByRole("button", { name: "Restore v6, Edit 6" })).toHaveFocus();
	await userEvent.tab();
	expect(
		row.getByRole("link", { name: "Changes in v6, Edit 6" }),
	).toHaveFocus();
});

test.each([
	[
		"Back",
		async () => userEvent.click(screen.getByRole("button", { name: "Back" })),
	],
	[
		"Close",
		async () => userEvent.click(screen.getByRole("button", { name: "Close" })),
	],
	["Escape", async () => userEvent.keyboard("{Escape}")],
])(
	"%s on a compare opened from the Overview returns to the Overview",
	async (_, leave) => {
		// Arrange
		const { router } = await renderWithRouter({ initialLocation: NETWORK });
		await userEvent.click(
			within(await overviewRow(6)).getByRole("link", {
				name: "Changes in v6, Edit 6",
			}),
		);
		await expectComparing("v5", "v6");

		// Act
		await leave();

		// Assert
		await waitFor(() => expect(where(router)).toBe(NETWORK));
	},
);

test("a compare opened from the Overview keeps Back after the stepper", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		within(await overviewRow(6)).getByRole("link", {
			name: "Changes in v6, Edit 6",
		}),
	);
	await expectComparing("v5", "v6");
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));
	await expectComparing("v4", "v6");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Back" }));

	// Assert
	await waitFor(() => expect(where(router)).toBe(NETWORK));
});

test("Open history has no Back or Close", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(
		await screen.findByRole("link", { name: "Open history" }),
	);

	// Assert
	await waitFor(() => expect(where(router)).toBe(`${NETWORK}/versions`));
	await expectComparing("v6", "v7");
	expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
});

// The network menu

async function openMenu() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	return within(await screen.findByRole("menu"));
}

test("the menu's Compare versions opens Current against its parent, and Back returns to the page it came from", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3`,
	});
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Compare versions" }),
	);

	// Assert
	await expectComparing("v6", "v7");
	expect(where(router)).toBe(`${NETWORK}/versions`);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Back" }));

	// Assert
	await waitFor(() => expect(where(router)).toBe(`${NETWORK}/versions/v3`));
});

test("a version whose parent is not listed has no Changes", async () => {
	// Arrange
	versions = upTo(7).map((each) =>
		each.version_id === "v6" ? { ...each, parent_version_id: "gone" } : each,
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		within(await overviewRow(6)).queryByRole("link", { name: /^Changes/ }),
	).toBeNull();
	expect(
		within(await overviewRow(5)).getByRole("link", {
			name: "Changes in v5, Edit 5",
		}),
	).toBeInTheDocument();
});

test("the menu has no Compare versions for a network with one version", async () => {
	// Arrange
	versions = upTo(1);
	current = { ...current, version_id: "v1" };
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const menu = await openMenu();

	// Assert
	await menu.findByRole("menuitem", { name: "Make a copy…" });
	await waitFor(() =>
		expect(
			menu.queryByRole("menuitem", { name: "Compare versions" }),
		).toBeNull(),
	);
});

test("the menu has no Compare versions when Current's parent is not listed", async () => {
	// Arrange
	versions = upTo(7).map((each) =>
		each.version_id === "v7" ? { ...each, parent_version_id: "gone" } : each,
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const menu = await openMenu();

	// Assert
	await menu.findByRole("menuitem", { name: "Make a copy…" });
	await waitFor(() =>
		expect(
			menu.queryByRole("menuitem", { name: "Compare versions" }),
		).toBeNull(),
	);
});

test("the menu's trigger reads the versions before the menu opens, so Compare versions is ready when it does", async () => {
	// Arrange
	let reads = 0;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			reads += 1;
			return { items: versions };
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const trigger = await screen.findByRole("button", { name: "Network menu" });
	const before = reads;

	// Act
	await userEvent.hover(trigger);
	await waitFor(() => expect(reads).toBeGreaterThan(before));
	await new Promise((resolve) => setTimeout(resolve, 50));
	await userEvent.click(trigger);

	// Assert
	const item = within(await screen.findByRole("menu")).getByRole("menuitem", {
		name: "Compare versions",
	});
	expect(item).not.toHaveAttribute("aria-disabled", "true");
});

test("Compare versions is in the menu, off, while the versions are still read, and opens its pair once they are", async () => {
	// Arrange
	server.use(
		getListNetworkVersionsMockHandler(async () => {
			await delay(300);
			return { items: versions };
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	const trigger = await screen.findByRole("button", { name: "Network menu" });

	// Act
	trigger.focus();
	await userEvent.keyboard("{Enter}");
	const menu = within(await screen.findByRole("menu"));

	// Assert
	const item = await menu.findByRole("menuitem", { name: "Compare versions" });
	expect(item).toHaveAttribute("aria-disabled", "true");
	await waitFor(() =>
		expect(
			menu.getByRole("menuitem", { name: "Compare versions" }),
		).not.toHaveAttribute("aria-disabled", "true"),
	);

	// Act
	menu.getByRole("menuitem", { name: "Compare versions" }).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	await expectComparing("v6", "v7");
	expect(where(router)).toBe(`${NETWORK}/versions`);
});

test("Escape closes the dialog a compare's page has open before it goes back", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		within(await overviewRow(6)).getByRole("link", {
			name: "Changes in v6, Edit 6",
		}),
	);
	await expectComparing("v5", "v6");
	const menu = await openMenu();
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Make a copy…" }),
	);
	await screen.findByRole("dialog");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(where(router)).toBe(`${NETWORK}/versions`);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(where(router)).toBe(NETWORK));
});

test("Esc in the command palette closes the palette and leaves the history page open", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		within(await overviewRow(6)).getByRole("link", {
			name: "Changes in v6, Edit 6",
		}),
	);
	await expectComparing("v5", "v6");
	await userEvent.keyboard("{Control>}k{/Control}");
	await screen.findByRole("dialog", { name: "Command palette" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Command palette" }),
		).toBeNull(),
	);
	expect(where(router)).toBe(`${NETWORK}/versions`);
	await expectComparing("v5", "v6");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(where(router)).toBe(NETWORK));
});

// The version switcher

test("a switcher row's Changes opens that version against its parent and goes back to the page", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openSwitcher();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Changes in v5, Edit 5" }),
	);

	// Assert
	await expectComparing("v4", "v5");
	expect(router.state.location.search).toEqual({ from: "v4", to: "v5" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Close" }));

	// Assert
	await waitFor(() => expect(where(router)).toBe(NETWORK));
});

test("the switcher has no Changes on the Current row or the first version, and the arrow keys reach one", async () => {
	// Arrange
	versions = upTo(4);
	current = { ...current, version_id: "v4" };
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openSwitcher();
	await menu.findByRole("menuitem", { name: "Changes in v3, Edit 3" });

	// Assert
	const names = menu.getAllByRole("menuitem").map((item) => item.textContent);
	expect(names).toEqual([
		"v4Edit 4",
		"v3Edit 3",
		"Changes",
		"v2Edit 2",
		"Changes",
		"v1Edit 1",
		"Open History",
		"Make a copy…",
	]);

	// Act
	await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");

	// Assert
	expect(screen.getByRole("searchbox")).toHaveAttribute(
		"aria-activedescendant",
		menu.getByRole("menuitem", { name: "Changes in v3, Edit 3" }).id,
	);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await expectComparing("v2", "v3");
});

test("the switcher's Open History on an earlier version opens it against its parent", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3`,
	});
	const menu = await openSwitcher();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Open History" }),
	);

	// Assert
	await expectComparing("v2", "v3");
	expect(router.state.location.search).toEqual({ from: "v2", to: "v3" });
});

test("a pick order from one comparison does not carry into the pair a way in opens", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions?from=v6&to=v7`,
	});
	await expectComparing("v6", "v7");
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));
	await expectComparing("v5", "v7");
	const menu = await openSwitcher();
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Changes in v6, Edit 6" }),
	);
	await expectComparing("v5", "v6");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /^v3, Edit 3, / }),
	);

	// Assert
	expect(router.state.location.search).toEqual({ from: "v3", to: "v6" });
});

test("Escape does nothing on History opened from its own tab", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("link", { name: "Open history" }),
	);
	await expectComparing("v6", "v7");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(where(router)).toBe(`${NETWORK}/versions`);
});

test("Escape a control has already handled does not go back", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		within(await overviewRow(6)).getByRole("link", {
			name: "Changes in v6, Edit 6",
		}),
	);
	await expectComparing("v5", "v6");
	const handled = (event: KeyboardEvent) => event.preventDefault();
	document.body.addEventListener("keydown", handled);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	document.body.removeEventListener("keydown", handled);
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(where(router)).toBe(`${NETWORK}/versions`);
});

// Usage events

const compared = (track: ReturnType<typeof startUserpilot>) =>
	waitFor(() => {
		const calls = track.mock.calls.filter(
			([event]) => event === "versions_compared",
		);
		expect(calls).not.toEqual([]);
		return calls.map(([, values]) => values);
	});

test("a compare opened from an Overview row's Changes says it came from the Overview", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(
		within(await overviewRow(6)).getByRole("link", {
			name: "Changes in v6, Edit 6",
		}),
	);

	// Assert
	await expectComparing("v5", "v6");
	expect(await compared(track)).toEqual([
		{ pair: "two_versions", from: "overview" },
	]);
});

test("a compare opened from the version switcher says it came from the breadcrumb", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openSwitcher();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Changes in v5, Edit 5" }),
	);

	// Assert
	await expectComparing("v4", "v5");
	expect(await compared(track)).toEqual([
		{ pair: "two_versions", from: "breadcrumb" },
	]);
});

test("the switcher's Open History says it came from the breadcrumb", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v3` });
	const menu = await openSwitcher();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Open History" }),
	);

	// Assert
	await expectComparing("v2", "v3");
	expect(await compared(track)).toEqual([
		{ pair: "two_versions", from: "breadcrumb" },
	]);
});

test("a pair picked in Version history after a way in says it came from Version history", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		within(await overviewRow(6)).getByRole("link", {
			name: "Changes in v6, Edit 6",
		}),
	);
	await expectComparing("v5", "v6");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /^v3, Edit 3, / }),
	);

	// Assert
	await expectComparing("v3", "v6");
	await waitFor(async () => expect(await compared(track)).toHaveLength(2));
	expect((await compared(track))[1]).toEqual({
		pair: "two_versions",
		from: "version_history",
	});
});

test("History opened from its tab says it came from the History tab", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(
		within(
			await screen.findByRole("navigation", { name: "Network" }),
		).getByRole("link", { name: "History" }),
	);

	// Assert
	await expectComparing("v6", "v7");
	expect(await compared(track)).toEqual([
		{ pair: "two_versions", from: "history_tab" },
	]);
});

test("History loaded from its address sends no way in", async () => {
	// Arrange
	const track = startUserpilot();

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions` });

	// Assert
	await expectComparing("v6", "v7");
	expect(await compared(track)).toEqual([{ pair: "two_versions" }]);
});

test("the menu's Compare versions says it came from the network menu", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v3` });
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Compare versions" }),
	);

	// Assert
	await expectComparing("v6", "v7");
	expect(await compared(track)).toEqual([
		{ pair: "two_versions", from: "network_menu" },
	]);
});
