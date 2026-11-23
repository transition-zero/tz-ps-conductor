import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import { getCompareNetworkVersionsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { network, version } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const HISTORY: NetworkVersion[] = [
	version(4, "results of run 3f2a91c4", {
		version_id: "v-4",
		parent_version_id: "v-3",
		created_at: "2026-10-07T18:06:00Z",
	}),
	version(3, "Edit 3 generators", {
		version_id: "v-3",
		parent_version_id: "v-2",
		created_at: "2026-10-07T17:58:00Z",
	}),
	version(2, "Solar profiles refreshed", {
		version_id: "v-2",
		parent_version_id: "v-1",
		created_at: "2026-10-05T09:00:00Z",
	}),
	version(1, "create network", {
		version_id: "v-1",
		created_at: "2026-10-04T09:00:00Z",
	}),
];

const RESTORED = version(5, "Restore v2: Solar profiles refreshed", {
	version_id: "v-5",
	parent_version_id: "v-4",
	created_at: "2026-10-08T09:00:00Z",
});

const OTHER_SAVE = version(5, "Edit 1 generator", {
	version_id: "v-5-other",
	parent_version_id: "v-4",
	created_at: "2026-10-08T08:59:00Z",
});

const NETWORK_PAGE = "/projects/Iberia 2035/networks/iberia-base";
const VERSIONS_PAGE = "/projects/Iberia%202035/networks/iberia-base/versions";
const COMPARE_PATH =
	"/projects/Iberia 2035/networks/iberia-base/versions/compare";

interface Restore {
	versionId: string;
	ifMatch: string | null;
	body: unknown;
}

// Each answer is used once, in order; the last one repeats.
function arrange(
	answers: (() => Response | NetworkVersion)[] = [() => RESTORED],
) {
	const state = {
		sent: [] as Restore[],
		reads: { network: 0, versions: 0 },
		head: HISTORY,
	};
	server.use(
		http.get("*/projects/:project/networks/:name", () => {
			state.reads.network += 1;
			const [current] = state.head;
			return HttpResponse.json(
				network("Iberia 2035", "iberia-base", {
					version_id: current?.version_id,
				}),
			);
		}),
		http.get("*/projects/:project/networks/:name/versions", () => {
			state.reads.versions += 1;
			return HttpResponse.json({ items: state.head });
		}),
		http.post(
			"*/projects/:project/networks/:name/versions/:versionId\\:restore",
			async ({ params, request }) => {
				const text = await request.text();
				state.sent.push({
					versionId: String(params.versionId),
					ifMatch: request.headers.get("If-Match"),
					body: text === "" ? undefined : JSON.parse(text),
				});
				const answer = answers[Math.min(state.sent.length, answers.length) - 1];
				const answered = answer?.() ?? RESTORED;
				if (answered instanceof Response) {
					return answered;
				}
				state.head = [answered, ...state.head];
				return HttpResponse.json(answered);
			},
		),
	);
	return state;
}

async function rowOf(id: string) {
	const list = await screen.findByRole("list", { name: "Versions" });
	const row = within(list)
		.getAllByRole("listitem")
		.find((item) => item.dataset.versionId === id);
	if (row === undefined) {
		throw new Error(`no row for ${id}`);
	}
	return row;
}

async function openRestore(id: string) {
	await userEvent.click(
		within(await rowOf(id)).getByRole("button", { name: "Restore…" }),
	);
	return screen.findByRole("dialog");
}

test("restore from a row posts the default title with the current version's If-Match, toasts and opens the network", async () => {
	// Arrange
	const state = arrange();
	const { router } = await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const dialog = within(await openRestore("v-2"));
	const before = { ...state.reads };

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore as v5" }));

	// Assert
	expect(await screen.findByText("Restored v2 as v5.")).toBeVisible();
	expect(state.sent).toEqual([
		{
			versionId: "v-2",
			ifMatch: '"v-4"',
			body: { title: "Restore v2: Solar profiles refreshed" },
		},
	]);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(NETWORK_PAGE),
	);
	expect(screen.queryByRole("dialog")).toBeNull();
	await waitFor(() => {
		expect(state.reads.network).toBeGreaterThan(before.network);
		expect(state.reads.versions).toBeGreaterThan(before.versions);
	});
	expect(
		await screen.findByRole("link", {
			name: "v5 Restore v2: Solar profiles refreshed",
		}),
	).toBeVisible();
});

test("the dialog names the version, warns, and sends the title and description as written", async () => {
	// Arrange
	const state = arrange();
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const element = await openRestore("v-3");
	const dialog = within(element);
	const title = dialog.getByRole("textbox", { name: "Title" });

	// Act
	const shown = {
		heading: dialog.getByRole("heading").textContent,
		title: (title as HTMLInputElement).value,
	};
	await userEvent.clear(title);
	await userEvent.type(title, "Back to the 3-generator edit");
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description" }),
		"The run's version was wrong.",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Restore as v5" }));

	// Assert
	expect(shown).toEqual({
		heading: "Restore v3?",
		title: "Restore v3: Edit 3 generators",
	});
	expect(element).toHaveTextContent(/results are cleared/);
	expect(element).toHaveTextContent(/draft .* will need re-applying/);
	await waitFor(() =>
		expect(state.sent.map(({ body }) => body)).toEqual([
			{
				title: "Back to the 3-generator edit",
				description: "The run's version was wrong.",
			},
		]),
	);
});

