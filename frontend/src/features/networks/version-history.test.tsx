import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	Capabilities,
	Network,
	NetworkVersion,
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
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import { RUN_POLL_MS } from "@/features/runs/constants";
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
import { holdElsewhere } from "@/test/web-locks";

const NETWORK = "/projects/gb/networks/zonal";

let current: Network;
let versions: NetworkVersion[];
let history: Capabilities["network_history"];
let mcp: boolean;
let sourceVersionFails: boolean;
let sourceVersionReads: number;

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

function version(number: number, status?: NetworkVersion["status"]) {
	return {
		version_id: `v${number}`,
		version_number: number,
		title: `Edit ${number}`,
		created_at: "2026-11-01T09:30:00Z",
		copied_from: null,
		status,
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
	mcp = false;
	sourceVersionFails = false;
	sourceVersionReads = 0;
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null ? current : { ...current, version_id: asked };
		}),
		getGetNetworkVersionMockHandler(({ params }) => {
			if (params.name === "Gone") sourceVersionReads += 1;
			if (sourceVersionFails)
				throw problem(404, "/problems/version-not-found", "No such version.");
			return { ...version(3), version_id: String(params.versionId) };
		}),
		getListNetworkVersionsMockHandler(({ params }) => ({
			items: params.name === "zonal" ? versions : [],
		})),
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
				is_available: mcp,
				reason: "configured",
				detail: "",
				allows_deletes: false,
			},
		})),
	);
});

async function card() {
	const title = await screen.findByRole("heading", {
		name: "Version history",
	});
	return within(title.closest("section") as HTMLElement);
}

async function rows() {
	const list = await (await card()).findByRole("list", {
		name: /^(Newest versions|Versions)$/,
	});
	return within(list).getAllByRole("listitem");
}

async function expectRows(...shown: [string, string][]) {
	const items = await rows();
	expect(items).toHaveLength(shown.length);
	shown.forEach(([number, title], index) => {
		const row = within(items[index] as HTMLElement);
		expect(row.getByText(number)).toBeVisible();
		expect(row.getByText(title)).toBeVisible();
	});
}

function linkOf(item: HTMLElement | undefined) {
	return item?.querySelector("a")?.getAttribute("href");
}

async function rowOf(number: number) {
	const items = await rows();
	return within(
		items.find(
			(item) => within(item).queryByText(`v${number}`) !== null,
		) as HTMLElement,
	);
}

function isBefore(first: HTMLElement, second: HTMLElement) {
	const where = first.compareDocumentPosition(second);
	return (where & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

function markOf(item: HTMLElement) {
	return within(item).getByRole("img").getAttribute("aria-label");
}

test("7 versions show v7, v6 and v5, then 4 more of 7 versions", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await expectRows(["v7", "Edit 7"], ["v6", "Edit 6"], ["v5", "Edit 5"]);
	expect((await card()).getByText("4 more · 7 versions")).toBeVisible();
});

test("with MCP on, a version another writer saves shows within one poll", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	mcp = true;
	versions = upTo(3);
	current = { ...current, version_id: "v3" };
	await renderWithRouter({ initialLocation: NETWORK });
	await expectRows(["v3", "Edit 3"], ["v2", "Edit 2"], ["v1", "Edit 1"]);

	// Act
	versions = upTo(4);
	current = { ...current, version_id: "v4" };
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

	// Assert
	await waitFor(() =>
		expectRows(["v4", "Edit 4"], ["v3", "Edit 3"], ["v2", "Edit 2"]),
	);
});

test("1 version shows its one row and 1 version", async () => {
	// Arrange
	versions = upTo(1);
	current = { ...current, version_id: "v1" };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await expectRows(["v1", "Edit 1"]);
	expect((await card()).getByText("1 version")).toBeVisible();
});

test("3 versions show all three and the count alone", async () => {
	// Arrange
	versions = upTo(3);
	current = { ...current, version_id: "v3" };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await rows()).toHaveLength(3);
	expect((await card()).getByText("3 versions")).toBeVisible();
});

test("a server without history has no Version history card", async () => {
	// Arrange
	history = {
		is_available: false,
		reason: "git-not-installed",
		detail: "Install git to keep history.",
	};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await screen.findByRole("heading", { name: "Network" });
	await waitFor(() =>
		expect(
			screen.queryByRole("heading", { name: "Version history" }),
		).not.toBeInTheDocument(),
	);
});

