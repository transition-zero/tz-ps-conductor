import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getEditComponentsWithJsonMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	Capabilities,
	Network,
	NetworkVersion,
	Run,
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
	getQueryNetworkValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunMockHandler,
	getGetRunResponseMock,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import type { DraftEntry } from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	forgetLoadedDrafts,
	readDraftRecord,
	updateDraft,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { deleteInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	cleanup,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const NETWORK = "/projects/gb/networks/zonal";
const HISTORY = `${NETWORK}/versions`;

let current: Network;
let versions: NetworkVersion[];
let history: Capabilities["network_history"];
let runs: Run[];

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

function version(number: number) {
	return {
		version_id: `v${number}`,
		version_number: number,
		title: `Edit ${number}`,
		created_at: "2026-11-01T09:30:00Z",
		copied_from: null,
		parent_version_id: number > 1 ? `v${number - 1}` : null,
		status: "not_run",
	} satisfies NetworkVersion;
}

function upTo(count: number) {
	return Array.from({ length: count }, (_, index) => version(index + 1));
}

function problem(status: number, type: string, detail: string) {
	return HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

beforeEach(() => {
	overviewReads();
	// A row from today shows a time rather than its date, so no fixture may fall on today.
	vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
	vi.setSystemTime(new Date(2027, 0, 15, 12));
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
	history = { is_available: true, reason: "configured", detail: "" };
	runs = [];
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
		getListRunsMockHandler(() => page(runs)),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler(() => ({
			network_history: history,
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

afterEach(() => {
	vi.useRealTimers();
});

function panel() {
	return within(screen.getByRole("region", { name: "Version history" }));
}

async function rows() {
	const list = await screen.findByRole("list", { name: "Versions" });
	return within(list)
		.getAllByRole("button")
		.filter((button) => {
			// A row's own button, not the Draft row or a row's Restore.
			const label = button.getAttribute("aria-label");
			return (
				label?.startsWith("Draft, ") !== true &&
				label?.startsWith("Restore v") !== true
			);
		});
}

async function row(number: number) {
	const list = await screen.findByRole("list", { name: "Versions" });
	return within(list).getByRole("button", {
		name: new RegExp(`^v${number}, Edit ${number}, `),
	});
}

function readout(side: "Base" | "Compare") {
	const term = screen
		.getAllByRole("term")
		.find((each) => each.textContent === side);
	return within(term?.parentElement as HTMLElement);
}

async function expectPair(base: string | null, compare: string | null) {
	await screen.findByRole("list", { name: "Versions" });
	for (const [side, shown] of [
		["Base", base],
		["Compare", compare],
	] as const) {
		await waitFor(() =>
			shown === null
				? expect(readout(side).getByText("Not picked")).toBeVisible()
				: expect(
						readout(side).getByRole("link", { name: `Open zonal ${shown}` }),
					).toBeVisible(),
		);
	}
}

function searchOf(router: { state: { location: { search: unknown } } }) {
	return router.state.location.search;
}

// Arrival: the pair table

test("with nothing in the URL, Base is Current's parent and Compare is Current, written to the URL", async () => {
	// Act
	const { router } = await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	await expectPair("v6", "v7");
	expect(searchOf(router)).toEqual({ from: "v6", to: "v7" });
	expect(panel().getByText("2 picked")).toBeVisible();
});

test("a network with one version picks nothing and says it has one version", async () => {
	// Arrange
	versions = upTo(1);
	current = { ...current, version_id: "v1" };

	// Act
	const { router } = await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	await expectPair(null, null);
	expect(searchOf(router)).toEqual({ from: "", to: "" });
	expect(await screen.findByText("This network has one version")).toBeVisible();
	expect(
		screen.getByText("Save a change or solve it to compare."),
	).toBeVisible();
	expect(panel().getByText("Pick two")).toBeVisible();
});

test("?version= with a parent compares that version with its parent", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?version=v4`,
	});

	// Assert
	await expectPair("v3", "v4");
	expect(searchOf(router)).toEqual({ from: "v3", to: "v4" });
});

test("?version= on the first version makes it Compare alone, and asks for one more", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?version=v1`,
	});

	// Assert
	await expectPair(null, "v1");
	expect(searchOf(router)).toEqual({ from: "", to: "v1" });
	expect(panel().getByText("Pick one more")).toBeVisible();
	expect(screen.getByText("Pick two versions to compare")).toBeVisible();
	expect(
		screen.getByText("Click two versions in Version history on the left."),
	).toBeVisible();
});

test("?version= not in the list falls back to the default pair", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?version=gone`,
	});

	// Assert
	await expectPair("v6", "v7");
	expect(searchOf(router)).toEqual({ from: "v6", to: "v7" });
});

test("from and to both in the list are Base and Compare", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});

	// Assert
	await expectPair("v2", "v5");
	expect(searchOf(router)).toEqual({ from: "v2", to: "v5" });
});

test("only from in the list keeps it as Base and leaves Compare empty", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v2&to=gone` });

	// Assert
	await expectPair("v2", null);
	expect(panel().getByText("Pick one more")).toBeVisible();
});

test("only to in the list keeps it as Compare and leaves Base empty", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=gone&to=v5` });

	// Assert
	await expectPair(null, "v5");
});

test("from equal to to is one pick, on Base", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v3&to=v3` });

	// Assert
	await expectPair("v3", null);
	expect(panel().getByText("Pick one more")).toBeVisible();
});

test("from and to neither in the list fall back to the default pair", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=gone&to=lost` });

	// Assert
	await expectPair("v6", "v7");
});

test("from and to neither in the list fall back to the default pair, not to version", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=gone&to=lost&version=v4`,
	});

	// Assert
	await expectPair("v6", "v7");
	expect(searchOf(router)).toEqual({ from: "v6", to: "v7" });
});

function numbered(count: number) {
	return upTo(count).map((each) => ({
		...each,
		version_id: String(each.version_number),
		parent_version_id:
			each.version_number > 1 ? String(each.version_number - 1) : null,
	}));
}

test("a plain link with numeric version ids picks those versions", async () => {
	// Arrange
	versions = numbered(7);
	current = { ...current, version_id: "7" };

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=2&to=5`,
	});

	// Assert
	await expectPair("v2", "v5");
	expect(searchOf(router)).toEqual({ from: "2", to: "5" });
});

test("a plain ?version= with a numeric id compares it with its parent", async () => {
	// Arrange
	versions = numbered(7);
	current = { ...current, version_id: "7" };

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?version=4`,
	});

	// Assert
	await expectPair("v3", "v4");
	expect(searchOf(router)).toEqual({ from: "3", to: "4" });
});

test("numeric version ids picked in the app reopen as the same pair", async () => {
	// Arrange
	versions = numbered(7);
	current = { ...current, version_id: "7" };
	const first = await renderWithRouter({
		initialLocation: `${HISTORY}?from=&to=`,
	});
	await userEvent.click(await row(2));
	await userEvent.click(await row(5));
	const picked = first.router.state.location.href;
	cleanup();

	// Act
	const { router } = await renderWithRouter({ initialLocation: picked });

	// Assert
	await expectPair("v2", "v5");
	expect(searchOf(router)).toEqual({ from: "2", to: "5" });
});

test("a link to a pair against a stale cached list still opens that pair", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { name: "Version history" });
	await screen.findByText("4 more · 7 versions");
	versions = upTo(8);
	current = { ...current, version_id: "v8" };

	// Act
	act(() => {
		void router.navigate({ href: `${HISTORY}?from=v6&to=v8` });
	});

	// Assert
	await expectPair("v6", "v8");
	expect(searchOf(router)).toEqual({ from: "v6", to: "v8" });
});

test("from and to win over version", async () => {
	// Act
	await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5&version=v4`,
	});

	// Assert
	await expectPair("v2", "v5");
});

test("a server without history redirects History to the Overview", async () => {
	// Arrange
	history = {
		is_available: false,
		reason: "git-not-installed",
		detail: "Install git to keep history.",
	};

	// Act
	const { router } = await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe(NETWORK));
});

// Clicking

test("on a cleared page the first pick fills Base, the next fills Compare", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=&to=`,
	});
	expect(await row(3)).toHaveAttribute("aria-pressed", "false");
	expect(panel().getByText("Pick two")).toBeVisible();

	// Act
	await userEvent.click(await row(3));
	await userEvent.click(await row(5));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v3", to: "v5" });
	await expectPair("v3", "v5");
	expect(await row(3)).toHaveAttribute("aria-pressed", "true");
	expect(panel().getByText("2 picked")).toBeVisible();
	expect(await screen.findByText("No differences")).toBeVisible();
});

test("two picks put the older version in Base and the newer in Compare, whichever is clicked first", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=&to=`,
	});

	// Act
	await userEvent.click(await row(5));
	await userEvent.click(await row(3));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v3", to: "v5" });
	await expectPair("v3", "v5");
});

test("a pick newer than Compare, made where Base was cleared, moves Compare to Base", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});
	await userEvent.click(await row(2));

	// Act
	await userEvent.click(await row(6));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v5", to: "v6" });
});

test("a page cleared by clicking both picks stays cleared on reload", async () => {
	// Arrange
	const first = await renderWithRouter({ initialLocation: HISTORY });
	await expectPair("v6", "v7");
	await userEvent.click(await row(6));
	await userEvent.click(await row(7));
	const cleared = first.router.state.location.href;
	cleanup();

	// Act
	const { router } = await renderWithRouter({ initialLocation: cleared });

	// Assert
	await expectPair(null, null);
	expect(searchOf(router)).toEqual({ from: "", to: "" });
	expect(panel().getByText("Pick two")).toBeVisible();
});

test("a cleared from with an unknown to falls back to the default pair, written to the URL", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=&to=gone`,
	});

	// Assert
	await expectPair("v6", "v7");
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v6", to: "v7" }),
	);
});

