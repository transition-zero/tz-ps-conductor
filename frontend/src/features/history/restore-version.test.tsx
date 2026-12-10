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
	getRestoreNetworkVersionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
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
const HISTORY = `${NETWORK}/versions`;
const EARLIER = `${NETWORK}/versions/v3`;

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

// Each restore writes the next version on top, as the server does.
function restoreSucceeds() {
	const sent: { ifMatch: string | null; versionId: string }[] = [];
	server.use(
		getRestoreNetworkVersionMockHandler(({ request, params }) => {
			sent.push({
				ifMatch: request.headers.get("If-Match"),
				versionId: String(params.versionId),
			});
			const restored = versions.find(
				(each) => each.version_id === String(params.versionId),
			);
			const written = {
				...version(versions.length + 1),
				title: `Restore v${restored?.version_number}: ${restored?.title}`,
				restored_from: String(params.versionId),
			};
			versions = [...versions, written];
			current = { ...current, version_id: written.version_id };
			return written;
		}),
	);
	return sent;
}

async function restoreButton(number: number) {
	const list = await screen.findByRole("list", { name: "Versions" });
	return within(list).getByRole("button", {
		name: `Restore v${number}, Edit ${number}`,
	});
}

function searchOf(router: { state: { location: { search: unknown } } }) {
	return router.state.location.search;
}

function readout(side: "Base" | "Compare") {
	const term = screen
		.getAllByRole("term")
		.find((each) => each.textContent === side);
	return within(term?.parentElement as HTMLElement);
}

async function expectPair(base: string, compare: string) {
	for (const [side, shown] of [
		["Base", base],
		["Compare", compare],
	] as const) {
		await waitFor(() =>
			expect(
				readout(side).getByRole("link", { name: `Open zonal ${shown}` }),
			).toBeVisible(),
		);
	}
}

async function confirmRestore(number: number) {
	await userEvent.click(await restoreButton(number));
	const dialog = within(await screen.findByRole("dialog"));
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Restore" })).toBeEnabled(),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));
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
		getGetNetworkVersionMockHandler(({ params }) => {
			const asked = String(params.versionId);
			return (
				versions.find((each) => each.version_id === asked) ?? {
					...version(3),
					version_id: asked,
				}
			);
		}),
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
		getListRunsMockHandler(page([])),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler(() => {
			const kept = {
				is_available: true,
				reason: "configured",
				detail: "",
			} as const;
			return {
				network_history: kept,
				run_measures: kept,
				network_files: { ...kept, formats: [] },
				workflow_runs: kept,
				mcp_server: { ...kept, allows_deletes: false },
			};
		}),
	);
});

test("every earlier version's row offers Restore, and the current version's row does not", async () => {
	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	expect(await restoreButton(4)).toBeVisible();
	expect(await restoreButton(1)).toBeVisible();
	const list = await screen.findByRole("list", { name: "Versions" });
	expect(
		within(list).queryByRole("button", { name: "Restore v7, Edit 7" }),
	).toBeNull();
});

test("Restore on v4 writes a new version on top of the current one and keeps the page on History", async () => {
	// Arrange
	const sent = restoreSucceeds();
	const { router } = await renderWithRouter({ initialLocation: HISTORY });

	// Act
	await confirmRestore(4);

	// Assert
	expect(await screen.findByText("Saved v8")).toBeVisible();
	expect(sent).toEqual([{ ifMatch: '"v7"', versionId: "v4" }]);
	await waitFor(() =>
		expect(searchOf(router)).toEqual({ from: "v4", to: "v8" }),
	);
	expect(router.state.location.pathname).toBe(HISTORY);
});