test("two clicks before the dialog re-renders restore once, and the confirm is disabled while it posts", async () => {
	// Arrange
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const state = arrange();
	server.use(
		http.post(
			"*/projects/:project/networks/:name/versions/:versionId\\:restore",
			async ({ params, request }) => {
				state.sent.push({
					versionId: String(params.versionId),
					ifMatch: request.headers.get("If-Match"),
					body: await request.json(),
				});
				await held;
				state.head = [RESTORED, ...state.head];
				return HttpResponse.json(RESTORED);
			},
		),
	);
	const { router } = await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const dialog = within(await openRestore("v-2"));
	const confirm = dialog.getByRole("button", { name: "Restore as v5" });

	// Act
	await act(async () => {
		confirm.click();
		confirm.click();
	});

	// Assert
	await waitFor(() => expect(confirm).toBeDisabled());
	release();
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(NETWORK_PAGE),
	);
	expect(state.sent).toHaveLength(1);
});

test("a stale If-Match says the network moved on, refreshes it, and restores on top of the new current version", async () => {
	// Arrange
	const state = arrange([
		() => {
			state.head = [OTHER_SAVE, ...state.head];
			return problemResponse(
				412,
				"precondition-failed",
				"The network is no longer at v-4.",
			);
		},
		() => ({ ...RESTORED, version_id: "v-6", version_number: 6 }),
	]);
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const element = await openRestore("v-2");
	const dialog = within(element);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore as v5" }));

	// Assert
	expect(
		await dialog.findByText(/saved a newer version since you opened this/),
	).toBeVisible();
	const again = await dialog.findByRole("button", { name: "Restore as v6" });
	await userEvent.click(again);
	expect(await screen.findByText("Restored v2 as v6.")).toBeVisible();
	expect(state.sent.map(({ ifMatch }) => ifMatch)).toEqual([
		'"v-4"',
		'"v-5-other"',
	]);
});

test("compare with current first opens the comparison of that version with the current one", async () => {
	// Arrange
	const state = arrange();
	server.use(getCompareNetworkVersionsMockHandler());
	const { router } = await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const dialog = within(await openRestore("v-2"));

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Compare with current first" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(COMPARE_PATH),
	);
	expect(router.state.location.search).toEqual({ from: "v-2", to: "v-4" });
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(state.sent).toEqual([]);
});

test("the current version offers no restore", async () => {
	// Arrange
	arrange();

	// Act
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });

	// Assert
	expect(
		within(await rowOf("v-4")).queryByRole("button", { name: "Restore…" }),
	).toBeNull();
	for (const id of ["v-3", "v-2", "v-1"]) {
		expect(
			within(await rowOf(id)).getByRole("button", { name: "Restore…" }),
		).toBeVisible();
	}
});

test("restore from the comparison's header restores the version compared from", async () => {
	// Arrange
	const state = arrange();
	const [v4, , v2] = HISTORY;
	if (v4 === undefined || v2 === undefined) {
		throw new Error("history");
	}
	server.use(
		getCompareNetworkVersionsMockHandler({
			from: v2,
			to: v4,
			timesteps: {
				changed: false,
				from: { count: 0, first: null, last: null },
				to: { count: 0, first: null, last: null },
			},
			description: { changed: false, from: "", to: "" },
			components: {},
			series: { added: [], removed: [], changed: [] },
			constraints: { added: [], removed: [], changed: [] },
			derived_values: { added: [], removed: [], changed: [] },
			snapshot_weightings: { changed: false, weightings: [] },
			summary: { added: 0, removed: 0, changed: 0 },
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${VERSIONS_PAGE}/compare?from=v-2&to=v-4`,
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore v2…" }),
	);
	const dialog = within(await screen.findByRole("dialog"));
	const offersCompare =
		dialog.queryByRole("button", { name: "Compare with current first" }) !==
		null;
	await userEvent.click(dialog.getByRole("button", { name: "Restore as v5" }));

	// Assert
	expect(await screen.findByText("Restored v2 as v5.")).toBeVisible();
	expect(state.sent).toEqual([
		{
			versionId: "v-2",
			ifMatch: '"v-4"',
			body: { title: "Restore v2: Solar profiles refreshed" },
		},
	]);
	expect(offersCompare).toBe(false);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(NETWORK_PAGE),
	);
});

test("a restore sends version_restored once, after the server took it and not for a stale first try", async () => {
	// Arrange
	const track = startUserpilot();
	const state = arrange([
		() => {
			state.head = [OTHER_SAVE, ...state.head];
			return problemResponse(
				412,
				"precondition-failed",
				"The network is no longer at v-4.",
			);
		},
		() => ({ ...RESTORED, version_id: "v-6", version_number: 6 }),
	]);
	await renderWithRouter({ initialLocation: VERSIONS_PAGE });
	const dialog = within(await openRestore("v-2"));
	await userEvent.click(dialog.getByRole("button", { name: "Restore as v5" }));
	await dialog.findByText(/saved a newer version since you opened this/);
	expect(track).not.toHaveBeenCalled();

	// Act
	await userEvent.click(
		await dialog.findByRole("button", { name: "Restore as v6" }),
	);

	// Assert
	await screen.findByText("Restored v2 as v6.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("version_restored");
});