test("a third pick replaces the one picked longest ago, whichever side it is on", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=&to=`,
	});
	await userEvent.click(await row(3));
	await userEvent.click(await row(5));

	// Act
	await userEvent.click(await row(2));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v2", to: "v5" });

	// Act
	await userEvent.click(await row(6));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v2", to: "v6" });
});

test("on arrival, Base counts as picked before Compare", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});

	// Act
	await userEvent.click(await row(3));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v3", to: "v5" });
});

test("clicking a pick removes it and leaves its side empty, and the next pick fills that side", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});

	// Act
	await userEvent.click(await row(2));

	// Assert
	expect(searchOf(router)).toEqual({ from: "", to: "v5" });
	await expectPair(null, "v5");
	expect(panel().getByText("Pick one more")).toBeVisible();

	// Act
	await userEvent.click(await row(4));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v4", to: "v5" });
});

test("a picked row is pressed and described as Base or Compare, and Current is described as the current version", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v2&to=v5` });

	// Assert
	expect(await row(2)).toHaveAttribute("aria-pressed", "true");
	expect(await row(2)).toHaveAccessibleDescription("Not run, Base, 1 Nov");
	expect(await row(5)).toHaveAccessibleDescription("Not run, Compare, 1 Nov");
	expect(await row(7)).toHaveAttribute("aria-pressed", "false");
	expect(await row(7)).toHaveAccessibleDescription(
		"Not run, current version, 1 Nov",
	);
});

test("picking a row keeps its name and changes its description", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });
	expect(await row(3)).toHaveAccessibleDescription("Not run, 1 Nov");

	// Act
	await userEvent.click(await row(3));

	// Assert
	expect(await row(3)).toHaveAccessibleName("v3, Edit 3, 1 Nov");
	expect(await row(3)).toHaveAccessibleDescription("Not run, Base, 1 Nov");
});

test("the panel lists every version, newest first, whatever their numbers", async () => {
	// Arrange
	versions = [1, 3, 2, 5, 4].map((number, index, order) => ({
		...version(number),
		parent_version_id: index > 0 ? `v${order[index - 1]}` : null,
		created_at: new Date(2026, 10, index + 1, 12).toISOString(),
	}));
	current = { ...current, version_id: "v4" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	const shown = await rows();
	expect(shown).toHaveLength(5);
	const expected = [
		["v4, Edit 4, 5 Nov", "Not run, current version, 5 Nov"],
		["v5, Edit 5, 4 Nov", "Not run, 4 Nov"],
		["v2, Edit 2, 3 Nov", "Not run, 3 Nov"],
		["v3, Edit 3, 2 Nov", "Not run, 2 Nov"],
		["v1, Edit 1, 1 Nov", "Not run, 1 Nov"],
	];
	shown.forEach((each, index) => {
		const [name, description] = expected[index] as [string, string];
		expect(each).toHaveAccessibleName(name);
		expect(each).toHaveAccessibleDescription(description);
	});
});

test("picking replaces the History entry, so Back leaves History", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await userEvent.click(await screen.findByRole("link", { name: "History" }));
	await expectPair("v6", "v7");
	await userEvent.click(await row(3));
	await userEvent.click(await row(6));
	expect(searchOf(router)).toEqual({ from: "v3", to: "v6" });

	// Act
	act(() => router.history.back());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/map`),
	);
});

// Readouts

test("a readout describes its version's run", async () => {
	// Arrange
	versions = versions.map((each) =>
		each.version_id === "v4" ? { ...each, status: "succeeded" } : each,
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v7` });

	// Assert
	await expectPair("v4", "v7");
	expect(
		readout("Base").getByRole("link", { name: "Open zonal v4" }),
	).toHaveAccessibleDescription("Succeeded");
	expect(
		readout("Compare").getByRole("link", { name: "Open zonal v7" }),
	).toHaveAccessibleDescription("Not run");
});

test("a version name beside Base or Compare opens that version, and Current opens the network", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v4&to=v7`,
	});
	await expectPair("v4", "v7");
	expect(
		screen.queryByRole("button", { name: "Restore this version…" }),
	).not.toBeInTheDocument();

	// Act
	await userEvent.click(
		readout("Base").getByRole("link", { name: "Open zonal v4" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${HISTORY}/v4`),
	);

	// Act
	act(() => router.history.back());
	await expectPair("v4", "v7");
	await userEvent.click(
		readout("Compare").getByRole("link", { name: "Open zonal v7" }),
	);

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe(NETWORK));
});

// States

test("a failed read of the versions shows the problem and Try again in the panel", async () => {
	// Arrange
	let failing = true;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			if (failing)
				throw problem(503, "/problems/unavailable", "History is down.");
			return { items: versions };
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v2&to=v5` });

	// Assert
	expect(await panel().findByText("History is down.")).toBeVisible();
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "false");
	failing = false;
	await userEvent.click(panel().getByRole("button", { name: "Try again" }));
	expect(await rows()).toHaveLength(7);
});

test("a pair the arrival could not check is checked once the versions read", async () => {
	// Arrange
	let failing = true;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			if (failing)
				throw problem(503, "/problems/unavailable", "History is down.");
			return { items: versions };
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=gone`,
	});
	expect(await panel().findByText("History is down.")).toBeVisible();

	// Act
	failing = false;
	await userEvent.click(panel().getByRole("button", { name: "Try again" }));

	// Assert
	await expectPair("v2", null);
	await waitFor(() => expect(searchOf(router)).toEqual({ from: "v2", to: "" }));
	expect(panel().getByText("Pick one more")).toBeVisible();
});

test("a versions list that 404s shows the shell's Not found", async () => {
	// Arrange
	server.use(
		getListNetworkVersionsMockHandler(() => {
			throw problem(404, "/problems/network-not-found", "No such network.");
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v2&to=v5` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

// Refresh

function solving() {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	runs = [
		getGetRunResponseMock({
			id: "r1",
			status: "running",
			started_at: new Date().toISOString(),
			network: { project: "gb", name: "zonal", version_id: "v7" },
		}),
	];
}

async function settle() {
	await screen.findByRole("link", { name: /^Running/ });
	runs = [{ ...(runs[0] as Run), status: "succeeded" }];
	versions = upTo(8);
	current = { ...current, version_id: "v8" };
	await act(async () => vi.advanceTimersByTimeAsync(5000));
	await waitFor(async () => expect(await rows()).toHaveLength(8));
}

test("a solve that settles adds its version as a new row and keeps the picks", async () => {
	// Arrange
	solving();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});
	expect(await rows()).toHaveLength(7);

	// Act
	await settle();

	// Assert
	expect(await row(8)).toHaveAccessibleDescription(
		"Not run, current version, 1 Nov",
	);
	expect(searchOf(router)).toEqual({ from: "v2", to: "v5" });
	await expectPair("v2", "v5");
});

test("unknown ids fall back to a default pair that stays put when a solve settles", async () => {
	// Arrange
	solving();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=gone&to=lost`,
	});
	await expectPair("v6", "v7");

	// Act
	await settle();

	// Assert
	expect(searchOf(router)).toEqual({ from: "v6", to: "v7" });
	await expectPair("v6", "v7");
});

test("after a failed arrival read and Try again, the recovered pair stays put when a solve settles", async () => {
	// Arrange
	solving();
	let failing = true;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			if (failing)
				throw problem(503, "/problems/unavailable", "History is down.");
			return { items: versions };
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: HISTORY });
	expect(await panel().findByText("History is down.")).toBeVisible();
	failing = false;
	await userEvent.click(panel().getByRole("button", { name: "Try again" }));
	await expectPair("v6", "v7");

	// Act
	await settle();

	// Assert
	expect(searchOf(router)).toEqual({ from: "v6", to: "v7" });
	await expectPair("v6", "v7");
});

test("an arrival that reads Current after a solve settled, and the list before it, still pairs Current with its parent", async () => {
	// Arrange
	versions = upTo(8);
	current = { ...current, version_id: "v8" };
	let listReads = 0;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			listReads += 1;
			return { items: listReads === 1 ? upTo(7) : versions };
		}),
	);

	// Act
	const { router } = await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	await expectPair("v7", "v8");
	expect(searchOf(router)).toEqual({ from: "v7", to: "v8" });
});

test("moving to another network's History checks its picks against that network", async () => {
	// Arrange
	const wind = upTo(3).map((each) => ({
		...each,
		version_id: `w${each.version_number}`,
		parent_version_id:
			each.version_number > 1 ? `w${each.version_number - 1}` : null,
	}));
	server.use(
		getListNetworkVersionsMockHandler(({ params }) => ({
			items: params.name === "wind" ? wind : versions,
		})),
		getGetNetworkMockHandler(({ params }) =>
			params.name === "wind"
				? { ...current, name: "wind", version_id: "w3" }
				: current,
		),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});
	await expectPair("v2", "v5");

	// Act
	act(() => {
		void router.navigate({
			href: "/projects/gb/networks/wind/versions?from=v2&to=v5",
		});
	});

	// Assert
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "w2", to: "w3" }),
	);
});