test("each row is marked by its version's status, and on the Overview the current one is ringed as shown", async () => {
	// Arrange
	versions = [
		...upTo(4),
		version(5, "failed"),
		version(6, "succeeded"),
		version(7, "not_run"),
	];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect((await rows()).map(markOf)).toEqual([
		"Not run, version shown",
		"Succeeded",
		"Failed",
	]);
});

test("a row opens that version read-only, and the current one opens the network", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const [newest, previous] = await rows();
	expect(linkOf(newest)).toBe(NETWORK);
	expect(linkOf(previous)).toBe(`${NETWORK}/versions/v6`);
	expect(
		(await card()).getByRole("link", { name: "Open history" }),
	).toHaveAttribute("href", `${NETWORK}/versions`);
});

test("an earlier version shows two newer and two older around it, then 2 more of 7 versions", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v4` });

	// Assert
	await expectRows(
		["v6", "Edit 6"],
		["v5", "Edit 5"],
		["v4", "Edit 4"],
		["v3", "Edit 3"],
		["v2", "Edit 2"],
	);
	expect((await card()).getByText("2 more · 7 versions")).toBeVisible();
});

test("an earlier version's list is named Versions, not Newest versions", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v4` });

	// Assert
	const body = await card();
	expect(
		await body.findByRole("list", { name: "Versions" }),
	).toBeInTheDocument();
	expect(
		body.queryByRole("list", { name: "Newest versions" }),
	).not.toBeInTheDocument();
});

test("the current version's list is named Newest versions", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await (await card()).findByRole("list", { name: "Newest versions" }),
	).toBeInTheDocument();
});

test("an early version shows the two newer and the one older there are, then 3 more of 7 versions", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v2` });

	// Assert
	await expectRows(
		["v4", "Edit 4"],
		["v3", "Edit 3"],
		["v2", "Edit 2"],
		["v1", "Edit 1"],
	);
	expect((await card()).getByText("3 more · 7 versions")).toBeVisible();
	const [newest] = await rows();
	expect(linkOf(newest)).toBe(`${NETWORK}/versions/v4`);
});

test("a recent version shows the one newer and two older there are, then 3 more of 7 versions", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v6` });

	// Assert
	await expectRows(
		["v7", "Edit 7"],
		["v6", "Edit 6"],
		["v5", "Edit 5"],
		["v4", "Edit 4"],
	);
	expect((await card()).getByText("3 more · 7 versions")).toBeVisible();
	const [newest] = await rows();
	expect(linkOf(newest)).toBe(NETWORK);
});

test("on an earlier version, Open history goes to History marking the version being viewed", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v6` });

	// Assert
	expect(
		(await card()).getByRole("link", { name: "Open history" }),
	).toHaveAttribute("href", `${NETWORK}/versions?version=v6`);
});

test("on the Overview, the network's current version is ringed and opens the network, even when a newer one exists", async () => {
	// Arrange
	versions = [...upTo(5), version(6, "not_run"), version(7, "succeeded")];
	current = { ...current, version_id: "v6" };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const [newest, edited] = await rows();
	expect(markOf(newest as HTMLElement)).toBe("Succeeded");
	expect(markOf(edited as HTMLElement)).toBe("Not run, version shown");
	expect(linkOf(newest)).toBe(`${NETWORK}/versions/v7`);
	expect(linkOf(edited)).toBe(NETWORK);
});

for (const [shown, newest] of [
	["v4", `${NETWORK}/versions/v6`],
	["v5", NETWORK],
] as const)
	test(`on ${shown}, the ring and "version shown" are on ${shown}'s row, and not on v7, the current version`, async () => {
		// Act
		await renderWithRouter({ initialLocation: `${NETWORK}/versions/${shown}` });

		// Assert
		const items = await rows();
		expect(items.map(markOf)).toEqual([
			"Not run",
			"Not run",
			"Not run, version shown",
			"Not run",
			"Not run",
		]);
		const ringed = items[2] as HTMLElement;
		expect(within(ringed).getByText(shown)).toBeVisible();
		expect(ringed.querySelector("a")?.getAttribute("aria-current")).toBe(
			"page",
		);
		expect(linkOf(items[0])).toBe(newest);
	});

