import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	Capabilities,
	Network,
	NetworkVersion,
	Run,
} from "@tz-ps-conductor/sdk/generated/model";
import {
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
import {
	getGetRunResponseMock,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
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
		})),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

function panel() {
	const title = screen.getByRole("heading", { name: "Version history" });
	return within(title.closest("section") as HTMLElement);
}

async function rows() {
	const list = await screen.findByRole("list", { name: "Versions" });
	return within(list).getAllByRole("button");
}

async function row(number: number) {
	const list = await screen.findByRole("list", { name: "Versions" });
	return within(list).getByRole("button", {
		name: new RegExp(`^v${number} · `),
	});
}

function readout(side: "Base" | "Compare") {
	return within(screen.getByRole("group", { name: side }));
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
						readout(side).getByRole("link", { name: `Open ${shown}` }),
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
	expect(panel().getByText("· 2 picked")).toBeVisible();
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
	expect(panel().getByText("· Pick two")).toBeVisible();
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
	expect(panel().getByText("· Pick one more")).toBeVisible();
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
	expect(panel().getByText("· Pick one more")).toBeVisible();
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
	expect(panel().getByText("· Pick one more")).toBeVisible();
});

test("from and to neither in the list fall back to the default pair", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=gone&to=lost` });

	// Assert
	await expectPair("v6", "v7");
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
	expect(panel().getByText("· Pick two")).toBeVisible();

	// Act
	await userEvent.click(await row(3));
	await userEvent.click(await row(5));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v3", to: "v5" });
	await expectPair("v3", "v5");
	expect(await row(3)).toHaveAttribute("aria-pressed", "true");
	expect(panel().getByText("· 2 picked")).toBeVisible();
});

test("a cleared page stays cleared on reload", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=&to=`,
	});

	// Assert
	await expectPair(null, null);
	expect(searchOf(router)).toEqual({ from: "", to: "" });
	expect(panel().getByText("· Pick two")).toBeVisible();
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
	expect(panel().getByText("· Pick one more")).toBeVisible();

	// Act
	await userEvent.click(await row(4));

	// Assert
	expect(searchOf(router)).toEqual({ from: "v4", to: "v5" });
});

test("picks are marked A and B on their rows", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v2&to=v5` });

	// Assert
	expect(within(await row(2)).getByRole("img")).toHaveAccessibleName(
		"Not run, Base",
	);
	expect(within(await row(5)).getByRole("img")).toHaveAccessibleName(
		"Not run, Compare",
	);
	expect(within(await row(7)).getByRole("img")).toHaveAccessibleName(
		"Not run, current version",
	);
});

test("the panel lists every version, newest first", async () => {
	// Arrange
	versions = upTo(12);
	current = { ...current, version_id: "v12" };

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const shown = await rows();
	expect(shown).toHaveLength(12);
	expect(shown[0]).toHaveTextContent("v12");
	expect(shown[11]).toHaveTextContent("v1");
});

// Readouts

test("a version name beside Base or Compare opens that version, and Current opens the network", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v7` });

	// Assert
	await expectPair("v4", "v7");
	expect(
		readout("Base").getByRole("link", { name: "Open v4" }),
	).toHaveAttribute("href", `${HISTORY}/v4`);
	expect(
		readout("Compare").getByRole("link", { name: "Open v7" }),
	).toHaveAttribute("href", NETWORK);
	expect(
		screen.queryByRole("button", { name: /Restore/ }),
	).not.toBeInTheDocument();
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
	failing = false;
	await userEvent.click(panel().getByRole("button", { name: "Try again" }));
	expect(await rows()).toHaveLength(7);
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

test("a solve that settles adds its version as a new row and keeps the picks", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	runs = [
		getGetRunResponseMock({
			id: "r1",
			status: "running",
			started_at: new Date().toISOString(),
			network: { project: "gb", name: "zonal", version_id: "v7" },
		}),
	];
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v2&to=v5`,
	});
	expect(await rows()).toHaveLength(7);

	// Act
	runs = [{ ...(runs[0] as Run), status: "succeeded" }];
	versions = upTo(8);
	current = { ...current, version_id: "v8" };
	await act(() => vi.advanceTimersByTimeAsync(5000));

	// Assert
	await waitFor(async () => expect(await rows()).toHaveLength(8));
	expect(within(await row(8)).getByRole("img")).toHaveAccessibleName(
		"Not run, current version",
	);
	expect(searchOf(router)).toEqual({ from: "v2", to: "v5" });
	await expectPair("v2", "v5");
});