test("a picked version that leaves the list keeps its id in the URL", async () => {
	// Arrange
	const { router, queryClient } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});
	await expectPair("v2", "v5");

	// Act
	versions = upTo(7).filter((each) => each.version_id !== "v5");
	await act(async () => queryClient.invalidateQueries());
	await waitFor(async () => expect(await rows()).toHaveLength(6));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v2", to: "v5" });
	expect(panel().getByText("2 picked")).toBeVisible();
});

test("a solve that lands as the arrival reads the list still pairs the new Current with its parent", async () => {
	// Arrange
	let listReads = 0;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			listReads += 1;
			if (listReads === 1) {
				versions = upTo(8);
				current = { ...current, version_id: "v8" };
			}
			return { items: versions };
		}),
	);

	// Act
	const { router } = await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	await expectPair("v7", "v8");
	expect(searchOf(router)).toEqual({ from: "v7", to: "v8" });
});

test("a failed read of Current shows the problem and Try again in the compare, then pairs once it reads", async () => {
	// Arrange
	let networkReads = 0;
	let failing = true;
	server.use(
		getGetNetworkMockHandler(() => {
			networkReads += 1;
			if (networkReads > 1 && failing)
				throw problem(503, "/problems/unavailable", "Network is down.");
			return current;
		}),
	);

	// Act
	const { router } = await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const compare = within(
		screen.getByRole("region", { name: "Compare versions" }),
	);
	expect(await compare.findByText("Network is down.")).toBeVisible();
	expect(searchOf(router)).toEqual({});
	failing = false;
	await userEvent.click(compare.getByRole("button", { name: "Try again" }));
	await expectPair("v6", "v7");
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v6", to: "v7" }),
	);
});

// Loading

test("History opened from its tab shows both regions busy, with no rows or pick state, until the versions load", async () => {
	// Arrange
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListNetworkVersionsMockHandler(async () => {
			await gate;
			return { items: versions };
		}),
		// The tab's run summary reads the run and its figures when the network holds results.
		getGetRunMockHandler(),
		getQueryNetworkValuesMockHandler(),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/visualisation` });
	await screen.findByRole("heading", { name: "Visualisation" });

	// Act
	await userEvent.click(screen.getByRole("link", { name: "History" }));

	// Assert
	const shown = await screen.findByRole("region", { name: "Version history" });
	expect(shown).toHaveAttribute("aria-busy", "true");
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "true");
	expect(
		within(shown).queryByRole("list", { name: "Versions" }),
	).not.toBeInTheDocument();
	expect(
		screen.queryByText(/^(Pick two|Pick one more|2 picked)$/),
	).not.toBeInTheDocument();
	release();
	await expectPair("v6", "v7");
});

const RUN_ID = "1e0f38df-6c1e-4a3b-9a55-0a1b2c3d4e5f";

function mockupSeven(): NetworkVersion[] {
	const at = (day: string) => `2026-${day}T10:00:00Z`;
	const save = (
		id: string,
		number: number,
		title: string,
		parent: string | null,
		day: string,
		extra: Partial<NetworkVersion> = {},
	): NetworkVersion => ({
		version_id: id,
		version_number: number,
		title,
		created_at: at(day),
		copied_from: null,
		parent_version_id: parent,
		status: "not_run",
		...extra,
	});
	return [
		save("v3", 3, "Solve results", null, "10-28", { status: "failed" }),
		save("v4", 4, "Add carriers", "v3", "10-29"),
		save("v5", 5, "Solve results", "v4", "10-30", { status: "succeeded" }),
		save("run-v6", 6, "Solve results", "v5", "11-12", {
			status: "succeeded",
			authoring_run_id: RUN_ID,
		}),
		save("person-v6", 6, "Tighten Z1_4", "v5", "11-12", {
			created_at: "2026-11-12T12:00:00Z",
		}),
		save("v7", 7, "Solve results", "person-v6", "11-17", {
			status: "succeeded",
			authoring_run_id: "0badc0de-0000-4000-8000-000000000000",
		}),
		save("v8", 8, "Restore v5", "v7", "11-18", { restored_from: "v5" }),
	];
}

function lanesList() {
	return screen.getByRole("list", { name: "Versions" });
}

function accentLines() {
	return lanesList().querySelectorAll("line.stroke-brand");
}

function railOf(button: HTMLElement) {
	return within(button).getByRole("img");
}

function laneOf(button: HTMLElement) {
	return railOf(button).getAttribute("data-lane");
}

function accentedOf(button: HTMLElement) {
	return [...railOf(button).querySelectorAll("line.stroke-brand")].map((line) =>
		line.getAttribute("data-line"),
	);
}

function joinsOf(button: HTMLElement) {
	return [...railOf(button).querySelectorAll('line[data-line="join"]')].map(
		(line) => line.getAttribute("data-lane"),
	);
}

async function recordedRow(name: string) {
	return within(
		await screen.findByRole("list", { name: "Versions" }),
	).getByRole("button", { name: new RegExp(`^${name}, `) });
}

test("two versions with one number sit on their own lanes and are picked by id", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v8" };
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=&to=`,
	});

	// Act
	const run = await recordedRow("v6, Solve results");
	const person = await recordedRow("v6, Tighten Z1_4");
	await userEvent.click(run);
	await userEvent.click(person);

	// Assert
	expect(laneOf(run)).not.toBe(laneOf(person));
	expect(searchOf(router)).toEqual({ from: "run-v6", to: "person-v6" });
});

test("a version off the line the rest follow sits on a second lane", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v8" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	expect(laneOf(await recordedRow("v6, Tighten Z1_4"))).toBe("0");
	expect(laneOf(await recordedRow("v6, Solve results"))).toBe("1");
	expect(laneOf(await recordedRow("v7, Solve results"))).toBe("0");
});

test("a run off the current line reads overtaken even on the first lane, and a run on it does not", async () => {
	// Arrange
	const at = (day: number) => `2026-11-0${day}T10:00:00Z`;
	versions = [
		{ ...version(1), created_at: at(1) },
		{ ...version(2), created_at: at(2) },
		{
			...version(3),
			created_at: at(3),
			authoring_run_id: "0badc0de-0000-4000-8000-000000000000",
		},
		{
			...version(3),
			version_id: "later-run",
			parent_version_id: "v2",
			created_at: at(4),
			authoring_run_id: RUN_ID,
		},
	];
	current = { ...current, version_id: "v3" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	const overtaken = (await rows())[0] as HTMLElement;
	const onTheLine = (await rows())[1] as HTMLElement;
	expect(laneOf(overtaken)).toBe("0");
	expect(within(overtaken).getByText("overtaken")).toBeVisible();
	expect(within(onTheLine).queryByText("overtaken")).not.toBeInTheDocument();
});

test("a run's version shows no run id", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v8" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	await recordedRow("v6, Solve results");
	expect(screen.queryByText(/1e0f38df|run 1e/)).not.toBeInTheDocument();
});

test("a restore reads restored from the vN it copied, or from a short id when that version is not listed", async () => {
	// Arrange
	versions = mockupSeven();
	versions.push({
		...version(9),
		version_id: "v9",
		parent_version_id: "v8",
		restored_from: "deadbeef-0000-4000-8000-000000000000",
	});
	current = { ...current, version_id: "v9" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	expect(
		within(await recordedRow("v8, Restore v5")).getByText("restored from v5"),
	).toBeVisible();
	expect(
		within(await recordedRow("v9, Edit 9")).getByText("restored from deadbeef"),
	).toBeVisible();
});

test("the accent line joins two picks on one lane and the rows between them, and nothing else", async () => {
	// Arrange
	versions = upTo(6);
	current = { ...current, version_id: "v6" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v2&to=v5` });

	// Assert
	const accented = (await rows()).map(accentedOf);
	expect(accented).toEqual([
		[],
		["below"],
		["above", "below"],
		["above", "below"],
		["above"],
		[],
	]);
});

test("the accent line joins adjacent picks on the first lane of a recorded list", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v8" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v7&to=v8` });

	// Assert
	expect(accentedOf(await recordedRow("v8, Restore v5"))).toEqual(["below"]);
	expect(accentedOf(await recordedRow("v7, Solve results"))).toEqual(["above"]);
	expect(accentLines()).toHaveLength(2);
});

test("a join ends in its version's node from the lane that waited for it", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v8" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	expect(joinsOf(await recordedRow("v5, Solve results"))).toEqual(["1"]);
	expect(joinsOf(await recordedRow("v6, Solve results"))).toEqual([]);
});

test("a join stops outside the ring of a current version", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v5" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	const rail = railOf(await recordedRow("v5, Solve results"));
	const join = rail.querySelector('line[data-line="join"]') as Element;
	const ring = rail.querySelector("circle[r='6.5']") as Element;
	const [x, y] = ["x2", "y2"].map((end) => Number(join.getAttribute(end)));
	const [cx, cy] = ["cx", "cy"].map((end) => Number(ring.getAttribute(end)));
	expect(
		Math.hypot((x as number) - (cx as number), (y as number) - (cy as number)),
	).toBeCloseTo(8);
});