test("on an earlier version only its own row is the current page", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v6` });

	// Assert
	const marked = (await rows()).map((row) =>
		row.querySelector("a")?.getAttribute("aria-current"),
	);
	expect(marked).toEqual([null, "page", null, null]);
});

test("a version from an earlier day shows its day and month", async () => {
	// Arrange
	versions = [
		{ ...version(1), created_at: new Date(2026, 10, 1, 12).toISOString() },
	];
	current = { ...current, version_id: "v1" };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const [row] = await rows();
	expect(within(row as HTMLElement).getByText("1 Nov")).toBeVisible();
});

test("a version from today shows its time", async () => {
	// Arrange
	versions = [{ ...version(1), created_at: new Date().toISOString() }];
	current = { ...current, version_id: "v1" };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const [row] = await rows();
	expect(within(row as HTMLElement).getByText(/^\d{2}:\d{2}$/)).toBeVisible();
});

test("a copy names the network and version it was copied from, on top, linked to that version", async () => {
	// Arrange
	versions = [
		{
			...version(1),
			copied_from: {
				project: "aurelia",
				network: "High wind 2030",
				version_id: "s3",
			},
		},
		version(2),
	];
	current = { ...current, version_id: "v2" };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const box = await card();
	expect(await box.findByText("v3")).toBeVisible();
	const source = box.getByRole("link", { name: "High wind 2030" });
	expect(source.parentElement).toHaveTextContent(
		"Copied from High wind 2030v3",
	);
	expect(source).toHaveAttribute(
		"href",
		"/projects/aurelia/networks/High%20wind%202030/versions/s3",
	);
});

test("a copy whose source version cannot be read still names the network", async () => {
	// Arrange
	sourceVersionFails = true;
	versions = [
		{
			...version(1),
			copied_from: { project: "aurelia", network: "Gone", version_id: "s3" },
		},
	];
	current = { ...current, version_id: "v1" };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(() => expect(sourceVersionReads).toBe(1));
	const box = await card();
	const source = await box.findByRole("link", { name: "Gone" });
	expect(source.parentElement).toHaveTextContent(/^Copied from Gone$/);
});

test("a failed read of the versions shows the problem and Try again inside the card", async () => {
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
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const box = await card();
	expect(await box.findByText("History is down.")).toBeVisible();
	failing = false;
	await userEvent.click(box.getByRole("button", { name: "Try again" }));
	expect(await rows()).toHaveLength(3);
});

test("an earlier version's row offers Restore to the left of Changes", async () => {
	// Arrange
	versions = upTo(7).map((each, index) =>
		index === 0 ? each : { ...each, parent_version_id: `v${index}` },
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });
	await expectRows(["v7", "Edit 7"], ["v6", "Edit 6"], ["v5", "Edit 5"]);

	// Assert
	const row = await rowOf(6);
	const restore = row.getByRole("button", { name: "Restore v6, Edit 6" });
	const changes = row.getByRole("link", { name: "Changes in v6, Edit 6" });
	expect(isBefore(restore, changes)).toBe(true);
});

test("Restore on an earlier version's row opens its confirmation", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await expectRows(["v7", "Edit 7"], ["v6", "Edit 6"], ["v5", "Edit 5"]);

	// Act
	await userEvent.click(
		(await rowOf(6)).getByRole("button", { name: "Restore v6, Edit 6" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: /^Restore v/ }),
	);
	expect(dialog.getByRole("button", { name: "Restore" })).toBeVisible();
});

test("the current version's row offers no Restore", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });
	await expectRows(["v7", "Edit 7"], ["v6", "Edit 6"], ["v5", "Edit 5"]);

	// Assert
	expect(
		(await rowOf(7)).queryByRole("button", { name: /^Restore/ }),
	).toBeNull();
});

test("a reader is offered no Restore on a row", async () => {
	// Arrange
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	await renderWithRouter({ initialLocation: NETWORK });
	await expectRows(["v7", "Edit 7"], ["v6", "Edit 6"], ["v5", "Edit 5"]);
	await screen.findByText("Editing in another tab");

	// Assert
	expect(
		(await rowOf(6)).queryByRole("button", { name: /^Restore/ }),
	).toBeNull();
});

test("the first version's row offers Restore and no Changes", async () => {
	// Arrange
	versions = upTo(2);
	current = { ...current, version_id: "v2" };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });
	await expectRows(["v2", "Edit 2"], ["v1", "Edit 1"]);

	// Assert
	const row = await rowOf(1);
	expect(row.getByRole("button", { name: "Restore v1, Edit 1" })).toBeVisible();
	expect(row.queryByRole("link", { name: /^Changes/ })).toBeNull();
});