test("after a restore the page compares v4 with the version written from it", async () => {
	// Arrange
	restoreSucceeds();
	const { router } = await renderWithRouter({ initialLocation: HISTORY });

	// Act
	await confirmRestore(4);

	// Assert
	await expectPair("v4", "v8");
	expect(searchOf(router)).toEqual({ from: "v4", to: "v8" });
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a reader is offered no Restore", async () => {
	// Arrange
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	await renderWithRouter({ initialLocation: HISTORY });

	// Assert
	const list = await screen.findByRole("list", { name: "Versions" });
	await screen.findByText("Editing in another tab");
	expect(
		within(list).queryByRole("button", { name: "Restore v4, Edit 4" }),
	).toBeNull();
});

test("a Restore opened on History closes when Back leaves the page, and restores nothing", async () => {
	// Arrange
	const sent = restoreSucceeds();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await act(async () => router.navigate({ href: HISTORY }));
	await userEvent.click(await restoreButton(4));
	await screen.findByRole("dialog", { name: "Restore v4?" });

	// Act
	await act(async () => router.history.back());
	await waitFor(() => expect(router.state.location.pathname).toBe(NETWORK));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Restore v/ })).toBeNull(),
	);
	expect(sent).toEqual([]);
});

test("a confirmed restore keeps its confirmation open while Back leaves the page", async () => {
	// Arrange
	const release: (() => void)[] = [];
	server.use(
		getRestoreNetworkVersionMockHandler(async ({ params }) => {
			await new Promise<void>((resolve) => release.push(resolve));
			const written = {
				...version(versions.length + 1),
				restored_from: String(params.versionId),
			};
			versions = [...versions, written];
			current = { ...current, version_id: written.version_id };
			return written;
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await act(async () => router.navigate({ href: HISTORY }));
	await confirmRestore(4);
	await waitFor(() => expect(release).toHaveLength(1));

	// Act
	await act(async () => router.history.back());
	await waitFor(() => expect(router.state.location.pathname).toBe(NETWORK));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Restore v4?" }),
	);
	expect(dialog.getByRole("button", { name: "Restore" })).toBeDisabled();
	await act(async () => {
		release[0]?.();
	});
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Restore v/ })).toBeNull(),
	);
});

test("a restore that fails after Back keeps its confirmation open and shows the refusal", async () => {
	// Arrange
	const release: (() => void)[] = [];
	server.use(
		getRestoreNetworkVersionMockHandler(async () => {
			await new Promise<void>((resolve) => release.push(resolve));
			throw HttpResponse.json(
				{
					type: "/problems/storage-unavailable",
					title: "Refused",
					status: 503,
					detail: "The warehouse is down.",
				},
				{
					status: 503,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await act(async () => router.navigate({ href: HISTORY }));
	await confirmRestore(4);
	await waitFor(() => expect(release).toHaveLength(1));
	await act(async () => router.history.back());
	await waitFor(() => expect(router.state.location.pathname).toBe(NETWORK));

	// Act
	await act(async () => {
		release[0]?.();
	});

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Restore v4?" }),
	);
	expect(await dialog.findByText("The warehouse is down.")).toBeVisible();
});

test("a restore started on History leaves an earlier version's page where it is", async () => {
	// Arrange
	const release: (() => void)[] = [];
	server.use(
		getRestoreNetworkVersionMockHandler(async ({ params }) => {
			await new Promise<void>((resolve) => release.push(resolve));
			const written = {
				...version(versions.length + 1),
				restored_from: String(params.versionId),
			};
			versions = [...versions, written];
			current = { ...current, version_id: written.version_id };
			return written;
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: EARLIER });
	await screen.findByRole("button", { name: "Restore this version…" });
	await act(async () => router.navigate({ href: HISTORY }));
	await screen.findByRole("button", { name: "Restore v4, Edit 4" });
	await confirmRestore(4);
	await waitFor(() => expect(release).toHaveLength(1));
	await act(async () => router.history.back());
	await waitFor(() => expect(router.state.location.pathname).toBe(EARLIER));

	// Act
	await act(async () => {
		release[0]?.();
	});

	// Assert
	expect(await screen.findByText("Saved v8")).toBeVisible();
	expect(router.state.location.pathname).toBe(EARLIER);
});