test("a join stops outside the token of a picked version", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v8" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v5&to=v8` });

	// Assert
	const rail = railOf(await recordedRow("v5, Solve results"));
	const join = rail.querySelector('line[data-line="join"]') as Element;
	const token = rail.querySelector("svg") as SVGElement;
	const [x, y] = ["x2", "y2"].map((end) => Number(join.getAttribute(end)));
	const cx = Number(token.getAttribute("x")) + 9;
	const cy = Number(token.getAttribute("y")) + 9;
	expect(Math.hypot((x as number) - cx, (y as number) - cy)).toBeCloseTo(9);
});

test("two overtaken siblings with one number are told apart by their lane", async () => {
	// Arrange
	const at = (day: number) => `2026-11-0${day}T10:00:00Z`;
	const sibling = (id: string, day: number) => ({
		...version(3),
		version_id: id,
		parent_version_id: "v2",
		created_at: at(day),
		authoring_run_id: RUN_ID,
		status: "succeeded" as const,
	});
	versions = [
		{ ...version(1), created_at: at(1) },
		{ ...version(2), created_at: at(2) },
		sibling("first", 3),
		sibling("second", 4),
		{
			...version(4),
			version_id: "tip",
			parent_version_id: "v2",
			created_at: at(5),
		},
	];
	current = { ...current, version_id: "tip" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	const shown = await rows();
	const descriptions = shown.map((each) =>
		each.getAttribute("aria-describedby"),
	);
	expect(new Set(descriptions).size).toBe(shown.length);
	const [, second, first] = shown as HTMLElement[];
	expect(second).toHaveAccessibleDescription(
		"Succeeded, 4 Nov, overtaken, lane 2",
	);
	expect(first).toHaveAccessibleDescription(
		"Succeeded, 3 Nov, overtaken, lane 3",
	);
});

test("the accent line is left out when the picks sit on different lanes", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v8" };

	// Act
	await renderWithRouter({
		initialLocation: `${HISTORY}?from=run-v6&to=person-v6`,
	});

	// Assert
	await recordedRow("v7, Solve results");
	expect(accentLines()).toHaveLength(0);
});

test("the accent line is left out when a row on another lane sits between the picks", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v8" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v5&to=v8` });

	// Assert
	await recordedRow("v7, Solve results");
	expect(accentLines()).toHaveLength(0);
});

test("mockup 7's hand-written list draws its lanes, joins, tokens and notes", async () => {
	// Arrange
	versions = mockupSeven();
	current = { ...current, version_id: "v8" };

	// Act
	await renderWithRouter({
		initialLocation: `${HISTORY}?from=run-v6&to=person-v6`,
	});

	// Assert
	const shown = await rows();
	expect(shown.map((each) => each.getAttribute("aria-label"))).toEqual([
		"v8, Restore v5, restored from v5, 18 Nov",
		"v7, Solve results, 17 Nov",
		"v6, Tighten Z1_4, 12 Nov",
		"v6, Solve results, overtaken, 12 Nov",
		"v5, Solve results, 30 Oct",
		"v4, Add carriers, 29 Oct",
		"v3, Solve results, 28 Oct",
	]);
	expect(shown[3]).toHaveAccessibleDescription(
		"Succeeded, Base, 12 Nov, overtaken, lane 2",
	);
	expect(shown[2]).toHaveAccessibleDescription("Not run, Compare, 12 Nov");
	expect(railOf(shown[3] as HTMLElement)).toHaveTextContent("A");
	expect(laneOf(shown[3] as HTMLElement)).toBe("1");
	expect(railOf(shown[2] as HTMLElement)).toHaveTextContent("B");
	expect(laneOf(shown[2] as HTMLElement)).toBe("0");
	expect(joinsOf(shown[4] as HTMLElement)).toEqual(["1"]);
	expect(
		within(shown[0] as HTMLElement).getByText("restored from v5"),
	).toBeVisible();
	const laneX = (row: HTMLElement, lane: number) =>
		Number(
			railOf(row)
				.querySelector(`line[data-line="below"][data-lane="${lane}"]`)
				?.getAttribute("x1"),
		);
	const token = (row: HTMLElement) =>
		railOf(row).querySelector("svg") as SVGElement;
	expect(Number(token(shown[3] as HTMLElement).getAttribute("x")) + 9).toBe(
		laneX(shown[3] as HTMLElement, 1),
	);
	expect(Number(token(shown[2] as HTMLElement).getAttribute("x")) + 9).toBe(
		laneX(shown[2] as HTMLElement, 0),
	);
	const join = railOf(shown[4] as HTMLElement).querySelector(
		'line[data-line="join"]',
	) as Element;
	expect(Number(join.getAttribute("x1"))).toBe(
		laneX(shown[3] as HTMLElement, 1),
	);
	expect(Number(join.getAttribute("x2"))).toBeLessThan(
		laneX(shown[3] as HTMLElement, 1),
	);
});

// Swap and the stepper

test("Swap puts Base in Compare and Compare in Base, and writes the pair to the URL", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v5&to=v6`,
	});
	await expectPair("v5", "v6");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Swap Base and Compare" }),
	);

	// Assert
	await expectPair("v6", "v5");
	expect(searchOf(router)).toEqual({ from: "v6", to: "v5" });
});

test("Swap with one version picked moves it to the other side, and with none picked is off", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v5&to=`,
	});
	await expectPair("v5", null);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Swap Base and Compare" }),
	);

	// Assert
	await expectPair(null, "v5");
	expect(searchOf(router)).toEqual({ from: "", to: "v5" });
	await userEvent.click(await row(5));
	await expectPair(null, null);
	expect(
		screen.getByRole("button", { name: "Swap Base and Compare" }),
	).toBeDisabled();
});

test("a third pick after a Swap still replaces the pick made longest ago, and puts the older version in Base", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});
	await expectPair("v2", "v5");
	await userEvent.click(
		screen.getByRole("button", { name: "Swap Base and Compare" }),
	);
	await expectPair("v5", "v2");

	// Act
	await userEvent.click(await row(4));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v4", to: "v5" });
});

test("the stepper moves Base to the next version in the panel's order, and says what is compared", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});
	await expectPair("v2", "v5");
	expect(screen.getByText("Compare v5 with v2")).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Newer version" }));

	// Assert
	await expectPair("v3", "v5");
	expect(searchOf(router)).toEqual({ from: "v3", to: "v5" });
	expect(screen.getByText("Compare v5 with v3")).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));

	// Assert
	await expectPair("v1", "v5");
});

test("a step that would put Base on Compare moves both, and a step away moves Base alone", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v5&to=v6` });
	await expectPair("v5", "v6");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Newer version" }));

	// Assert
	await expectPair("v6", "v7");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));

	// Assert
	await expectPair("v5", "v7");
});

test("after a step moves both, the next pick replaces the version the step kept, not the one it stepped onto", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v5&to=v6`,
	});
	await expectPair("v5", "v6");
	await userEvent.click(screen.getByRole("button", { name: "Newer version" }));
	await expectPair("v6", "v7");

	// Act
	await userEvent.click(await row(4));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v4", to: "v7" });
});

test("two versions of the same time and number take Base and Compare in the panel's order, whichever is clicked first", async () => {
	// Arrange
	const run = (title: string) => ({
		...version(6),
		version_id: title.toLowerCase().replace(" ", "-"),
		title,
	});
	versions = [...upTo(5), run("Run A"), run("Run B")];
	const pairAfter = async (first: string, second: string) => {
		const { router } = await renderWithRouter({
			initialLocation: `${HISTORY}?from=&to=`,
		});
		const list = await screen.findByRole("list", { name: "Versions" });
		const named = (title: string) =>
			within(list).getByRole("button", { name: new RegExp(`^v6, ${title}, `) });
		const [upper, lower] = within(list)
			.getAllByRole("button", { name: /^v6, Run / })
			.map(
				(button) => (button.getAttribute("aria-label") ?? "").split(", ")[1],
			);
		await userEvent.click(named(first));
		await userEvent.click(named(second));
		const picked = searchOf(router);
		cleanup();
		return { picked, upper, lower };
	};
	const id = (title: string | undefined) =>
		(title ?? "").toLowerCase().replace(" ", "-");

	// Act
	const forward = await pairAfter("Run A", "Run B");
	const backward = await pairAfter("Run B", "Run A");

	// Assert
	expect(forward.picked).toEqual({
		from: id(forward.lower),
		to: id(forward.upper),
	});
	expect(backward.picked).toEqual(forward.picked);
});

test("Newer is off when the pair one apart is at the top row, and Older when Base is on the bottom row", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v6&to=v7` });
	await expectPair("v6", "v7");

	// Assert
	expect(screen.getByRole("button", { name: "Newer version" })).toBeDisabled();
	expect(screen.getByRole("button", { name: "Older version" })).toBeEnabled();

	// Act
	await userEvent.click(await row(6));
	await userEvent.click(await row(1));

	// Assert
	await expectPair("v1", "v7");
	expect(screen.getByRole("button", { name: "Older version" })).toBeDisabled();
	expect(screen.getByRole("button", { name: "Newer version" })).toBeEnabled();
});

test("the stepper reaches a run newer than Current, by its id, and the run's own number is shared", async () => {
	// Arrange
	versions = [
		...upTo(7).map((each, index) => ({
			...each,
			created_at: `2026-11-0${index + 1}T10:00:00Z`,
		})),
		{
			...version(7),
			version_id: "later-run",
			parent_version_id: "v6",
			created_at: "2026-11-09T10:00:00Z",
			authoring_run_id: RUN_ID,
		},
	];
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v6&to=v7`,
	});
	await expectPair("v6", "v7");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Newer version" }));

	// Assert
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v7", to: "later-run" }),
	);
	expect(screen.getByRole("button", { name: "Newer version" })).toBeDisabled();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));

	// Assert
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v6", to: "later-run" }),
	);
});

test("without a Base there is no stepper", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=v5` });
	await expectPair(null, "v5");

	// Assert
	expect(screen.queryByRole("button", { name: "Newer version" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Older version" })).toBeNull();
});

test("without a Compare there is no stepper", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v5&to=` });
	await expectPair("v5", null);

	// Assert
	expect(screen.queryByRole("button", { name: "Newer version" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Older version" })).toBeNull();
});

test("Swap and the stepper do not read the versions again", async () => {
	// Arrange
	let reads = 0;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			reads += 1;
			return { items: versions };
		}),
	);
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v2&to=v5` });
	await expectPair("v2", "v5");
	const before = reads;

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Swap Base and Compare" }),
	);
	await expectPair("v5", "v2");
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));
	await expectPair("v4", "v2");

	// Assert
	expect(reads).toBe(before);
});

test("History opened from its tab has no Back or Close", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: HISTORY });
	await expectPair("v6", "v7");

	// Assert
	expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
});

test("History loaded directly with an explicit from and to has no Back or Close", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v2&to=v5` });
	await expectPair("v2", "v5");

	// Assert
	expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
});

const compared = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "versions_compared");

test("a pair shown sends versions_compared once", async () => {
	// Arrange
	const track = startUserpilot();

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v5&to=v6` });
	await expectPair("v5", "v6");
	await act(async () => vi.advanceTimersByTimeAsync(1000));

	// Assert
	expect(compared(track)).toHaveLength(1);
});

test("picking a pair again sends versions_compared again", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v5&to=v6` });
	await expectPair("v5", "v6");
	const swap = () =>
		userEvent.click(
			screen.getByRole("button", { name: "Swap Base and Compare" }),
		);

	// Act
	await swap();
	await expectPair("v6", "v5");
	await swap();
	await expectPair("v5", "v6");
	await act(async () => vi.advanceTimersByTimeAsync(1000));

	// Assert
	expect(compared(track)).toHaveLength(3);
});

test("a comparison that cannot be read sends no versions_compared", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getCompareNetworkVersionsMockHandler(() => {
			throw problem(503, "/problems/unavailable", "Compare is down.");
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v5&to=v6` });

	// Assert
	expect(await screen.findByText("Compare is down.")).toBeVisible();
	await act(async () => vi.advanceTimersByTimeAsync(1000));
	expect(compared(track)).toEqual([]);
});

const ADD_EAST = [
	{ op: "create", type: "buses", name: "East", body: { x: 14, y: 52 } },
	{
		op: "create",
		type: "lines",
		name: "n-e",
		body: { bus0: "North", bus1: "East", s_nom: 200 },
	},
];

const SERIES_EDIT = { buses: { x: { North: { "0": "5" } } } };

function seedDraft(
	record: Record<string, unknown> = {},
	entries: unknown[] = ADD_EAST,
) {
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries,
		series: {},
		...record,
	});
}

async function draftRow() {
	const list = await screen.findByRole("list", { name: "Versions" });
	return within(list)
		.getAllByRole("listitem")
		.find((item) => within(item).queryByText("Draft"));
}

function railLines(item: HTMLElement, kind: "above" | "below" | "join") {
	return [...item.querySelectorAll(`line[data-line="${kind}"]`)].map((line) =>
		line.getAttribute("data-lane"),
	);
}

function drawnAsDraft(
	item: HTMLElement,
	kind: "above" | "below" | "join",
	lane: string,
) {
	const line = item.querySelector(
		`line[data-line="${kind}"][data-lane="${lane}"]`,
	);
	return (
		line?.classList.contains("stroke-draft-mark") === true &&
		line.getAttribute("stroke-dasharray") === "3 2.5"
	);
}

function draftLaneOf(item: HTMLElement) {
	return item.querySelector("svg")?.getAttribute("data-lane");
}

function withNumbers() {
	server.use(
		getGetNetworkVersionMockHandler(({ params }) =>
			version(Number(String(params.versionId).slice(1))),
		),
	);
}

test("a draft on Current shows a Draft row above the newest version with its unsaved changes and base", async () => {
	// Arrange
	withNumbers();
	seedDraft();

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	const list = screen.getByRole("list", { name: "Versions" });
	expect(within(list).getAllByRole("listitem")[0]).toBe(item);
	expect(within(item).getByText("Draft")).toBeVisible();
	expect(within(item).getByText("2 unsaved changes")).toBeVisible();
	expect(await within(item).findByText("on v7")).toBeVisible();
});

test("the draft row counts what the crumb chip counts, series edits included", async () => {
	// Arrange
	withNumbers();
	seedDraft({ series: SERIES_EDIT });

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	expect(within(item).getByText("3 unsaved changes")).toBeVisible();
	expect(
		await screen.findByRole("button", { name: /^V7 · Draft · 3 changes/ }),
	).toBeVisible();
});

test("a draft of 1,200 changes shows the full count", async () => {
	// Arrange
	seedDraft(
		{},
		Array.from({ length: 1200 }, (_, index) => ({
			op: "create",
			type: "buses",
			name: `B${index}`,
			body: { x: 1, y: 2 },
		})),
	);

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	expect(within(item).getByText("1,200 unsaved changes")).toBeVisible();
});

test("a draft with no changes shows no row", async () => {
	// Arrange
	seedDraft({}, []);

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	await rows();
	expect(await draftRow()).toBeUndefined();
});

test("a draft written in another tab makes the row appear", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: HISTORY });
	await rows();
	expect(await draftRow()).toBeUndefined();

	// Act
	seedDraft();
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage(draftKey("gb", "zonal"));
	other.close();

	// Assert
	await waitFor(async () => expect(await draftRow()).toBeDefined());
});

test("a draft on Current joins Current's lane with the draft's dashed line", async () => {
	// Arrange
	seedDraft();

	// Act
	await renderWithRouter({ initialLocation: HISTORY });
	await expectPair("v6", "v7");

	// Assert
	const item = (await draftRow()) as HTMLElement;
	expect(railLines(item, "above")).toEqual([]);
	expect(railLines(item, "below")).toEqual(["0"]);
	expect(item.querySelector("rect.fill-draft-mark")).not.toBeNull();
	expect(
		item.querySelector('line[data-line="below"].stroke-draft-mark'),
	).not.toBeNull();
	const current = await row(7);
	expect(railLines(current, "above")).toEqual(["0"]);
	expect(
		current.querySelector('line[data-line="above"].stroke-draft-mark'),
	).not.toBeNull();
	expect(
		current.querySelector('line[data-line="below"].stroke-draft-mark'),
	).toBeNull();
	expect(within(item).queryByRole("img")).toBeNull();
});

test("a network with one version and a draft on it lists the draft to pick against that version", async () => {
	// Arrange
	versions = upTo(1);
	current = { ...current, version_id: "v1" };
	seedDraft({ baseVersion: "v1" });

	// Act
	await renderWithRouter({ initialLocation: HISTORY });
	const item = (await draftRow()) as HTMLElement;

	// Assert
	expect(await screen.findByText("Pick two versions to compare")).toBeVisible();
	expect(screen.queryByText("This network has one version")).toBeNull();
	await userEvent.click(within(item).getByRole("button"));
	expect(await screen.findByText("Compare Draft with v1")).toBeVisible();
	expect(
		readout("Base").getByRole("link", { name: "Open zonal v1" }),
	).toBeVisible();
});

test("a network with one version and a draft not on it still says it has one version", async () => {
	// Arrange
	versions = upTo(1);
	current = { ...current, version_id: "v1" };
	seedDraft({ baseVersion: "v0" });

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	await draftRow();
	expect(await screen.findByText("This network has one version")).toBeVisible();
});

test("a stale draft shows Drafted on its base's number and no rail", async () => {
	// Arrange
	withNumbers();
	seedDraft({ baseVersion: "v5" });

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	expect(await within(item).findByText("Drafted on v5")).toBeVisible();
	expect(railLines(item, "above")).toEqual([]);
	expect(railLines(item, "below")).toEqual([]);
	expect(railLines(await row(7), "above")).toEqual([]);
});

test("a stale draft's base number comes from the list when its detail read fails", async () => {
	// Arrange
	server.use(
		getGetNetworkVersionMockHandler(() => {
			throw problem(500, "/problems/storage-unavailable", "Unavailable");
		}),
	);
	seedDraft({ baseVersion: "v5" });

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	expect(await within(item).findByText("Drafted on v5")).toBeVisible();
});

test("a stale draft's base missing from the list is read for its number", async () => {
	// Arrange
	withNumbers();
	versions = upTo(7).slice(2);
	seedDraft({ baseVersion: "v2" });

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	expect(await within(item).findByText("Drafted on v2")).toBeVisible();
});

test("a draft shows no note and no base until Current is known", async () => {
	// Arrange
	withNumbers();
	current = { ...current, version_id: null };
	seedDraft();

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	expect(within(item).getByText("2 unsaved changes")).toBeVisible();
	expect(within(item).queryByText(/^on v/)).not.toBeInTheDocument();
	expect(within(item).queryByText(/Drafted on|Behind latest/)).toBeNull();
	expect(railLines(item, "below")).toEqual([]);
});

test.each([
	["components on an earlier version, series on Current", "v5", "v7", "v7", 7],
	["components on Current, series on an earlier version", "v8", "v6", "v8", 8],
	["components and series on different earlier versions", "v5", "v6", "v7", 7],
])(
	"a draft with %s needs Re-apply and shows unjoined",
	async (_, components, series, now, count) => {
		// Arrange
		versions = upTo(count);
		current = { ...current, version_id: now };
		seedDraft({
			baseVersion: components,
			seriesBaseVersion: series,
			series: SERIES_EDIT,
		});

		// Act
		await renderWithRouter({ initialLocation: HISTORY });

		// Assert
		const item = (await draftRow()) as HTMLElement;
		expect(within(item).getByText("Behind latest")).toBeVisible();
		expect(within(item).queryByText(/^Drafted on/)).not.toBeInTheDocument();
		expect(railLines(item, "below")).toEqual([]);
		expect(railLines(await row(count), "above")).toEqual([]);
	},
);

test("a draft whose base is not Current stays unjoined while its own save is in flight", async () => {
	// Arrange
	withNumbers();
	versions = upTo(8);
	current = { ...current, version_id: "v8" };
	seedDraft({ baseVersion: "v7" });
	useSaveVersion.setState({ saving: draftKey("gb", "zonal") });

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	expect(await within(item).findByText("Drafted on v7")).toBeVisible();
	expect(railLines(item, "below")).toEqual([]);
	expect(railLines(await row(8), "above")).toEqual([]);
});

test("a draft draws no line down to a Current the list does not hold", async () => {
	// Arrange
	versions = upTo(6);
	seedDraft();

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	expect(railLines(item, "below")).toEqual([]);
});

test("an overtaken run above Current leaves the draft row on top, its rail running down to Current's lane", async () => {
	// Arrange
	const at = (day: number) => `2026-11-0${day}T10:00:00Z`;
	versions = [
		{ ...version(1), created_at: at(1) },
		{ ...version(2), created_at: at(2) },
		{
			...version(3),
			created_at: at(3),
			authoring_run_id: "0badc0de-0000-4000-8000-000000000000",
		},
		{
			...version(3),
			version_id: "later-run",
			parent_version_id: "v2",
			created_at: at(4),
			authoring_run_id: RUN_ID,
		},
	];
	current = { ...current, version_id: "v3" };
	seedDraft({ baseVersion: "v3" });

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	const list = screen.getByRole("list", { name: "Versions" });
	expect(within(list).getAllByRole("listitem")[0]).toBe(item);
	const overtaken = (await rows())[0] as HTMLElement;
	const onCurrent = (await rows())[1] as HTMLElement;
	const lane = laneOf(onCurrent) as string;
	expect(lane).not.toBe("0");
	expect(draftLaneOf(item)).toBe(lane);
	expect(railLines(item, "below")).toEqual([lane]);
	expect(railLines(overtaken, "above")).toContain(lane);
	expect(railLines(overtaken, "below")).toContain(lane);
	expect(railLines(onCurrent, "above")).toContain(lane);
	expect(drawnAsDraft(item, "below", lane)).toBe(true);
	expect(drawnAsDraft(overtaken, "above", lane)).toBe(true);
	expect(drawnAsDraft(overtaken, "below", lane)).toBe(true);
	expect(drawnAsDraft(onCurrent, "above", lane)).toBe(true);
	expect(drawnAsDraft(onCurrent, "below", lane)).toBe(false);
});

test("a run above Current on Current's own lane sends the draft down a fresh lane that joins Current", async () => {
	// Arrange
	const at = (day: number) => `2026-11-0${day}T10:00:00Z`;
	versions = [
		{
			...version(1),
			version_id: "c",
			parent_version_id: null,
			created_at: at(1),
		},
		{
			...version(2),
			version_id: "y",
			parent_version_id: "unlisted",
			created_at: at(2),
			authoring_run_id: RUN_ID,
		},
	];
	current = { ...current, version_id: "c" };
	seedDraft({ baseVersion: "c" });

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	const [overtaken, onCurrent] = (await rows()) as [HTMLElement, HTMLElement];
	expect(laneOf(overtaken)).toBe("0");
	expect(laneOf(onCurrent)).toBe("0");
	expect(draftLaneOf(item)).toBe("1");
	expect(railLines(item, "below")).toEqual(["1"]);
	expect(railLines(overtaken, "above")).toContain("1");
	expect(railLines(overtaken, "below")).toContain("1");
	expect(joinsOf(onCurrent)).toEqual(["1"]);
	expect(railLines(onCurrent, "above")).not.toContain("1");
	expect(drawnAsDraft(item, "below", "1")).toBe(true);
	expect(drawnAsDraft(overtaken, "above", "1")).toBe(true);
	expect(drawnAsDraft(overtaken, "below", "1")).toBe(true);
	expect(drawnAsDraft(onCurrent, "join", "1")).toBe(true);
});

test("runs on a sibling of Current's lane leave the draft a fresh lane through them, joining Current", async () => {
	// Arrange
	const at = (day: number) => `2026-11-0${day}T10:00:00Z`;
	const saved = (
		id: string,
		number: number,
		parent: string | null,
		day: number,
	) => ({
		...version(number),
		version_id: id,
		parent_version_id: parent,
		created_at: at(day),
		...(id === "a" || id === "b" ? { authoring_run_id: RUN_ID } : {}),
	});
	versions = [
		saved("r", 1, null, 1),
		saved("c", 2, "r", 2),
		saved("x", 3, "r", 3),
		saved("b", 4, "x", 4),
		saved("a", 5, "x", 5),
	];
	current = { ...current, version_id: "c" };
	seedDraft({ baseVersion: "c" });

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=&to=` });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	const [a, b, x, c] = (await rows()) as HTMLElement[];
	const fresh = draftLaneOf(item) as string;
	expect(laneOf(c as HTMLElement)).toBe(laneOf(b as HTMLElement));
	expect(Number(fresh)).toBeGreaterThan(Number(laneOf(b as HTMLElement)));
	for (const between of [a, b, x]) {
		expect(railLines(between as HTMLElement, "above")).toContain(fresh);
		expect(railLines(between as HTMLElement, "below")).toContain(fresh);
	}
	expect(joinsOf(c as HTMLElement)).toContain(fresh);
	expect(railLines(c as HTMLElement, "above")).not.toContain(fresh);
	expect(drawnAsDraft(item, "below", fresh)).toBe(true);
	for (const between of [a, b, x]) {
		expect(drawnAsDraft(between as HTMLElement, "above", fresh)).toBe(true);
		expect(drawnAsDraft(between as HTMLElement, "below", fresh)).toBe(true);
	}
	expect(drawnAsDraft(c as HTMLElement, "join", fresh)).toBe(true);
});

// Picking the draft

const DRAFT = "~draft";

async function draftButton() {
	const list = await screen.findByRole("list", { name: "Versions" });
	return within(list).getByRole("button", { name: /^Draft, / });
}

function countCompares() {
	const asked: { from: string | null; to: string | null }[] = [];
	const listener = ({ request }: { request: Request }) => {
		const url = new URL(request.url);
		if (url.pathname.endsWith("versions:compare"))
			asked.push({
				from: url.searchParams.get("from"),
				to: url.searchParams.get("to"),
			});
	};
	server.events.on("request:start", listener);
	onTestFinished(() => server.events.removeListener("request:start", listener));
	return asked;
}

test("picking the draft sets Base to the draft's base and Compare to the draft", async () => {
	// Arrange
	withNumbers();
	seedDraft();
	const { router } = await renderWithRouter({ initialLocation: HISTORY });
	await expectPair("v6", "v7");

	// Act
	await userEvent.click(await draftButton());

	// Assert
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v7", to: DRAFT }),
	);
	const picked = await draftButton();
	expect(picked).toHaveAccessibleName("Draft, 2 unsaved changes, on v7");
	expect(picked).toHaveAttribute("aria-pressed", "true");
	expect(
		readout("Compare").getByRole("link", { name: "Open zonal Draft" }),
	).toHaveAttribute("href", NETWORK);
	expect(
		readout("Base").getByRole("link", { name: "Open zonal v7" }),
	).toBeVisible();
	expect(screen.getByText("Compare Draft with v7")).toBeVisible();
	expect(
		screen.getByRole("button", { name: "Swap Base and Compare" }),
	).toBeDisabled();
});

test("the picked draft draws its B token in place of its bar, joined to Base by the accent line", async () => {
	// Arrange
	seedDraft();

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v7&to=${DRAFT}` });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	await waitFor(() => expect(within(item).getByText("B")).toBeInTheDocument());
	expect(item.querySelector("rect.fill-draft-mark")).toBeNull();
	expect(
		item
			.querySelector('line[data-line="below"]')
			?.classList.contains("stroke-brand"),
	).toBe(true);
	const base = await row(7);
	expect(
		base
			.querySelector('line[data-line="above"]')
			?.classList.contains("stroke-brand"),
	).toBe(true);
	expect(within(base).getByText("A")).toBeInTheDocument();
});

test("the accent line follows a picked draft down its own lane to Current", async () => {
	// Arrange
	const at = (day: number) => `2026-11-0${day}T10:00:00Z`;
	const saved = (
		id: string,
		number: number,
		parent: string | null,
		day: number,
	) => ({
		...version(number),
		version_id: id,
		parent_version_id: parent,
		created_at: at(day),
		...(id === "a" || id === "b" ? { authoring_run_id: RUN_ID } : {}),
	});
	versions = [
		saved("r", 1, null, 1),
		saved("c", 2, "r", 2),
		saved("x", 3, "r", 3),
		saved("b", 4, "x", 4),
		saved("a", 5, "x", 5),
	];
	current = { ...current, version_id: "c" };
	seedDraft({ baseVersion: "c" });

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=c&to=${DRAFT}` });

	// Assert
	const item = (await draftRow()) as HTMLElement;
	await waitFor(() => expect(within(item).getByText("B")).toBeInTheDocument());
	const [a, b, x, c] = (await rows()) as HTMLElement[];
	const fresh = draftLaneOf(item) as string;
	const accent = (each: HTMLElement, kind: string) =>
		each
			.querySelector(`line[data-line="${kind}"][data-lane="${fresh}"]`)
			?.classList.contains("stroke-brand");
	expect(accent(item, "below")).toBe(true);
	for (const between of [a, b, x]) {
		expect(accent(between as HTMLElement, "above")).toBe(true);
		expect(accent(between as HTMLElement, "below")).toBe(true);
	}
	expect(accent(c as HTMLElement, "join")).toBe(true);
});

test("Newer from a pair one apart at the newest version slides Compare onto the draft, with the draft's base as Base", async () => {
	// Arrange
	seedDraft();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v6&to=v7`,
	});
	await expectPair("v6", "v7");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Newer version" }));

	// Assert
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v7", to: DRAFT }),
	);
	expect(await screen.findByText("Compare Draft with v7")).toBeVisible();
	expect(screen.getByRole("button", { name: "Newer version" })).toBeDisabled();
});

test("clicking a saved version while the draft is picked replaces the draft with it, the older version in Base", async () => {
	// Arrange
	seedDraft();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v7&to=${DRAFT}`,
	});
	await draftButton();

	// Act
	await userEvent.click(await row(5));

	// Assert
	await expectPair("v5", "v7");
	expect(searchOf(router)).toEqual({ from: "v5", to: "v7" });
	expect(await draftButton()).toHaveAttribute("aria-pressed", "false");
});

test("clicking the picked draft takes it out of Compare", async () => {
	// Arrange
	seedDraft();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v7&to=${DRAFT}`,
	});

	// Act
	await userEvent.click(await draftButton());

	// Assert
	await expectPair("v7", null);
	expect(searchOf(router)).toEqual({ from: "v7", to: "" });
});

test("a URL that pairs the draft with another Base is rewritten to the draft's base", async () => {
	// Arrange
	seedDraft();

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v3&to=${DRAFT}`,
	});

	// Assert
	await draftButton();
	expect(searchOf(router)).toEqual({ from: "v7", to: DRAFT });
});

test("the draft pick survives a reload, which waits for the draft to be read", async () => {
	// Arrange
	seedDraft();
	forgetLoadedDrafts();

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v7&to=${DRAFT}`,
	});

	// Assert
	expect(searchOf(router)).toEqual({ from: "v7", to: DRAFT });
	expect(await draftButton()).toHaveAttribute("aria-pressed", "true");
});

test.each([
	["no draft", undefined],
	["a draft on an earlier version", { baseVersion: "v5" }],
	[
		"a draft that needs Re-apply",
		{ seriesBaseVersion: "v6", series: SERIES_EDIT },
	],
])(
	"with %s the draft token is dropped as an unknown id is",
	async (_, record) => {
		// Arrange
		if (record !== undefined) seedDraft(record);

		// Act
		const { router } = await renderWithRouter({
			initialLocation: `${HISTORY}?from=v3&to=${DRAFT}`,
		});

		// Assert
		await expectPair("v3", null);
		expect(searchOf(router)).toEqual({ from: "v3", to: "" });
	},
);

test.each([
	["Base", `from=${DRAFT}&to=v5`, { from: "", to: "v5" }],
	["Compare", `from=v5&to=${DRAFT}`, { from: "v5", to: "" }],
])(
	"a saved version spelled as the draft token is not picked as %s through the URL",
	async (_, query, written) => {
		// Arrange
		versions = [...upTo(7), { ...version(8), version_id: DRAFT }];

		// Act
		const { router } = await renderWithRouter({
			initialLocation: `${HISTORY}?${query}`,
		});

		// Assert
		await screen.findByRole("list", { name: "Versions" });
		await waitFor(() => expect(searchOf(router)).toEqual(written));
	},
);

test("no server compare is read for a draft pair, on arrival or on a pick", async () => {
	// Arrange
	seedDraft();
	const asked = countCompares();
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v7&to=${DRAFT}` });
	await draftButton();
	await waitFor(() => expect(compareReadsDraft()).toBeVisible());
	expect(asked).toEqual([]);
	await userEvent.click(await row(5));
	await expectPair("v5", "v7");
	await waitFor(() => expect(asked).toHaveLength(1));

	// Act
	await userEvent.click(await draftButton());

	// Assert
	expect(await screen.findByText("Compare Draft with v7")).toBeVisible();
	expect(asked).toEqual([{ from: "v5", to: "v7" }]);
});

test("a draft another tab discards clears Compare", async () => {
	// Arrange
	seedDraft();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v7&to=${DRAFT}`,
	});
	await draftButton();

	// Act
	deleteInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"));
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage(draftKey("gb", "zonal"));
	other.close();

	// Assert
	await waitFor(() => expect(searchOf(router)).toEqual({ from: "v7", to: "" }));
});

const UPDATE_NORTH = {
	op: "update",
	type: "buses",
	name: "North",
	patch: { v_nom: 220 },
	before: { v_nom: 110 },
};

const UPDATE_SOUTH = {
	op: "update",
	type: "buses",
	name: "South",
	patch: { v_nom: 380 },
	before: { v_nom: 110 },
};

// The batch answers `answer`: the version it wrote, the base for a write that changed
// nothing, or a failure. With `editWhileSaving`, an edit lands in the draft while the
// batch is in flight, so part of the draft is left after it.
function serveSave(
	answer: "v8" | "v7" | "fail",
	{ editWhileSaving = false }: { editWhileSaving?: boolean } = {},
) {
	const saves: number[] = [];
	server.use(
		getEditComponentsWithJsonMockHandler(async () => {
			saves.push(saves.length);
			if (editWhileSaving) {
				updateDraft("gb", "zonal", "v7", (draft) => ({
					...draft,
					entries: [...draft.entries, UPDATE_SOUTH as DraftEntry],
				}));
				await draftsSettled();
			}
			if (answer === "fail")
				throw problem(503, "/problems/storage-unavailable", "Try later.");
			if (answer === "v8") {
				versions = upTo(8);
				current = { ...current, version_id: "v8" };
			}
			return { version_id: answer, components: [], warnings: [], removed: [] };
		}),
	);
	return saves;
}

async function saveVersion() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));
}

async function pickedDraft() {
	seedDraft({}, [UPDATE_NORTH]);
	const rendered = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v7&to=${DRAFT}`,
	});
	await draftButton();
	return rendered;
}

function compareReadsDraft() {
	return readout("Compare").queryByRole("link", { name: "Open zonal Draft" });
}

test("a Save that writes a version moves Compare onto it, though an edit made while it saved is left in the draft", async () => {
	// Arrange
	serveSave("v8", { editWhileSaving: true });
	const { router } = await pickedDraft();

	// Act
	await saveVersion();

	// Assert
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v7", to: "v8" }),
	);
	await expectPair("v7", "v8");
	expect(readDraftRecord("gb", "zonal")?.entries).toEqual([UPDATE_SOUTH]);
});

test("a Save that writes nothing clears Compare, though an edit made while it saved is left in the draft", async () => {
	// Arrange
	serveSave("v7", { editWhileSaving: true });
	const { router } = await pickedDraft();

	// Act
	await saveVersion();

	// Assert
	await waitFor(() => expect(searchOf(router)).toEqual({ from: "v7", to: "" }));
	await expectPair("v7", null);
	expect(readDraftRecord("gb", "zonal")?.entries).toEqual([UPDATE_SOUTH]);
});

test("a Save that fails keeps the draft picked", async () => {
	// Arrange
	const saves = serveSave("fail");
	const { router } = await pickedDraft();

	// Act
	await saveVersion();
	const dialog = within(
		screen.getByRole("dialog", { name: "Save a new version" }),
	);
	expect(await dialog.findByRole("alert")).toHaveTextContent("Try later.");
	expect(saves).toHaveLength(1);
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);

	// Assert
	expect(searchOf(router)).toEqual({ from: "v7", to: DRAFT });
	expect(compareReadsDraft()).toBeVisible();
	expect(await draftButton()).toHaveAttribute("aria-pressed", "true");
});

test("Discard clears Compare", async () => {
	// Arrange
	const { router } = await pickedDraft();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() => expect(searchOf(router)).toEqual({ from: "v7", to: "" }));
	await expectPair("v7", null);
});

test("Undo back to no changes clears Compare", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: HISTORY });
	await expectPair("v6", "v7");
	await act(async () => {
		useDraftUndo.getState().undoable("gb", "zonal", () =>
			updateDraft("gb", "zonal", "v7", (draft) => ({
				...draft,
				entries: [UPDATE_NORTH as DraftEntry],
			})),
		);
		await draftsSettled();
	});
	await userEvent.click(await draftButton());
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v7", to: DRAFT }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() => expect(searchOf(router)).toEqual({ from: "v7", to: "" }));
	await expectPair("v7", null);
});

test("clicking Base while the draft is picked keeps Base and empties Compare", async () => {
	// Arrange
	seedDraft();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v7&to=${DRAFT}`,
	});
	await draftButton();

	// Act
	await userEvent.click(await row(7));

	// Assert
	await expectPair("v7", null);
	expect(searchOf(router)).toEqual({ from: "v7", to: "" });
});

test("Older from the draft moves both, so the draft's base becomes Compare", async () => {
	// Arrange
	seedDraft();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v7&to=${DRAFT}`,
	});
	await draftButton();
	expect(screen.getByRole("button", { name: "Newer version" })).toBeDisabled();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));

	// Assert
	await expectPair("v6", "v7");
	expect(searchOf(router)).toEqual({ from: "v6", to: "v7" });
});

test("Older from the draft makes the draft's base Compare, under a run newer than Current", async () => {
	// Arrange
	versions = [
		...upTo(7).map((each, index) => ({
			...each,
			created_at: `2026-11-0${index + 1}T10:00:00Z`,
		})),
		{
			...version(7),
			version_id: "later-run",
			parent_version_id: "v6",
			created_at: "2026-11-09T10:00:00Z",
			authoring_run_id: RUN_ID,
		},
	];
	seedDraft();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v7&to=${DRAFT}`,
	});
	await draftButton();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));

	// Assert
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v6", to: "v7" }),
	);
});

test("the picked draft row says it is Compare", async () => {
	// Arrange
	seedDraft();
	await renderWithRouter({ initialLocation: HISTORY });
	expect(await draftButton()).not.toHaveAccessibleDescription("Compare");

	// Act
	await userEvent.click(await draftButton());

	// Assert
	await waitFor(async () =>
		expect(await draftButton()).toHaveAccessibleDescription("Compare"),
	);
});

test("Newer does not step onto a draft whose base the list does not hold", async () => {
	// Arrange
	versions = upTo(6);
	seedDraft();

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v5&to=v6`,
	});

	// Assert
	await expectPair("v5", "v6");
	const item = (await draftRow()) as HTMLElement;
	expect(within(item).queryByRole("button")).toBeNull();
	expect(screen.getByRole("button", { name: "Newer version" })).toBeDisabled();
	expect(searchOf(router)).toEqual({ from: "v5", to: "v6" });
});

// Current's parent saved under the draft token's spelling.
function withSavedToken() {
	versions = upTo(7).map((each) =>
		each.version_id === "v6"
			? { ...each, version_id: DRAFT }
			: each.version_id === "v7"
				? { ...each, parent_version_id: DRAFT }
				: each,
	);
}

test("a saved version spelled as the draft token is neither picked nor compared on arrival", async () => {
	// Arrange
	withSavedToken();
	const asked = countCompares();

	// Act
	const { router } = await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	await expectPair(null, null);
	expect(searchOf(router)).toEqual({ from: "", to: "" });
	const list = screen.getByRole("list", { name: "Versions" });
	expect(within(list).queryByRole("button", { name: /^v6, / })).toBeNull();
	await userEvent.click(await row(5));
	await userEvent.click(await row(7));
	await expectPair("v5", "v7");
	await waitFor(() => expect(asked).toContainEqual({ from: "v5", to: "v7" }));
	expect(
		asked.filter(({ from, to }) => from === DRAFT || to === DRAFT),
	).toEqual([]);
});

test("beside a saved version spelled as the token, the picked draft is the one compared", async () => {
	// Arrange
	withSavedToken();
	seedDraft();
	const asked = countCompares();

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v7&to=${DRAFT}` });

	// Assert
	expect(await screen.findByText("Compare Draft with v7")).toBeVisible();
	expect(compareReadsDraft()).toBeVisible();
	const list = screen.getByRole("list", { name: "Versions" });
	const saved = within(list)
		.getAllByRole("listitem")
		.find((item) => within(item).queryByText("Edit 6")) as HTMLElement;
	expect(within(saved).queryByText("B")).toBeNull();
	expect(within(saved).getByRole("link")).toHaveAttribute(
		"href",
		`${HISTORY}/${DRAFT}`,
	);
	const base = await row(7);
	const brand = (kind: string) =>
		base
			.querySelector(`line[data-line="${kind}"]`)
			?.classList.contains("stroke-brand");
	expect(brand("above")).toBe(true);
	expect(brand("below")).toBe(false);
	await userEvent.click(screen.getByRole("button", { name: "Older version" }));
	await expectPair("v5", "v7");
	expect(
		asked.filter(({ from, to }) => from === DRAFT || to === DRAFT),
	).toEqual([]);
});

test("a draft on a Current spelled as the draft token cannot be picked, by its row or by the stepper", async () => {
	// Arrange
	versions = upTo(7).map((each) =>
		each.version_id === "v7" ? { ...each, version_id: DRAFT } : each,
	);
	current = { ...current, version_id: DRAFT };
	seedDraft({ baseVersion: DRAFT });

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v5&to=v6`,
	});

	// Assert
	await expectPair("v5", "v6");
	const item = (await draftRow()) as HTMLElement;
	expect(within(item).queryByRole("button")).toBeNull();
	expect(screen.getByRole("button", { name: "Newer version" })).toBeDisabled();
	expect(searchOf(router)).toEqual({ from: "v5", to: "v6" });
});

test("a draft URL whose base the list leaves out after its retry drops the draft, as it would an unknown id", async () => {
	// Arrange
	versions = upTo(6);
	seedDraft();

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v5&to=${DRAFT}`,
	});

	// Assert
	await expectPair("v5", null);
	await waitFor(() => expect(searchOf(router)).toEqual({ from: "v5" }));
});

test("once the list holds Current, a dropped draft token leaves the default pair", async () => {
	// Arrange
	versions = upTo(6);
	seedDraft();
	const { router, queryClient } = await renderWithRouter({
		initialLocation: `${HISTORY}?to=${DRAFT}`,
	});
	await waitFor(() => expect(searchOf(router)).not.toHaveProperty("to"));

	// Act
	versions = upTo(7);
	await act(async () => queryClient.invalidateQueries());

	// Assert
	await expectPair("v6", "v7");
	expect(await draftButton()).toHaveAttribute("aria-pressed", "false");
	expect(searchOf(router)).not.toMatchObject({ to: DRAFT });
});

function failFirstListRead() {
	let reads = 0;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			reads += 1;
			if (reads === 1)
				throw problem(503, "/problems/unavailable", "History is down.");
			return { items: versions };
		}),
	);
}

test("a draft URL the arrival could not check is written as its pair once the list reads", async () => {
	// Arrange
	failFirstListRead();
	seedDraft();

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v3&to=${DRAFT}`,
	});

	// Assert
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v7", to: DRAFT }),
	);
	expect(await draftButton()).toHaveAttribute("aria-pressed", "true");
	expect(panel().queryByRole("button", { name: "Try again" })).toBeNull();
});

test("without a draft, a draft URL the arrival could not check drops the token once the list reads", async () => {
	// Arrange
	failFirstListRead();

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v3&to=${DRAFT}`,
	});

	// Assert
	await waitFor(() => expect(searchOf(router)).toEqual({ from: "v3", to: "" }));
	await expectPair("v3", null);
});

test("a draft URL the arrival could not check, whose list then leaves Current out, drops the token as an unknown id", async () => {
	// Arrange
	failFirstListRead();
	versions = upTo(6);
	seedDraft();
	const { router, queryClient } = await renderWithRouter({
		initialLocation: `${HISTORY}?to=${DRAFT}`,
	});
	await waitFor(() => expect(searchOf(router)).not.toHaveProperty("to"));

	// Act
	versions = upTo(7);
	await act(async () => queryClient.invalidateQueries());

	// Assert
	await expectPair("v6", "v7");
	expect(await draftButton()).toHaveAttribute("aria-pressed", "false");
	expect(searchOf(router)).not.toMatchObject({ to: DRAFT });
});

test("a picked draft kept beside another Base moves Base to the draft's base", async () => {
	// Arrange
	seedDraft();
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v7&to=${DRAFT}`,
	});
	await draftButton();

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/versions",
			params: { project: "gb", name: "zonal" },
			search: { from: "v5", to: DRAFT },
			replace: true,
			state: (previous) => ({ ...previous, historyChecked: true }),
		}),
	);

	// Assert
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v7", to: DRAFT }),
	);
	await waitFor(() =>
		expect(
			readout("Base").getByRole("link", { name: "Open zonal v7" }),
		).toBeVisible(),
	);
	expect(compareReadsDraft()).toBeVisible();
});
