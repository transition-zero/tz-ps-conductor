import type { Query } from "@tanstack/react-query";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBatch,
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
	getGetNetworkVersionMockHandler,
	getUpdateNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { axisFingerprint } from "@/features/drafts/series-draft";
import {
	DRAFT_STORE,
	draftKey,
	draftLife,
	draftsSettled,
	forgetLoadedDrafts,
	updateDraft,
} from "@/features/drafts/store";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { arrange, field, NETWORK } from "@/test/components";
import {
	abortIndexedDbCommits,
	deleteInIndexedDb,
	failIndexedDbReads,
	holdIndexedDbReads,
	indexedDbReads,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { holdElsewhere, withoutWebLocks } from "@/test/web-locks";

const KEY = draftKey("gb", "zonal");
const LOCK = "conductor.draft/gb/zonal";
const BATCH = "*/projects/:project/networks/:name/components\\:batch";
const NUMBERS: Record<string, number> = { v7: 3, v8: 4, v9: 5 };

const FIELDS: FieldDescription[] = [
	field("carrier", { value_type: "string", rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
];

// The generators as v8 holds them: Z1 gas raised to 1800 there, Z2 wind already
// solar, and Z3 coal deleted.
const AT_V8 = [
	{ component_type: "Generator", name: "Z1 gas", carrier: "gas", p_nom: 1800 },
	{
		component_type: "Generator",
		name: "Z2 wind",
		carrier: "solar",
		p_nom: 900,
	},
] as ComponentBody[];

const update = (name: string, patch: object, before: object) => ({
	op: "update",
	type: "generators",
	name,
	patch,
	before,
});

const RAISE_Z1 = update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 });

let current: string;
let batches: { body: ComponentBatch; ifMatch: string | null }[];

beforeEach(() => {
	current = "v7";
	batches = [];
	serve();
});

function serve(arrangement: Parameters<typeof arrange>[0] = {}) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: AT_V8 },
		...arrangement,
	});
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: current,
				status: "not_run",
				timesteps: [],
				component_counts: { generators: 2 },
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) => ({
			version_id: String(params.versionId),
			version_number: NUMBERS[String(params.versionId)] ?? 1,
			title: "A version",
			created_at: "2026-11-01T09:30:00Z",
			copied_from: null,
			parent_version_id: null,
			status: "not_run",
		})),
		// No component holds a series, at any version.
		getGetNetworkSeriesMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? current,
			timesteps: [],
			series: {},
		})),
		http.post(BATCH, async ({ request }) => {
			batches.push({
				body: (await request.json()) as ComponentBatch,
				ifMatch: request.headers.get("If-Match"),
			});
			current = "v9";
			return HttpResponse.json({
				version_id: "v9",
				components: [],
				warnings: [],
				removed: [],
			});
		}),
	);
}

function storeDraft(entries: unknown[]) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries,
		series: {},
	});
}

async function open() {
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	return rendered;
}

const band = () => screen.findByRole("region", { name: "Draft behind" });
// A dialog opened after the band hides it from the accessibility tree, and its name
// with it.
const bandBehindDialog = () => screen.findByLabelText("Draft behind");

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

test("a version bump makes the draft stale: the chip turns red, the band shows and Discard leaves the tab row", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	const { queryClient } = await open();
	await screen.findByRole("button", {
		name: /^V3 · Draft · 1 change/,
	});
	expect(screen.queryByRole("region", { name: "Draft behind" })).toBeNull();

	// Act
	current = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	const shown = within(await band());
	expect(
		await shown.findByText("Your 1 change is on v3. v4 is the latest."),
	).toBeVisible();
	expect(shown.getByRole("button", { name: "Discard" })).toBeVisible();
	expect(
		shown.getByRole("button", { name: "Move changes to v4…" }),
	).toBeVisible();
	const chip = await screen.findByRole("button", {
		name: "V3 · Draft behind, open versions",
	});
	expect(chip).toHaveTextContent("V3 · Draft behind");
	expect(screen.getAllByRole("button", { name: "Discard" })).toHaveLength(1);
});

test("a reader's stale draft keeps its message, with Take over in place of Re-apply and Discard, in the band and the version chip", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	holdElsewhere(LOCK);

	// Act
	await open();
	const shown = within(await band());

	// Assert
	expect(
		await shown.findByText("Your 1 change is on v3. v4 is the latest."),
	).toBeVisible();
	expect(shown.getByRole("button", { name: "Take over" })).toBeVisible();
	expect(shown.queryByRole("button", { name: "Discard" })).toBeNull();
	expect(shown.queryByRole("button", { name: /Re-apply/ })).toBeNull();
	await userEvent.click(
		screen.getByRole("button", { name: "V3 · Draft behind, open versions" }),
	);
	expect(
		await screen.findByRole("menuitem", { name: "Take over" }),
	).toBeVisible();
	expect(screen.queryByRole("menuitem", { name: /Re-apply/ })).toBeNull();
	expect(screen.queryByRole("menuitem", { name: "Discard" })).toBeNull();
});

test("a reader that hears a save reads the cleared draft before the new version, so no Stale band shows", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	holdElsewhere(LOCK);
	await open();
	await screen.findByText("Editing in another tab");
	await screen.findByRole("button", { name: /^V3 · Draft · 1 change/ });
	const channel = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => channel.close());
	const release = holdIndexedDbReads();

	// Act
	deleteInIndexedDb("conductor", DRAFT_STORE, KEY);
	current = "v8";
	channel.postMessage(KEY);
	channel.postMessage({ kind: "saved", key: KEY });
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

	// Assert
	expect(screen.queryByRole("region", { name: "Stale draft" })).toBeNull();
	release();
	expect(await screen.findByRole("button", { name: /^V4/ })).toBeVisible();
	expect(screen.queryByRole("region", { name: "Stale draft" })).toBeNull();
});

// A reader that heard the writer save, its draft unreadable, with the network reads
// counted.
async function hearSaveUnreadable() {
	storeDraft([RAISE_Z1]);
	holdElsewhere(LOCK);
	await open();
	await screen.findByText("Editing in another tab");
	await screen.findByRole("button", { name: /^V3 · Draft · 1 change/ });
	const reads = { versions: 0 };
	const count = ({ request }: { request: Request }) => {
		if (new URL(request.url).pathname === "/api/projects/gb/networks/zonal")
			reads.versions += 1;
	};
	server.events.on("request:start", count);
	onTestFinished(() => server.events.removeListener("request:start", count));
	const channel = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => channel.close());
	const stopFailing = failIndexedDbReads();
	onTestFinished(stopFailing);
	const before = indexedDbReads();
	deleteInIndexedDb("conductor", DRAFT_STORE, KEY);
	current = "v8";
	channel.postMessage(KEY);
	channel.postMessage({ kind: "saved", key: KEY });
	await waitFor(() => expect(indexedDbReads()).toBeGreaterThan(before));
	return { reads, stopFailing };
}

test("a reader that hears a save while the draft cannot be read keeps the old version and draft in view", async () => {
	// Arrange
	const { reads } = await hearSaveUnreadable();

	// Act
	await act(async () => new Promise((resolve) => setTimeout(resolve, 900)));

	// Assert
	expect(reads.versions).toBe(0);
	expect(
		screen.getByRole("button", { name: /^V3 · Draft · 1 change/ }),
	).toBeVisible();
	expect(screen.queryByRole("region", { name: "Stale draft" })).toBeNull();
});

test("a reader whose read of the cleared draft recovers shows the new version, with no Stale band", async () => {
	// Arrange
	const { reads, stopFailing } = await hearSaveUnreadable();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
	expect(reads.versions).toBe(0);

	// Act
	stopFailing();

	// Assert
	expect(await screen.findByRole("button", { name: /^V4/ })).toBeVisible();
	expect(screen.queryByRole("region", { name: "Stale draft" })).toBeNull();
});

test("Save is blocked while the draft is stale: neither Save and solve nor Solve shows, and ⌘S opens Re-apply", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	await open();
	await band();
	expect(screen.queryByRole("button", { name: "Save and solve" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Save version" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Solve" })).toBeNull();

	// Act
	fireEvent.keyDown(window, { key: "s", ctrlKey: true });

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Move your changes to v4" }),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
	expect(batches).toEqual([]);
});

test("a Save dialog whose draft goes stale while it is open closes and opens Re-apply", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	const { queryClient } = await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	await screen.findByRole("dialog", { name: "Save a new version" });

	// Act
	current = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Move your changes to v4" }),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
	expect(await bandBehindDialog()).toBeVisible();
	expect(batches).toEqual([]);
});

test("another tab's version shows the draft stale once this tab is back in focus", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	await open();
	await screen.findByRole("button", {
		name: /^V3 · Draft · 1 change/,
	});

	// Act
	current = "v8";
	act(() => {
		window.dispatchEvent(new Event("visibilitychange"));
	});

	// Assert
	expect(await band()).toBeVisible();
});

test("Re-apply replays the draft on the new version, yours winning a clash, and Save then sends the rebased batch", async () => {
	// Arrange
	current = "v8";
	storeDraft([
		RAISE_Z1,
		update("Z2 wind", { carrier: "solar" }, { carrier: "wind" }),
		update("Z3 coal", { p_nom: 10 }, { p_nom: 400 }),
	]);
	await open();
	await userEvent.click(
		within(await band()).getByRole("button", { name: "Move changes to v4…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Move your changes to v4" }),
	);
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	await waitFor(() =>
		expect(dialog.getByText(/Moving copies them/)).toHaveTextContent(
			"v4 was saved after your draft started. Your 3 changes were drafted on v3. Moving copies them onto v4; where both changed the same field, yours wins.",
		),
	);
	expect(
		changes.getByText("p_nom: 1,600 → 2,000 · v4 has 1,800"),
	).toBeVisible();
	expect(changes.getByText("already so in v4")).toBeVisible();
	expect(changes.getByText("no longer in v4")).toBeVisible();
	expect(dialog.queryByText(/field was also changed/)).toBeNull();
	const reapply = dialog.getByRole("button", { name: "Move to v4" });
	expect(reapply).toBeDisabled();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop Z3 coal" }));
	await userEvent.click(reapply);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Move your changes to v4" }),
		).toBeNull(),
	);
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(
		screen.getByText("Z1 gas.p_nom was 1,800 in v4; yours wins."),
	).toBeVisible();
	expect(screen.queryByRole("region", { name: "Draft behind" })).toBeNull();
	expect(
		await screen.findByRole("button", {
			name: /^V4 · Draft · 1 change/,
		}),
	).toBeVisible();
	expect(await stored()).toMatchObject({
		baseVersion: "v8",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1800 })],
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(save.getByRole("button", { name: "Save v5" }));
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]).toEqual({
		ifMatch: '"v8"',
		body: {
			title: "Edit 1 generator",
			operations: [
				{
					op: "update",
					type: "generators",
					name: "Z1 gas",
					body: { p_nom: 2000 },
				},
			],
		},
	});
});

test.each([
	[412, "/problems/precondition-failed"],
	[409, "/problems/version-conflict"],
])(
	"a save refused with %s because the network moved on shows the draft stale and opens Re-apply",
	async (status, type) => {
		// Arrange
		storeDraft([RAISE_Z1]);
		server.use(
			http.post(BATCH, () => {
				current = "v8";
				return HttpResponse.json(
					{ type, title: "Changed", status, detail: "The network changed." },
					{ status },
				);
			}),
		);
		await open();
		await userEvent.click(
			await screen.findByRole("button", { name: "Save version" }),
		);
		const save = within(
			await screen.findByRole("dialog", { name: "Save a new version" }),
		);

		// Act
		await userEvent.click(save.getByRole("button", { name: "Save v4" }));

		// Assert
		expect(
			await screen.findByRole("dialog", {
				name: "Move your changes to v4",
			}),
		).toBeVisible();
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull();
		expect(await bandBehindDialog()).toBeVisible();
		expect(await stored()).toMatchObject({ baseVersion: "v7" });
	},
);

test("a refusal's mark stays through a stale answer and the band, and goes once Re-apply moves the draft", async () => {
	// Arrange
	const refused = "p_nom must be at most 1900.";
	let tries = 0;
	server.use(
		http.post(BATCH, () => {
			tries += 1;
			if (tries === 1) {
				return HttpResponse.json(
					{
						type: "/problems/invalid-component-attributes",
						title: "Invalid component attributes",
						status: 422,
						detail: "One component is invalid.",
						errors: [{ location: "operations[0].p_nom", message: refused }],
					},
					{ status: 422 },
				);
			}
			current = "v8";
			return HttpResponse.json(
				{
					type: "/problems/precondition-failed",
					title: "Changed",
					status: 412,
					detail: "The network changed.",
				},
				{ status: 412 },
			);
		}),
	);
	storeDraft([RAISE_Z1]);
	await open();
	const openSave = async () => {
		await userEvent.click(
			await screen.findByRole("button", { name: "Save version" }),
		);
		return within(
			await screen.findByRole("dialog", { name: "Save a new version" }),
		);
	};
	const first = await openSave();
	await userEvent.click(first.getByRole("button", { name: "Save v4" }));
	await first.findByRole("list", { name: "Refused changes" });
	await userEvent.click(first.getByRole("button", { name: "Keep editing" }));
	const mark = () =>
		within(screen.getByTestId(gridTestId.cell("Z1 gas", "p_nom"))).queryByTitle(
			refused,
		);
	expect(mark()).toBeInTheDocument();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z2 wind", "carrier")),
	);
	const carrier = await screen.findByRole("textbox", {
		name: "Carrier of Z2 wind",
	});
	await userEvent.clear(carrier);
	await userEvent.type(carrier, "wind{Enter}");
	await stored();
	const second = await openSave();
	await userEvent.click(second.getByRole("button", { name: "Save v4" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Move your changes to v4" }),
	);
	expect(await bandBehindDialog()).toBeVisible();
	expect(mark()).toBeInTheDocument();
	await dialog.findByRole("list", { name: "Changes to move" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	await waitFor(() => expect(mark()).toBeNull());
	expect(await stored()).toMatchObject({ baseVersion: "v8" });
});

const SERIES = { generators: { p_nom: { "Z2 wind": { "0": "0.5" } } } };

test("a save whose series were read at a newer version shows the draft stale and opens Re-apply", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: SERIES,
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			current = "v8";
			return { version_id: "v8", timesteps: [], series: {} };
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);

	// Act
	await userEvent.click(save.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Move your changes to v4" }),
	).toBeVisible();
	expect(await bandBehindDialog()).toBeVisible();
	expect(batches).toEqual([]);
});

test("Re-apply carries the draft's series onto the new version", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1800 })],
		series: SERIES,
	});
	await open();
	await userEvent.click(
		within(await band()).getByRole("button", { name: "Move changes to v4…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Move your changes to v4" }),
	);
	await dialog.findByRole("list", { name: "Changes to move" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(screen.getByText("No clashes.")).toBeVisible();
	expect(await stored()).toMatchObject({
		baseVersion: "v8",
		series: SERIES,
		seriesBaseAxis: { count: 0 },
	});
});

// Re-applies the draft, keeping each series `keep` names, and checks the series edits
// it says it leaves out, before and in the toast.
async function reapply(
	leftOut: string | null,
	toast = "Moved to v4",
	keep: readonly string[] = [],
) {
	await open();
	await userEvent.click(
		within(await band()).getByRole("button", { name: "Move changes to v4…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Move your changes to v4" }),
	);
	for (const series of keep) {
		await userEvent.click(
			await dialog.findByRole("button", { name: `Keep ${series}` }),
		);
	}
	const reapplyOn = dialog.getByRole("button", { name: "Move to v4" });
	await waitFor(() => expect(reapplyOn).toBeEnabled());
	const note = dialog.getByRole("status", { name: "Left out" });
	if (leftOut === null) {
		expect(note).toBeEmptyDOMElement();
	} else {
		expect(note).toHaveTextContent(leftOut);
	}
	await userEvent.click(reapplyOn);
	expect(await screen.findByText(toast)).toBeVisible();
	if (leftOut !== null) {
		expect(screen.getByText(leftOut, { exact: false })).toBeVisible();
	}
}

const [A, B, C, D] = [
	"2026-01-01T00:00:00Z",
	"2026-01-01T01:00:00Z",
	"2026-01-01T02:00:00Z",
	"2026-01-01T03:00:00Z",
];

// The network's time axis now, and at v7, or a 404 there.
function axes(atBase: string[] | null, now: string[]) {
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v7" && atBase === null) {
				throw HttpResponse.json(
					{
						type: "/problems/version-not-found",
						title: "Not found",
						status: 404,
						detail: "No such version.",
					},
					{ status: 404 },
				);
			}
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: version ?? current,
				status: "not_run",
				timesteps: version === "v7" ? (atBase ?? []) : now,
				component_counts: { generators: 2 },
			});
		}),
	);
}

// v7's [A, B, D] as the old app stored it, and a draft stored before the fingerprint
// covered every label.
const ENDS_ONLY = { count: 3, first: A, last: D };

test("a series edit carried onto a version that changed the series saves the edited step over the new version's series", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: {
			generators: [
				...FIELDS,
				field("p_max_pu", {
					group: "operation",
					default: 1,
					series: "optional",
					rank: 3,
				}),
			],
		},
	});
	axes([A, B, C], [A, B, C]);
	const held: Record<string, number[]> = {
		v7: [1, 0.9, 0.8],
		v8: [1, 0.6, 0.6],
	};
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const version =
				new URL(request.url).searchParams.get("version") ?? current;
			return {
				version_id: version,
				timesteps: [A, B, C],
				series: {
					generators: { p_max_pu: { "Z2 wind": held[version] ?? [] } },
				},
			};
		}),
	);
	const writes: { body: unknown; ifMatch: string | null }[] = [];
	server.use(
		getUpdateNetworkSeriesMockHandler(async ({ request }) => {
			writes.push({
				body: await request.json(),
				ifMatch: request.headers.get("If-Match"),
			});
			current = "v9";
			return {
				version_id: "v9",
				version_number: 5,
				title: "Edit p_max_pu for 1 generator",
				created_at: "2026-11-20T09:30:00Z",
				created: true,
				changed: [],
				unchanged: [],
			};
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
		seriesBaseAxis: axisFingerprint([A, B, C]),
	});
	await reapply(null, undefined, ["p_max_pu of Z2 wind"]);

	// Act
	await saveFromMenu("Save v5");

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]).toEqual({
		body: { generators: { p_max_pu: { "Z2 wind": [0.5, 0.6, 0.6] } } },
		ifMatch: '"v8"',
	});
});

async function openReapplyOnChangedSeries(
	draft: object = {
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
	},
) {
	current = "v8";
	serve({
		fields: {
			generators: [
				...FIELDS,
				field("p_max_pu", {
					group: "operation",
					default: 1,
					series: "optional",
					rank: 3,
				}),
			],
		},
	});
	axes([A, B, C], [A, B, C]);
	const held: Record<string, number[]> = {
		v7: [1, 0.9, 0.8],
		v8: [1, 0.6, 0.6],
	};
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const version =
				new URL(request.url).searchParams.get("version") ?? current;
			return {
				version_id: version,
				timesteps: [A, B, C],
				series: {
					generators: { p_max_pu: { "Z2 wind": held[version] ?? [] } },
				},
			};
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		...draft,
		seriesBaseAxis: axisFingerprint([A, B, C]),
	});
	await open();
	await userEvent.click(
		within(await band()).getByRole("button", { name: "Move changes to v4…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Move your changes to v4" }),
	);
	const listed = await dialog.findByRole("list", {
		name: "Series to move",
	});
	const row = within(
		within(listed).getByText("Z2 wind").closest("li") as HTMLElement,
	);
	return { dialog, row };
}

test("Re-apply offers Keep or Drop for a series the new version changed, and waits until one is chosen", async () => {
	// Arrange
	const { dialog, row } = await openReapplyOnChangedSeries();

	// Assert
	expect(row.getByText("p_max_pu · changed in v4")).toBeVisible();
	expect(
		row.getByRole("button", { name: "Keep p_max_pu of Z2 wind" }),
	).toHaveAttribute("aria-pressed", "false");
	expect(
		row.getByRole("button", { name: "Drop p_max_pu of Z2 wind" }),
	).toHaveAttribute("aria-pressed", "false");
	expect(dialog.getByRole("button", { name: "Move to v4" })).toBeDisabled();

	// Act
	await userEvent.click(
		row.getByRole("button", { name: "Keep p_max_pu of Z2 wind" }),
	);

	// Assert
	expect(
		row.getByRole("button", { name: "Keep p_max_pu of Z2 wind" }),
	).toHaveAttribute("aria-pressed", "true");
	expect(dialog.getByRole("button", { name: "Move to v4" })).toBeEnabled();

	// Act
	await userEvent.click(
		row.getByRole("button", { name: "Drop p_max_pu of Z2 wind" }),
	);

	// Assert
	expect(row.getByText("p_max_pu · dropped")).toBeVisible();
	expect(
		row.getByRole("button", { name: "Drop p_max_pu of Z2 wind" }),
	).toHaveAttribute("aria-pressed", "true");
	expect(
		row.getByRole("button", { name: "Keep p_max_pu of Z2 wind" }),
	).toHaveAttribute("aria-pressed", "false");
	expect(dialog.getByRole("status", { name: "Left out" })).toHaveTextContent(
		"1 series edit is left out: you dropped it.",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Nothing is left to save.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Re-apply offers Keep or Drop for a series the draft removes that a newer version changed, and says it is a removal", async () => {
	// Arrange
	const { dialog, row } = await openReapplyOnChangedSeries({
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
	});

	// Assert
	expect(row.getByText("p_max_pu · removed · changed in v4")).toBeVisible();

	// Act
	await userEvent.click(
		row.getByRole("button", { name: "Drop p_max_pu of Z2 wind" }),
	);

	// Assert
	expect(row.getByText("p_max_pu · removed · dropped")).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Nothing is left to save.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Dropping a series removal in Re-apply drops the scalar value typed in its place, and leaves the draft's other edits", async () => {
	// Arrange
	const { dialog, row } = await openReapplyOnChangedSeries({
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
		entries: [
			update("Z2 wind", { p_max_pu: 0.5, p_nom: 1000 }, { p_nom: 900 }),
		],
	});

	// Act
	await userEvent.click(
		row.getByRole("button", { name: "Drop p_max_pu of Z2 wind" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	const record = (await stored()) as
		| { entries?: { patch?: object }[] }
		| undefined;
	expect(record).toMatchObject({
		baseVersion: "v8",
		entries: [{ patch: { p_nom: 1000 } }],
	});
	expect(record?.entries?.[0]?.patch).not.toHaveProperty("p_max_pu");
});

test("Dropping a series removal says the scalar typed in its place goes with it, not that it is already so", async () => {
	// Arrange
	const { dialog, row } = await openReapplyOnChangedSeries({
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
		entries: [update("Z2 wind", { p_max_pu: 0.5 }, {})],
	});

	// Act
	await userEvent.click(
		row.getByRole("button", { name: "Drop p_max_pu of Z2 wind" }),
	);

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("dropped with the series removal")).toBeVisible();
	expect(changes.queryByText(/already so/)).toBeNull();
});

test("a series dropped in Re-apply is kept again by Keep", async () => {
	// Arrange
	const { dialog, row } = await openReapplyOnChangedSeries();
	await userEvent.click(
		row.getByRole("button", { name: "Drop p_max_pu of Z2 wind" }),
	);

	// Act
	await userEvent.click(
		row.getByRole("button", { name: "Keep p_max_pu of Z2 wind" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(await stored()).toMatchObject({
		baseVersion: "v8",
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
	});
});

test("closing Re-apply while it reads the series stops the reads", async () => {
	// Arrange
	current = "v8";
	axes([A, B, C], [A, B, C]);
	const reads: AbortSignal[] = [];
	server.use(
		getGetNetworkSeriesMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("type")) {
				reads.push(request.signal);
				await delay("infinite");
			}
			return { version_id: current, timesteps: [A, B, C], series: {} };
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: SERIES,
	});
	await open();
	const dialog = await openReapply();
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(reads.every((signal) => signal.aborted)).toBe(true),
	);
});

test("a mixed draft re-applied after the time axis changed says it leaves the series edits out, and why", async () => {
	// Arrange
	current = "v8";
	axes([A, B, D], [A, D]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: SERIES,
	});

	// Act
	await reapply("1 series edit is left out: the time axis changed.");

	// Assert
	expect(
		screen.getByText(
			"Z1 gas.p_nom was 1,800 in v4; yours wins. 1 series edit is left out: the time axis changed.",
		),
	).toBeVisible();
	expect(await stored()).toEqual(
		expect.objectContaining({ baseVersion: "v8", series: {} }),
	);
});

test("an axis of the same length and ends that differs in between counts as changed", async () => {
	// Arrange
	current = "v8";
	axes([A, B, D], [A, C, D]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: SERIES,
		seriesBaseAxis: ENDS_ONLY,
	});

	// Act
	await reapply("1 series edit is left out: the time axis changed.");

	// Assert
	expect(await stored()).toEqual(
		expect.objectContaining({ baseVersion: "v8", series: {} }),
	);
});

test("a base the server no longer holds, with only the axis's length and ends stored, leaves the series out as unchecked even when the length and ends match", async () => {
	// Arrange
	current = "v8";
	axes(null, [A, C, D]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: SERIES,
		seriesBaseAxis: ENDS_ONLY,
	});

	// Act
	await reapply(
		"1 series edit is left out: its time axis could not be checked.",
	);

	// Assert
	expect(await stored()).toEqual(
		expect.objectContaining({ baseVersion: "v8", series: {} }),
	);
});

test("a base the server no longer holds, with only the axis's length and ends stored, leaves the series out as unchecked even when the length differs", async () => {
	// Arrange
	current = "v8";
	axes(null, [A, C, D]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: SERIES,
		seriesBaseAxis: { count: 24, first: A, last: D },
	});

	// Act
	await reapply(
		"1 series edit is left out: its time axis could not be checked.",
	);

	// Assert
	expect(await stored()).toEqual(
		expect.objectContaining({ baseVersion: "v8", series: {} }),
	);
});

test("a base the server no longer holds, with no axis stored, leaves the series out as unchecked", async () => {
	// Arrange
	current = "v8";
	axes(null, [A, C, D]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: SERIES,
	});

	// Act
	await reapply(
		"1 series edit is left out: its time axis could not be checked.",
	);

	// Assert
	expect(await stored()).toEqual(
		expect.objectContaining({ baseVersion: "v8", series: {} }),
	);
});

test.each([
	[
		"carries the series when every label matches",
		[A, C, D],
		null,
		SERIES,
		["p_nom of Z2 wind"],
	],
	[
		"leaves the series out when a label in between differs",
		[A, B, D],
		"1 series edit is left out: the time axis changed.",
		{},
		[],
	],
])(
	"a base the server no longer holds is matched by the stored axis's every label: it %s",
	async (_, kept, leftOut, series, keep) => {
		// Arrange
		current = "v8";
		axes(null, [A, C, D]);
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
			baseVersion: "v7",
			entries: [RAISE_Z1],
			series: SERIES,
			seriesBaseAxis: axisFingerprint(kept),
		});

		// Act
		await reapply(leftOut, undefined, keep);

		// Assert
		expect(await stored()).toEqual(
			expect.objectContaining({ baseVersion: "v8", series }),
		);
	},
);

test("Re-apply leaves out the series edits of a component the new version no longer holds, and says so", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: {
			generators: {
				p_nom: { "Z2 wind": { "0": "0.5" }, "Z3 coal": { "1": "7" } },
			},
		},
	});

	// Act
	await reapply("1 series edit is left out: its component is gone.");

	// Assert
	expect(await stored()).toEqual(
		expect.objectContaining({ baseVersion: "v8", series: SERIES }),
	);
});

test("a draft of series alone says which edits it leaves out, and that nothing is left", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_nom: { "Z3 coal": { "1": "7" } } } },
	});

	// Act
	await reapply(
		"1 series edit is left out: its component is gone.",
		"Nothing is left to save.",
	);

	// Assert
	expect(
		screen.getByText(
			"No clashes. 1 series edit is left out: its component is gone.",
		),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("dropping a create whose name the new version holds drops its series edits too, which the status region already mounted announces and the toast counts", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z2 wind",
				body: { carrier: "oil" },
			},
		],
		series: {
			generators: {
				p_nom: { "Z2 wind": { "0": "1" } },
				p_max_pu: { "Z2 wind": { "0": "1" } },
			},
		},
	});
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);

	const leftOut = dialog.getByRole("status", { name: "Left out" });
	expect(leftOut).toBeEmptyDOMElement();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop Z2 wind" }));

	// Assert
	expect(leftOut).toHaveTextContent(
		"2 series edits are left out with the components they belong to.",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(
		await screen.findByText(
			"No clashes. 2 series edits are left out with the components they belong to.",
		),
	).toBeVisible();
});

test("Re-apply lists the series a draft of series alone carries", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: SERIES,
	});
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const series = within(
		await dialog.findByRole("list", { name: "Series to move" }),
	);
	expect(series.getByText("Z2 wind")).toBeVisible();
	expect(series.getByText("p_nom")).toBeVisible();
});

test("Re-apply lists a series it carries and not one it leaves out, which the note counts instead", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: {
			generators: {
				p_nom: { "Z2 wind": { "0": "0.5" }, "Z3 coal": { "1": "7" } },
			},
		},
	});
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const series = within(
		await dialog.findByRole("list", { name: "Series to move" }),
	);
	expect(series.getByText("Z2 wind")).toBeVisible();
	expect(series.queryByText("Z3 coal")).toBeNull();
	expect(dialog.getByRole("status", { name: "Left out" })).toHaveTextContent(
		"1 series edit is left out: its component is gone.",
	);
	expect(dialog.queryByText("Z3 coal")).toBeNull();
});

test("Re-apply does not list a series of a component the draft deletes, nor counts it", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "Z1 gas",
				cascade: false,
				referrers: [],
			},
		],
		series: {
			generators: {
				p_nom: { "Z1 gas": { "0": "1" }, "Z2 wind": { "0": "0.5" } },
			},
		},
	});
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const series = within(
		await dialog.findByRole("list", { name: "Series to move" }),
	);
	expect(series.getByText("Z2 wind")).toBeVisible();
	expect(series.queryByText("Z1 gas")).toBeNull();
	expect(
		dialog.getByRole("status", { name: "Left out" }),
	).toBeEmptyDOMElement();
});

async function openReapply() {
	await userEvent.click(
		within(await band()).getByRole("button", { name: /^Move changes to/ }),
	);
	return within(
		await screen.findByRole("dialog", { name: /^Move your changes to/ }),
	);
}

test("Re-apply plans against the rows of the version it re-applies on, not a later one", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	server.use(
		getListComponentsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			const items =
				version === null
					? [{ ...AT_V8[0], p_nom: 2000 } as ComponentBody]
					: AT_V8;
			return {
				version_id: version ?? "v9",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(
		changes.getByText("p_nom: 1,600 → 2,000 · v4 has 1,800"),
	).toBeVisible();
});

test("a read that failed offers Try again, which reads the version again", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	let fail = false;
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			fail
				? HttpResponse.json(
						{
							type: "/problems/storage",
							title: "Down",
							status: 503,
							detail: "Storage is down.",
						},
						{ status: 503 },
					)
				: undefined,
		),
	);
	await open();
	fail = true;
	const dialog = await openReapply();
	const alert = within(await dialog.findByRole("alert"));
	expect(alert.getByText("Storage is down.")).toBeVisible();

	// Act
	fail = false;
	current = "v9";
	await userEvent.click(alert.getByRole("button", { name: "Try again" }));

	// Assert
	expect(
		await dialog.findByRole("list", { name: "Changes to move" }),
	).toBeVisible();
	expect(dialog.queryByRole("alert")).toBeNull();
	await userEvent.click(
		await dialog.findByRole("button", { name: "Move to v5" }),
	);
	expect(await screen.findByText("Moved to v5")).toBeVisible();
	expect(await stored()).toMatchObject({ baseVersion: "v9" });
});

test("until the version numbers are read, the dialog names the new version in words", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	server.use(
		getGetNetworkVersionMockHandler(async () => {
			await delay("infinite");
			return {} as never;
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	await act(async () =>
		useReapplyDraft.getState().open({ project: "gb", name: "zonal" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", {
			name: "Move your changes to the new version",
		}),
	).toBeVisible();
});

test("a rename onto a name the new version uses can keep the old name and the other fields", async () => {
	// Arrange
	current = "v8";
	storeDraft([
		update(
			"Z1 gas",
			{ name: "Z2 wind", p_nom: 2000 },
			{ name: "Z1 gas", p_nom: 1800 },
		),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("Z2 wind is taken in v4")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Move to v4" })).toBeDisabled();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of Z1 gas" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(await stored()).toEqual(
		expect.objectContaining({
			baseVersion: "v8",
			entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1800 })],
		}),
	);
});

async function openOnTakenName() {
	current = "v8";
	storeDraft([
		update(
			"Z1 gas",
			{ name: "Z2 wind", p_nom: 2000 },
			{ name: "Z1 gas", p_nom: 1800 },
		),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	return { dialog, changes };
}

const moves = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "changes_moved");

test("Move sends changes_moved with what was renamed and dropped", async () => {
	// Arrange
	const track = startUserpilot();
	const { dialog, changes } = await openOnTakenName();
	await userEvent.click(changes.getByRole("button", { name: "Drop Z1 gas" }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Nothing is left to save.")).toBeVisible();
	expect(moves(track)).toEqual([
		["changes_moved", { outcome: "moved", renamed: 0, dropped: 1 }],
	]);
});

test("Cancel sends changes_moved as cancelled, with the choices made", async () => {
	// Arrange
	const track = startUserpilot();
	const { dialog, changes } = await openOnTakenName();
	await userEvent.click(changes.getByRole("button", { name: "Drop Z1 gas" }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(moves(track)).toEqual([
		["changes_moved", { outcome: "cancelled", renamed: 0, dropped: 1 }],
	]);
});

test("Escape sends changes_moved as cancelled", async () => {
	// Arrange
	const track = startUserpilot();
	await openOnTakenName();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(moves(track)).toEqual([
		["changes_moved", { outcome: "cancelled", renamed: 0, dropped: 0 }],
	]);
});

// Another tab's draft: Z1 gas raised as here, and Z2 wind's p_nom too.
const THEIRS = {
	baseVersion: "v7",
	entries: [RAISE_Z1, update("Z2 wind", { p_nom: 950 }, { p_nom: 900 })],
	series: {},
	stamp: "their-stamp",
};

async function refusedReapply() {
	current = "v8";
	storeDraft([RAISE_Z1]);
	await open();
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	const stop = abortIndexedDbCommits();
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(
		await screen.findByText("This browser would not store the moved changes."),
	).toBeVisible();
	expect(
		screen.getByRole("dialog", { name: "Move your changes to v4" }),
	).toBeVisible();
	expect(screen.queryByText("Moved to v4")).toBeNull();
	expect(
		screen.getByRole("button", {
			name: "V3 · Draft behind, open versions",
			hidden: true,
		}),
	).toBeInTheDocument();
	stop();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
	return dialog;
}

test("a Re-apply the browser will not store keeps the draft in step with other tabs, so a retry keeps another tab's edit", async () => {
	// Arrange
	const dialog = await refusedReapply();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, THEIRS);
	const channel = new BroadcastChannel("conductor.drafts");
	channel.postMessage(KEY);
	channel.close();
	await within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	).findByText("Z2 wind");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(await stored()).toMatchObject({
		baseVersion: "v8",
		entries: [
			update("Z1 gas", { p_nom: 2000 }, { p_nom: 1800 }),
			update("Z2 wind", { p_nom: 950 }, { p_nom: 900 }),
		],
	});
});

test("a retry after a refused Re-apply checks the stored draft, and keeps another tab's write it was not told of", async () => {
	// Arrange
	const dialog = await refusedReapply();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, THEIRS);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(
			"Your draft changed in another tab, so check it again.",
		),
	).toBeVisible();
	expect(await stored()).toEqual(THEIRS);
	expect(
		await within(
			await dialog.findByRole("list", { name: "Changes to move" }),
		).findByText("Z2 wind"),
	).toBeVisible();
});

test("Apply reads the network again, and a version saved since the plan is planned afresh rather than written", async () => {
	// Arrange
	current = "v8";
	storeDraft([update("Z1 gas", { p_nom: 1800 }, { p_nom: 1600 })]);
	server.use(
		getListComponentsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			const items =
				version === "v9" ? [{ ...AT_V8[0], p_nom: 1600 }, AT_V8[1]] : AT_V8;
			return {
				version_id: version ?? current,
				items: items as ComponentBody[],
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("already so in v4")).toBeVisible();
	current = "v9";

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(
			"A newer version was saved, so check your changes again.",
		),
	).toBeVisible();
	const replanned = within(
		await screen.findByRole("dialog", { name: "Move your changes to v5" }),
	);
	await replanned.findByRole("list", { name: "Changes to move" });
	expect(replanned.queryByText(/already so/)).toBeNull();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
	await userEvent.click(replanned.getByRole("button", { name: "Move to v5" }));
	expect(await screen.findByText("Moved to v5")).toBeVisible();
	expect(await stored()).toMatchObject({
		baseVersion: "v9",
		entries: [update("Z1 gas", { p_nom: 1800 }, { p_nom: 1600 })],
	});
});

test("a clash on several fields shows what the new version holds for each, in the list and the toast", async () => {
	// Arrange
	current = "v8";
	storeDraft([
		update(
			"Z1 gas",
			{ carrier: "oil", p_nom: 2000 },
			{ carrier: "coal", p_nom: 1600 },
		),
	]);
	await open();
	const dialog = await openReapply();
	const row = within(
		within(
			await dialog.findByRole("list", { name: "Changes to move" }),
		).getByRole("listitem"),
	);
	expect(row.getByText("carrier: coal → oil · v4 has gas")).toBeVisible();
	const second = row.getByText(/v4 has 1,800/);
	expect(second).toHaveTextContent("p_nom: 1,600 → 2,000 · v4 has 1,800");
	expect(second).not.toHaveClass("truncate");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(
			"Z1 gas.carrier was gas in v4; yours wins. Z1 gas.p_nom was 1,800 in v4; yours wins.",
		),
	).toBeVisible();
});

test("a clash shows a number field's unbounded value as ∞ and a text field's as typed, in the list and the toast", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: {
			generators: [
				field("carrier", { value_type: "string", rank: 1 }),
				field("p_nom_max", { rank: 2 }),
			],
		},
		rows: {
			generators: [
				{
					component_type: "Generator",
					name: "Z1 gas",
					carrier: "oil",
					p_nom_max: 500,
				},
				{
					component_type: "Generator",
					name: "Z2 wind",
					carrier: "wind",
					p_nom_max: "Infinity",
				},
			] as ComponentBody[],
		},
	});
	// The toast names the first two clashes.
	storeDraft([
		update("Z2 wind", { p_nom_max: 200 }, { p_nom_max: 100 }),
		update(
			"Z1 gas",
			{ carrier: "Infinity", p_nom_max: "Infinity" },
			{ carrier: "gas", p_nom_max: 100 },
		),
	]);
	await open();
	const dialog = await openReapply();
	const [wind, gas] = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	).getAllByRole("listitem");
	await waitFor(() =>
		expect(
			within(gas as HTMLElement).getByText(/^p_nom_max:/),
		).toHaveTextContent("p_nom_max: 100 → ∞ · v4 has 500"),
	);
	expect(within(gas as HTMLElement).getByText(/^carrier:/)).toHaveTextContent(
		"carrier: gas → Infinity · v4 has oil",
	);
	expect(
		within(wind as HTMLElement).getByText(/^p_nom_max:/),
	).toHaveTextContent("p_nom_max: 100 → 200 · v4 has ∞");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(
			"Z2 wind.p_nom_max was ∞ in v4; yours wins. Z1 gas.carrier was oil in v4; yours wins.",
		),
	).toBeVisible();
});

test("the toast names no clash of an edit that was left out", async () => {
	// Arrange
	current = "v8";
	storeDraft([
		update(
			"Z1 gas",
			{ name: "Z2 wind", p_nom: 2000 },
			{ name: "Z1 gas", p_nom: 1600 },
		),
		update("Z2 wind", { carrier: "oil" }, { carrier: "solar" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop Z1 gas" }));
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(screen.getByText("No clashes.")).toBeVisible();
	expect(screen.queryByText(/Z1 gas\.p_nom/)).toBeNull();
});

test("a draft whose series rest on an older version of a network that has not moved says only that", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v8",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1800 })],
		series: SERIES,
		seriesBaseVersion: "v7",
	});
	await open();

	// Act
	const shown = await band();

	// Assert
	await waitFor(() =>
		expect(shown).toHaveTextContent(
			/^Draft behind\.Your series edits are on v3\.Discard/,
		),
	);
	const chip = await screen.findByRole("button", {
		name: "V3 · Draft behind, open versions",
	});
	expect(chip).toHaveTextContent("V3 · Draft behind");
	await userEvent.click(chip);
	await screen.findByRole("menuitem", { name: "Move changes to v4" });
	expect(
		screen
			.getAllByText("Your series edits are on v3.")
			.filter((line) => !shown.contains(line)),
	).toHaveLength(1);
	await userEvent.keyboard("{Escape}");
	const dialog = await openReapply();
	const description = dialog.getByText(/Moving copies them/);
	await waitFor(() =>
		expect(description).toHaveTextContent(
			"Your series edits are on v3. Moving copies them onto v4; where both changed the same field, yours wins.",
		),
	);
	expect(description).not.toHaveTextContent(/saved after your draft started/);
});

test("a refusal whose re-read finds the same version does not say that version was saved after the draft", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	server.use(
		http.post(BATCH, () =>
			HttpResponse.json(
				{
					type: "/problems/precondition-failed",
					title: "Changed",
					status: 412,
					detail: "The network changed.",
				},
				{ status: 412 },
			),
		),
	);
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);

	// Act
	await userEvent.click(save.getByRole("button", { name: "Save v4" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Move your changes to v3" }),
	);
	const description = dialog.getByText(/Moving copies them/);
	await waitFor(() =>
		expect(description).toHaveTextContent(
			"The server said your draft is out of date, but v3 is still the latest version.",
		),
	);
	expect(description).not.toHaveTextContent(/saved after your draft started/);
});

test("a save that lands never shows the draft stale on its way", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	await open();
	let seen = false;
	const watch = new MutationObserver(() => {
		if (document.querySelector('[aria-label="Draft behind"]')) seen = true;
	});
	watch.observe(document.body, { childList: true, subtree: true });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);

	// Act
	await userEvent.click(save.getByRole("button", { name: "Save v4" }));

	// Assert
	await screen.findByRole("button", { name: /^V5 · A version, open versions/ });
	expect(await stored()).toBeUndefined();
	watch.disconnect();
	expect(seen).toBe(false);
});

test("an Apply whose read of the network fails writes nothing, keeps the draft and offers Try again", async () => {
	// Arrange
	current = "v8";
	const edit = update("Z1 gas", { p_nom: 1800 }, { p_nom: 1600 });
	storeDraft([edit]);
	let down = false;
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			down
				? HttpResponse.json(
						{
							type: "/problems/storage",
							title: "Down",
							status: 503,
							detail: "Storage is down.",
						},
						{ status: 503 },
					)
				: undefined,
		),
		getListComponentsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			const items =
				version === "v9" ? [{ ...AT_V8[0], p_nom: 1600 }, AT_V8[1]] : AT_V8;
			return {
				version_id: version ?? current,
				items: items as ComponentBody[],
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("already so in v4")).toBeVisible();
	current = "v9";
	down = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	const alert = within(await dialog.findByRole("alert"));
	expect(alert.getByText("Storage is down.")).toBeVisible();
	expect(screen.queryByText("Moved to v4")).toBeNull();
	expect(await stored()).toMatchObject({ baseVersion: "v7", entries: [edit] });
	down = false;
	await userEvent.click(alert.getByRole("button", { name: "Try again" }));
	expect(
		await screen.findByText(
			"A newer version was saved, so check your changes again.",
		),
	).toBeVisible();
	expect(await stored()).toMatchObject({ baseVersion: "v7", entries: [edit] });
});

test("a Re-apply after an edit the browser would not store keeps another tab's newer draft, and drops the edit made over the older one", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	const { queryClient } = await open();
	const stop = abortIndexedDbCommits();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z2 wind", "carrier")),
	);
	const carrier = await screen.findByRole("textbox", {
		name: "Carrier of Z2 wind",
	});
	await userEvent.clear(carrier);
	await userEvent.type(carrier, "wind{Enter}");
	expect(
		await screen.findByText("This browser would not store your draft."),
	).toBeVisible();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, THEIRS);
	stop();
	current = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	const dialog = await openReapply();
	await within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	).findByText("Z2 wind");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(
			"Your draft changed in another tab, so check it again.",
		),
	).toBeVisible();
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(screen.queryByText("Moved to v4")).toBeNull();
	expect(await stored()).toEqual(THEIRS);
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Move to v4" })).toBeEnabled(),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(await stored()).toMatchObject({
		baseVersion: "v8",
		entries: [
			update("Z1 gas", { p_nom: 2000 }, { p_nom: 1800 }),
			update("Z2 wind", { p_nom: 950 }, { p_nom: 900 }),
		],
	});
});

test("a save that fails after the version moved on hands the draft to Re-apply", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let sent = false;
	server.use(
		http.post(BATCH, async () => {
			sent = true;
			await answered;
			return HttpResponse.json(
				{
					type: "/problems/internal",
					title: "Broken",
					status: 500,
					detail: "Something broke.",
				},
				{ status: 500 },
			);
		}),
	);
	const { queryClient } = await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(save.getByRole("button", { name: "Save v4" }));
	await waitFor(() => expect(sent).toBe(true));
	current = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	await save.findByRole("button", { name: "Save v5" });

	// Act
	answer();

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Move your changes to v4" }),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

test("a rename onto a taken name also shows its field clashes, each on a line of its own", async () => {
	// Arrange
	current = "v8";
	storeDraft([
		update(
			"Z1 gas",
			{ name: "Z2 wind", carrier: "oil", p_nom: 2000 },
			{ name: "Z1 gas", carrier: "coal", p_nom: 1600 },
		),
	]);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const row = within(
		within(
			await dialog.findByRole("list", { name: "Changes to move" }),
		).getByRole("listitem"),
	);
	expect(row.getByText("Z2 wind is taken in v4")).toBeVisible();
	expect(row.getByText("carrier: coal → oil · v4 has gas")).toBeVisible();
	expect(row.getByText("p_nom: 1,600 → 2,000 · v4 has 1,800")).toBeVisible();
});

async function saveFromMenu(button: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(save.getByRole("button", { name: button }));
}

test("Keep the old name also takes back the references the rename moved, so Save points nothing at the new version's component of that name", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "north" }, AT_V8[1]] as ComponentBody[],
			buses: [
				{ component_type: "Bus", name: "north" },
				{ component_type: "Bus", name: "south" },
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Generator", field: "bus", pattern: null }],
		},
	});
	storeDraft([
		{
			op: "update",
			type: "buses",
			name: "north",
			patch: { name: "south" },
			before: { name: "north" },
		},
		update(
			"Z1 gas",
			{ bus: "south", p_nom: 2000 },
			{ bus: "north", p_nom: 1800 },
		),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("south is taken in v4")).toBeVisible();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of north" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await saveFromMenu("Save v5");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{
			op: "update",
			type: "generators",
			name: "Z1 gas",
			body: { p_nom: 2000 },
		},
	]);
});

test("a draft another tab discarded after the plan, without a word, is not written back by Apply", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	await open();
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	deleteInIndexedDb("conductor", DRAFT_STORE, KEY);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(
			"Your draft changed in another tab, so check it again.",
		),
	).toBeVisible();
	expect(screen.queryByText("Moved to v4")).toBeNull();
	expect(await stored()).toBeUndefined();
});

test("Undo has nothing to take back once Re-apply has moved the draft", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	const { queryClient } = await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom")),
	);
	const capacity = await screen.findByRole("textbox", {
		name: "P nom of Z2 wind",
	});
	await userEvent.clear(capacity);
	await userEvent.type(capacity, "950{Enter}");
	const undo = screen.getByRole("button", { name: "Undo last edit" });
	await waitFor(() => expect(undo).toBeEnabled());
	current = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
	expect(await stored()).toMatchObject({ baseVersion: "v8" });
});

test("Re-apply keeps the draft's life, so another tab's rename begun on that draft is not refused as one on a replaced draft", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: {},
		stamp: "their-stamp",
		life: "their-life",
	});
	await open();
	// The life another tab's rename holds as it begins.
	const begunOn = draftLife("gb", "zonal");
	expect(begunOn).toBe("their-life");
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await act(async () => draftsSettled());
	// That tab reads the stored draft as its rename lands, with no claim of it.
	forgetLoadedDrafts();
	withoutWebLocks();
	let landsOn: string | undefined;

	// Act
	await act(
		async () =>
			new Promise<unknown>((resolve) =>
				updateDraft(
					"gb",
					"zonal",
					"v8",
					(draft, life) => {
						landsOn = life;
						return draft;
					},
					resolve,
				),
			),
	);

	// Assert
	expect(landsOn).toBe(begunOn);
});

test("after Re-apply the grid shows the rows of the version it landed on, so a component that version removed cannot be edited", async () => {
	// Arrange
	const atV7 = [
		...AT_V8,
		{ component_type: "Generator", name: "Z3 coal", carrier: "coal" },
	] as ComponentBody[];
	server.use(
		getListComponentsMockHandler(({ request }) => {
			const version =
				new URL(request.url).searchParams.get("version") ?? current;
			const items = version === "v7" ? atV7 : AT_V8;
			return {
				version_id: version,
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	storeDraft([RAISE_Z1]);
	const { queryClient } = await open();
	expect(screen.getByTestId(gridTestId.cell("Z3 coal", "name"))).toBeVisible();
	current = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z3 coal", "name"))).toBeNull(),
	);
});

test("a stale draft's chip names the version it was drafted on in its tooltip too", async () => {
	// Arrange
	current = "v8";
	storeDraft(
		Array.from({ length: 1234 }, (_, index) =>
			update(`g${index}`, { p_nom: 2 }, { p_nom: 1 }),
		),
	);

	// Act
	await open();

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "V3 · Draft behind, open versions",
		}),
	).toHaveAttribute("title", "1,234 changes on v3");
});

test("Keep the old name keeps a reference the draft moved back to the old name when the new version points it elsewhere", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "west" }, AT_V8[1]] as ComponentBody[],
			buses: [
				{ component_type: "Bus", name: "north" },
				{ component_type: "Bus", name: "south" },
				{ component_type: "Bus", name: "west" },
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Generator", field: "bus", pattern: null }],
		},
	});
	storeDraft([
		{
			op: "update",
			type: "buses",
			name: "north",
			patch: { name: "south" },
			before: { name: "north" },
		},
		update("Z1 gas", { bus: "south" }, { bus: "north" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("bus: north → south · v4 has west")).toBeVisible();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of north" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await saveFromMenu("Save v5");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{
			op: "update",
			type: "generators",
			name: "Z1 gas",
			body: { bus: "north" },
		},
	]);
});

test("a version saved while Apply reads the series index is planned afresh rather than written", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	let applying = false;
	server.use(
		getGetNetworkSeriesIndexMockHandler(async ({ request }) => {
			const version =
				new URL(request.url).searchParams.get("version") ?? current;
			if (applying && version === "v8") {
				await delay(100);
				current = "v9";
			}
			return { version_id: version, series: {} };
		}),
	);
	await open();
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	applying = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(
			"A newer version was saved, so check your changes again.",
		),
	).toBeVisible();
	expect(screen.queryByText("Moved to v4")).toBeNull();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

test("a version saved while Apply reads is seen though a read of the network begun before it is still in flight", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	let applying = false;
	let slowNext = false;
	let captured = () => {};
	let nextRead = () => {};
	server.use(
		getGetNetworkMockHandler(async () => {
			const version = current;
			nextRead();
			if (slowNext) {
				slowNext = false;
				const answer = new Promise<void>((resolve) => {
					nextRead = resolve;
				});
				captured();
				// Answers only once another read of the network has begun.
				await answer;
			}
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: version,
				status: "not_run",
				timesteps: [],
				component_counts: { generators: 2 },
			});
		}),
	);
	const { queryClient } = await open();
	server.use(
		getGetNetworkSeriesIndexMockHandler(async ({ request }) => {
			const version =
				new URL(request.url).searchParams.get("version") ?? current;
			if (applying && version === "v8") {
				applying = false;
				const read = new Promise<void>((resolve) => {
					captured = resolve;
				});
				slowNext = true;
				void queryClient.refetchQueries({
					queryKey: getGetNetworkQueryKey("gb", "zonal"),
				});
				await read;
				current = "v9";
			}
			return { version_id: version, series: {} };
		}),
	);
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	applying = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(
			"A newer version was saved, so check your changes again.",
		),
	).toBeVisible();
	expect(screen.queryByText("Moved to v4")).toBeNull();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

test("a stale draft whose version numbers cannot be read still shows the band, its actions and the chip, without the numbers", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	server.use(
		http.get("*/projects/:project/networks/:name/versions/:versionId", () =>
			HttpResponse.json(
				{
					type: "/problems/storage",
					title: "Down",
					status: 503,
					detail: "Storage is down.",
				},
				{ status: 503 },
			),
		),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	const shown = within(await band());

	// Assert
	expect(
		shown.getByText(
			"Your 1 change is on an earlier version. A newer version is the latest.",
		),
	).toBeVisible();
	expect(shown.getByRole("button", { name: "Discard" })).toBeVisible();
	const chip = await screen.findByRole("button", {
		name: "Draft behind, open versions",
	});
	expect(chip).toHaveTextContent(/^Draft behind$/);
	await userEvent.click(
		shown.getByRole("button", { name: "Move changes to the latest version…" }),
	);
	expect(
		await screen.findByRole("dialog", {
			name: "Move your changes to the new version",
		}),
	).toBeVisible();
});

const bus = (name: string) =>
	({ component_type: "Bus", name }) as ComponentBody;

const BUS_REFERENCES = {
	buses: [{ component_type: "Generator", field: "bus", pattern: null }],
};

const RENAME = (type: string, from: string, to: string) => ({
	op: "update",
	type,
	name: from,
	patch: { name: to },
	before: { name: from },
});

test("a reference the draft moved onto a taken name is not already so where the new version names its own component by it, so Keep the old name keeps it on the draft's", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "south" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("north"), bus("south"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update("Z1 gas", { bus: "south" }, { bus: "west" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.queryByText("already so in v4")).toBeNull();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of north" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await saveFromMenu("Save v5");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{
			op: "update",
			type: "generators",
			name: "Z1 gas",
			body: { bus: "north" },
		},
	]);
});

// A Shape's idx names a component of the type its `component` field holds.
const SHAPE_FIELDS: FieldDescription[] = [
	field("component", { value_type: "string", rank: 1 }),
	{
		...field("idx", { value_type: "string", rank: 2 }),
		references: {
			kind: "component",
			component_types: [],
			type_from_field: "component",
			component_type: null,
			strength: null,
			also_catalogue: false,
		},
	},
];

test("a held typed reference whose text the new version already holds under another type is kept with its retype", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			generators: AT_V8,
			lines: [{ component_type: "Line", name: "L1" }] as ComponentBody[],
			shapes: [
				{ component_type: "Shape", name: "S0", component: "Line", idx: "L1" },
			] as ComponentBody[],
		},
		referencedBy: {
			lines: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeDraft([
		RENAME("lines", "L1", "L7"),
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { component: "Bus", idx: "L1" },
			before: { component: "Line", idx: "L0" },
		},
	]);
	await open();
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await saveFromMenu("Save v5");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{ op: "update", type: "lines", name: "L1", body: { name: "L7" } },
		{
			op: "update",
			type: "shapes",
			name: "S0",
			body: { component: "Bus", idx: "L1" },
		},
	]);
});

test("Drop on a rename onto a taken name also takes back the references it moved, so Save points nothing at the new version's component of that name", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "west" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("backup"), bus("peaker"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "backup", "peaker"),
		update("Z1 gas", { bus: "peaker" }, { bus: "west" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("peaker is taken in v4")).toBeVisible();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop backup" }));
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await saveFromMenu("Save v5");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{
			op: "update",
			type: "generators",
			name: "Z1 gas",
			body: { bus: "backup" },
		},
	]);
});

test("Apply shows the new version's rows of the type on screen, one the draft does not touch too, so a row that version removed cannot be edited", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	let reads = 0;
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/buses",
			async ({ request }) => {
				const version = new URL(request.url).searchParams.get("version");
				if (version === null) {
					reads += 1;
					// The grid's own read again never answers: only Apply can move it.
					if (reads > 1) await delay("infinite");
				}
				const items =
					version === "v8"
						? [bus("north"), bus("south")]
						: [bus("north"), bus("south"), bus("gone")];
				return HttpResponse.json({
					version_id: version ?? "v7",
					items,
					total: items.length,
					limit: null,
					offset: 0,
					outputs: { status: "not_run", values: {}, series: {} },
				});
			},
		),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/buses`,
	});
	await screen.findByTestId(gridTestId.cell("gone", "name"));
	current = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("gone", "name"))).toBeNull(),
	);
});

test("after Re-apply a reference picker offers no name the new version removed, though it read the names on the old version", async () => {
	// Arrange
	serve({
		fields: {
			generators: [
				...FIELDS,
				{
					...field("bus", { value_type: "string", rank: 3 }),
					references: {
						kind: "component",
						component_types: ["Bus"],
						type_from_field: null,
						component_type: null,
						strength: null,
						also_catalogue: false,
					},
				},
			],
		},
	});
	storeDraft([RAISE_Z1]);
	let busReads = 0;
	server.use(
		getListComponentsMockHandler(async ({ params, request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (params.type === "buses" && version === null) {
				busReads += 1;
				// The picker's own read again never answers: only Apply can move it.
				if (busReads > 1) await delay("infinite");
			}
			const items =
				params.type !== "buses"
					? AT_V8
					: (version ?? current) === "v8"
						? [bus("north"), bus("south")]
						: [bus("north"), bus("south"), bus("gone")];
			return {
				version_id: version ?? current,
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	const { queryClient } = await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z1 gas", "bus")),
	);
	await screen.findByRole("option", { name: "gone" });
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
	current = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: /^Move your changes/ }),
		).toBeNull(),
	);

	// Act
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z1 gas", "bus")),
	);

	// Assert
	expect(await screen.findByRole("option", { name: "north" })).toBeVisible();
	expect(screen.queryByRole("option", { name: "gone" })).toBeNull();
});

test("a plan whose read of the new version's results fails plans on the inputs, and Apply lands", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ request }) => {
				const asked = new URL(request.url).searchParams;
				return asked.get("version") !== null && asked.get("outputs") === "true"
					? HttpResponse.json(
							{
								type: "/problems/storage",
								title: "Down",
								status: 503,
								detail: "The results cannot be read.",
							},
							{ status: 503 },
						)
					: undefined;
			},
		),
	);
	await open();
	const dialog = await openReapply();

	// Act
	await dialog.findByRole("list", { name: "Changes to move" });
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
});

test("a typed reference that Keep the old name moves onto what the new version holds, type and all, is already so", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			generators: AT_V8,
			buses: [bus("north"), bus("south")],
			shapes: [
				{ component_type: "Shape", name: "S0", component: "Bus", idx: "north" },
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { component: "Bus", idx: "south" },
			before: { component: "Line", idx: "L1" },
		},
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of north" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Nothing is left to save.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a value that only shares a taken name, and that the new version already holds, is already so once the rename's choice is made", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [
				{ ...AT_V8[0], carrier: "south" },
				AT_V8[1],
			] as ComponentBody[],
			buses: [bus("north"), bus("south")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update("Z1 gas", { carrier: "south" }, { carrier: "gas" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of north" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Nothing is left to save.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

const STORAGE_DOWN = () =>
	HttpResponse.json(
		{
			type: "/problems/storage",
			title: "Down",
			status: 503,
			detail: "The results cannot be read.",
		},
		{ status: 503 },
	);

test("a dropped rename from a component the new version removed, onto a name it holds, says each reference to that name now names the new version's component", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "west" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("south"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update("Z1 gas", { bus: "south" }, { bus: "west" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("bus now names v4's south")).toBeVisible();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop north" }));
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText("Z1 gas.bus now names v4's south."),
	).toBeVisible();
	await saveFromMenu("Save v5");
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{
			op: "update",
			type: "generators",
			name: "Z1 gas",
			body: { bus: "south" },
		},
	]);
});

test("a dropped rename from a component the new version removed, onto a name it does not hold, says each reference to that name names nothing in the new version", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "west" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update("Z1 gas", { bus: "south" }, { bus: "west" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(
		changes.getByText("bus names south, which is not in v4"),
	).toBeVisible();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop north" }));
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText("Z1 gas.bus names south, which is not in v4."),
	).toBeVisible();
});

test("a dropped rename from a removed component says a typed reference to its name names nothing, judged by the type the draft keeps where the new version retyped the row", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: { generators: AT_V8, buses: [bus("west")] },
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/shapes",
			({ request }) => {
				const version = new URL(request.url).searchParams.get("version");
				const items = [
					{
						component_type: "Shape",
						name: "S0",
						component: version === "v7" ? "Bus" : "Link",
						idx: "north",
					},
				];
				return HttpResponse.json({
					version_id: version ?? current,
					items,
					total: items.length,
					limit: null,
					offset: 0,
				});
			},
		),
	);
	storeDraft([
		RENAME("buses", "north", "south"),
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { idx: "south" },
			before: { idx: "north" },
		},
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(
		changes.getByText("idx names south, which is not in v4"),
	).toBeVisible();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop north" }));
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(/S0\.idx names south, which is not in v4\./),
	).toBeVisible();
});

test("a dropped create whose name the new version holds says each reference to that name now names the new version's component", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "west" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("south"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		{ op: "create", type: "buses", name: "south", id: "c1", body: {} },
		update("Z1 gas", { bus: "south" }, { bus: "west" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("bus now names v4's south")).toBeVisible();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop south" }));
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText("Z1 gas.bus now names v4's south."),
	).toBeVisible();
});

test("a held typed reference the new version already holds is kept when the draft renames the component it names, so Save's cascade does not move it", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			generators: AT_V8,
			buses: [bus("Z3")],
			shapes: [
				{ component_type: "Shape", name: "S0", component: "Bus", idx: "Z3" },
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeDraft([
		RENAME("buses", "Z3", "Z9"),
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { component: "Bus", idx: "Z3" },
			before: { component: "Line", idx: "Z3" },
		},
	]);
	await open();
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await saveFromMenu("Save v5");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{ op: "update", type: "buses", name: "Z3", body: { name: "Z9" } },
		{
			op: "update",
			type: "shapes",
			name: "S0",
			body: { component: "Bus", idx: "Z3" },
		},
	]);
});

test("a reference held back for a taken rename's choice shows no clash with the same name, and Keep the old name shows the new version's value against the old name", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "south" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("north"), bus("south"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update("Z1 gas", { bus: "south" }, { bus: "west" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("bus: west → south")).toBeVisible();
	expect(changes.queryByText(/v4 has south/)).toBeNull();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of north" }),
	);
	expect(
		await changes.findByText("bus: west → north · v4 has south"),
	).toBeVisible();
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText("Z1 gas.bus was south in v4; yours wins."),
	).toBeVisible();
});

test("an Apply whose rows read finds the version retired re-reads the network and plans afresh", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	let retired = false;
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ request }) =>
				retired && new URL(request.url).searchParams.get("version") === "v8"
					? HttpResponse.json(
							{
								type: "/problems/not-found",
								title: "Not found",
								status: 404,
								detail: "No such version.",
							},
							{ status: 404 },
						)
					: undefined,
		),
		getListComponentsMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? current,
			items: AT_V8 as ComponentBody[],
			total: AT_V8.length,
			limit: null,
			offset: 0,
		})),
	);
	const { queryClient } = await open();
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	// The plan's reads have gone stale, so Apply reads the rows again.
	await act(async () =>
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) =>
				JSON.stringify(queryKey).includes('"version":"v8"'),
		}),
	);
	retired = true;
	current = "v9";

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(
		await screen.findByText(
			"A newer version was saved, so check your changes again.",
		),
	).toBeVisible();
	expect(dialog.queryByRole("alert")).toBeNull();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

test("an Apply whose read of the new version's series index fails writes nothing and offers Try again", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	let down = false;
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series\\:index",
			({ request }) =>
				down && new URL(request.url).searchParams.get("version") === "v8"
					? STORAGE_DOWN()
					: undefined,
		),
	);
	await open();
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	down = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	const alert = within(await dialog.findByRole("alert"));
	expect(alert.getByRole("button", { name: "Try again" })).toBeVisible();
	expect(screen.queryByText("Moved to v4")).toBeNull();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

test("a plan with a taken rename whose read of the new version's results fails plans on the inputs", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			generators: AT_V8,
			buses: [bus("north"), bus("south")],
			shapes: [
				{ component_type: "Shape", name: "S0", component: "Bus", idx: "west" },
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { idx: "south" },
			before: { idx: "west" },
		},
	]);
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ request }) => {
				const asked = new URL(request.url).searchParams;
				return asked.get("version") !== null && asked.get("outputs") === "true"
					? STORAGE_DOWN()
					: undefined;
			},
		),
	);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("south is taken in v4")).toBeVisible();
	expect(dialog.queryByRole("alert")).toBeNull();
});

test("an Apply that read the new version without its results leaves the grid's results to its own read, rather than showing none", async () => {
	// Arrange
	storeDraft([update("Z2 wind", { p_nom: 1000 }, { p_nom: 900 })]);
	serve({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_opt", {
					group: "capacity",
					rank: 1,
					pairedInput: "p_nom",
				}),
			],
		},
		rows: { generators: AT_V8 },
		outputs: {
			generators: {
				status: "succeeded",
				values: { "Z1 gas": { p_nom_opt: 850 } },
				series: {},
			},
		},
		columns: {
			generators: [...FIELDS.map((each) => each.name), "p_nom_opt"],
		},
	});
	let reads = 0;
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/generators",
			async ({ request }) => {
				const asked = new URL(request.url).searchParams;
				if (asked.get("version") === null) {
					reads += 1;
					// The grid's own read again never answers: only Apply can move it.
					if (reads > 1) await delay("infinite");
					return undefined;
				}
				return asked.get("outputs") === "true" ? STORAGE_DOWN() : undefined;
			},
		),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	expect(
		await screen.findByTestId(gridTestId.cell("Z1 gas", "p_nom_opt")),
	).toHaveTextContent("850");
	current = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(
		screen.getByTestId(gridTestId.cell("Z1 gas", "p_nom_opt")),
	).toHaveTextContent("850");
});

test("a value that only shares a taken name in a field that names no component of the renamed type is already so before the choice", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [
				{ ...AT_V8[0], carrier: "south" },
				AT_V8[1],
			] as ComponentBody[],
			buses: [bus("north"), bus("south")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update("Z1 gas", { carrier: "south" }, { carrier: "gas" }),
	]);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("already so in v4")).toBeVisible();
});

test("a held typed reference at its saved text that the new version changed reads as kept", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			generators: AT_V8,
			shapes: [
				{ component_type: "Shape", name: "S0", component: "Line", idx: "L2" },
			] as ComponentBody[],
		},
	});
	storeDraft([
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { component: "Bus", idx: "L1" },
			before: { component: "Line", idx: "L1" },
		},
	]);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("idx: L1 (kept) · v4 has L2")).toBeVisible();
});

// S0 names Bus north at v7, which v8 retypes to Link north; the draft points it at
// south.
function serveRetypedShape() {
	serve({ fields: { generators: FIELDS, shapes: SHAPE_FIELDS } });
	server.use(
		getListComponentsMockHandler(({ params, request }) => {
			const version = new URL(request.url).searchParams.get("version");
			const items =
				params.type === "generators"
					? AT_V8
					: params.type === "shapes"
						? ([
								{
									component_type: "Shape",
									name: "S0",
									component: version === "v7" ? "Bus" : "Link",
									idx: "north",
								},
							] as ComponentBody[])
						: [];
			return {
				version_id: version ?? current,
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	storeDraft([
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { idx: "south" },
			before: { idx: "north" },
		},
	]);
}

test("a typed reference the draft edits without its type keeps the type it was drafted on where the new version retyped the row", async () => {
	// Arrange
	current = "v8";
	serveRetypedShape();
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(
		changes.getByText("component: Bus (kept) · v4 has Link"),
	).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await saveFromMenu("Save v5");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{
			op: "update",
			type: "shapes",
			name: "S0",
			body: { idx: "south", component: "Bus" },
		},
	]);
});

test("a typed reference edited without its type re-applies as drafted where storage no longer keeps the version it was drafted on", async () => {
	// Arrange
	current = "v8";
	serveRetypedShape();
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ request }) =>
				new URL(request.url).searchParams.get("version") === "v7"
					? HttpResponse.json(
							{
								type: "/problems/not-found",
								title: "Not found",
								status: 404,
								detail: "No such version.",
							},
							{ status: 404 },
						)
					: undefined,
		),
	);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("idx: north → south")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Move to v4" })).toBeEnabled();
});

test("a typed reference the draft clears takes no type back where the new version retyped the row", async () => {
	// Arrange
	current = "v8";
	serveRetypedShape();
	storeDraft([
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { idx: null },
			before: { idx: "north" },
		},
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.queryByText(/^component:/)).toBeNull();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	await saveFromMenu("Save v5");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{ op: "update", type: "shapes", name: "S0", body: { idx: null } },
	]);
});

// S0 and L0 each name Bus north at v7, which v8 retypes to Link north; the draft
// points both at south. At v7, shapes answer `shapesAtV7`.
function serveTwoRetypedReferences(
	shapesAtV7: () => Promise<Response> | Response,
) {
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS, lines: SHAPE_FIELDS },
	});
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ params, request }) => {
				const version = new URL(request.url).searchParams.get("version");
				if (params.type === "shapes" && version === "v7") return shapesAtV7();
				const row = (type: string, name: string) => ({
					component_type: type,
					name,
					component: version === "v7" ? "Bus" : "Link",
					idx: "north",
				});
				const items =
					params.type === "generators"
						? AT_V8
						: params.type === "shapes"
							? [row("Shape", "S0")]
							: params.type === "lines"
								? [row("Line", "L0")]
								: [];
				return HttpResponse.json({
					version_id: version ?? current,
					items,
					total: items.length,
					limit: null,
					offset: 0,
				});
			},
		),
	);
	storeDraft(
		[
			["shapes", "S0"],
			["lines", "L0"],
		].map(([type, name]) => ({
			op: "update",
			type,
			name,
			patch: { idx: "south" },
			before: { idx: "north" },
		})),
	);
}

const NOT_FOUND = () =>
	HttpResponse.json(
		{
			type: "/problems/not-found",
			title: "Not found",
			status: 404,
			detail: "No such version.",
		},
		{ status: 404 },
	);

test("a plan whose rows read finds the version retired reports another read's failure rather than reading again", async () => {
	// Arrange
	current = "v8";
	storeDraft([
		{
			op: "update",
			type: "buses",
			name: "north",
			patch: { v_nom: 400 },
			before: { v_nom: 220 },
		},
	]);
	server.use(
		http.get("*/projects/:project/networks/:name/components/buses", () =>
			NOT_FOUND(),
		),
		http.get("*/frameworks/:framework/component-types/buses", async () => {
			await delay(50);
			return STORAGE_DOWN();
		}),
	);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const alert = within(await dialog.findByRole("alert"));
	expect(alert.getByText("The results cannot be read.")).toBeVisible();
	expect(alert.queryByText("No such version.")).toBeNull();
});

test("a type whose rows at the drafted version are gone does not lose another type's drafted type", async () => {
	// Arrange
	current = "v8";
	serveTwoRetypedReferences(NOT_FOUND);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(
		changes.getByText("component: Bus (kept) · v4 has Link"),
	).toBeVisible();
	expect(changes.getByText("idx: north → south")).toBeVisible();
});

test("a failed read of the drafted version's rows offers Try again though another type's rows there are gone", async () => {
	// Arrange
	current = "v8";
	serveTwoRetypedReferences(NOT_FOUND);
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/lines",
			async ({ request }) => {
				if (new URL(request.url).searchParams.get("version") !== "v7") return;
				await delay(50);
				return STORAGE_DOWN();
			},
		),
	);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const alert = within(await dialog.findByRole("alert"));
	expect(alert.getByText("The results cannot be read.")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Move to v4" })).toBeDisabled();
});

test("Try again after a failed Apply waits, as Apply does, while a choice is cleared", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "north" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("north"), bus("south")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update("Z1 gas", { p_nom: 2000 }, { p_nom: 1800 }),
	]);
	let down = false;
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			down ? STORAGE_DOWN() : undefined,
		),
	);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	const keep = changes.getByRole("button", {
		name: "Keep the old name of north",
	});
	await userEvent.click(keep);
	down = true;
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	const alert = within(await dialog.findByRole("alert"));
	down = false;

	// Act
	await userEvent.click(keep);

	// Assert
	expect(alert.getByRole("button", { name: "Try again" })).toBeDisabled();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

test("a held typed reference whose component the draft renames stays held through a second Re-apply", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			generators: AT_V8,
			buses: [bus("Z3")],
			shapes: [
				{ component_type: "Shape", name: "S0", component: "Bus", idx: "Z3" },
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeDraft([
		RENAME("buses", "Z3", "Z9"),
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { component: "Bus", idx: "Z3" },
			before: { component: "Line", idx: "Z3" },
		},
	]);
	const { queryClient } = await open();
	const first = await openReapply();
	await first.findByRole("list", { name: "Changes to move" });
	await userEvent.click(first.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	current = "v9";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	const second = await openReapply();
	await second.findByRole("list", { name: "Changes to move" });

	// Act
	await userEvent.click(second.getByRole("button", { name: "Move to v5" }));
	expect(await screen.findByText("Moved to v5")).toBeVisible();
	await saveFromMenu("Save v6");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toEqual([
		{ op: "update", type: "buses", name: "Z3", body: { name: "Z9" } },
		{
			op: "update",
			type: "shapes",
			name: "S0",
			body: { component: "Bus", idx: "Z3" },
		},
	]);
});

test.each([
	[
		"a create",
		{ op: "create", type: "buses", name: "south", id: "c1", body: {} },
		"Drop south",
	],
	[
		"a rename from a component the new version removed",
		RENAME("buses", "north", "south"),
		"Drop north",
	],
])(
	"a reference the new version already holds to a name only Drop can answer, for %s, still says it now names the new version's component",
	async (_, entry, drop) => {
		// Arrange
		current = "v8";
		serve({
			rows: {
				generators: [
					{ ...AT_V8[0], bus: "south" },
					AT_V8[1],
				] as ComponentBody[],
				buses: [bus("south"), bus("west")],
			},
			referencedBy: BUS_REFERENCES,
		});
		storeDraft([
			entry,
			update(
				"Z1 gas",
				{ bus: "south", p_nom: 2000 },
				{ bus: "west", p_nom: 1800 },
			),
		]);
		await open();
		const dialog = await openReapply();
		const changes = within(
			await dialog.findByRole("list", { name: "Changes to move" }),
		);
		expect(changes.getByText("bus now names v4's south")).toBeVisible();

		// Act
		await userEvent.click(changes.getByRole("button", { name: drop }));
		await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

		// Assert
		expect(
			await screen.findByText("Z1 gas.bus now names v4's south."),
		).toBeVisible();
	},
);

test("once a rename's choice takes a reference back, its row shows what is left of it", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "north" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("north"), bus("south")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update(
			"Z1 gas",
			{ bus: "south", p_nom: 2000 },
			{ bus: "north", p_nom: 1800 },
		),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("2 fields: bus, p_nom")).toBeVisible();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of north" }),
	);

	// Assert
	expect(await changes.findByText("p_nom: 1,800 → 2,000")).toBeVisible();
	expect(changes.queryByText("2 fields: bus, p_nom")).toBeNull();
});

test("a reference a rename's choice takes back to what the new version holds reads as already so", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "north" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("north"), bus("south")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update("Z1 gas", { bus: "south" }, { bus: "north" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("bus: north → south")).toBeVisible();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop north" }));

	// Assert
	const row = (await changes.findByText("already so in v4")).closest("li");
	expect(row).toHaveTextContent("Z1 gas");
	expect(row).toHaveClass("opacity-60");
	expect(changes.queryByText("bus: north → south")).toBeNull();
});

test("a reference to a name only Drop can answer that is the row's only change, and that the new version already holds, says it now names the new version's component rather than already so", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "south" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("south"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		{ op: "create", type: "buses", name: "south", id: "c1", body: {} },
		update("Z1 gas", { bus: "south" }, { bus: "west" }),
	]);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("bus now names v4's south")).toBeVisible();
	expect(changes.queryByText("already so in v4")).toBeNull();
});

const SHAPE_REFERENCES = {
	buses: [{ component_type: "Shape", field: "idx", pattern: null }],
};

test("a held typed reference retyped only in case from what the new version holds keeps its retype", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			generators: AT_V8,
			buses: [bus("north")],
			shapes: [
				{ component_type: "Shape", name: "S0", component: "Bus", idx: "north" },
			] as ComponentBody[],
		},
		referencedBy: SHAPE_REFERENCES,
	});
	storeDraft([
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { component: "bus", idx: "north" },
			before: { component: "Line", idx: "L1" },
		},
	]);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("component: Line → bus · v4 has Bus")).toBeVisible();
	expect(changes.queryByText("already so in v4")).toBeNull();
});

test("a held typed reference to a taken rename's old name, which the new version already holds, reads as already so once Keep is chosen", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			generators: AT_V8,
			buses: [bus("north"), bus("south")],
			shapes: [
				{ component_type: "Shape", name: "S0", component: "Bus", idx: "north" },
			] as ComponentBody[],
		},
		referencedBy: SHAPE_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { component: "Bus", idx: "north" },
			before: { component: "Line", idx: "L1" },
		},
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of north" }),
	);

	// Assert
	const row = (await changes.findByText("already so in v4")).closest("li");
	expect(row).toHaveTextContent("S0");
	expect(row).toHaveClass("opacity-60");
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));
	expect(await screen.findByText("Nothing is left to save.")).toBeVisible();
});

test("a typed reference to a component of another type that shares a renamed name is already so", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: { generators: FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			generators: [
				...AT_V8,
				{ component_type: "Generator", name: "north" },
			] as ComponentBody[],
			buses: [bus("north")],
			shapes: [
				{
					component_type: "Shape",
					name: "S0",
					component: "Generator",
					idx: "north",
				},
			] as ComponentBody[],
		},
		referencedBy: SHAPE_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "north2"),
		{
			op: "update",
			type: "shapes",
			name: "S0",
			patch: { component: "Generator", idx: "north" },
			before: { component: "Line", idx: "L1" },
		},
	]);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	const row = (await changes.findByText("already so in v4")).closest("li");
	expect(row).toHaveTextContent("S0");
});

test("a row the new version removed says nothing of what its references now name, as only Drop can answer it", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: AT_V8,
			buses: [bus("south"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		{ op: "create", type: "buses", name: "south", id: "c1", body: {} },
		update("Z9 oil", { bus: "south" }, { bus: "west" }),
	]);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("no longer in v4")).toBeVisible();
	expect(changes.queryByText("bus now names v4's south")).toBeNull();
});

test("a create that requires what a cascade delete takes is left out with its series, and the note and the toast say so", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: {
			generators: [
				...FIELDS,
				{
					...field("bus", { value_type: "string", rank: 3 }),
					references: {
						kind: "component",
						component_types: ["Bus"],
						type_from_field: null,
						component_type: null,
						strength: "required",
						also_catalogue: false,
					},
				},
			],
		},
		referencedBy: {
			buses: [{ component_type: "Generator", field: "bus", pattern: null }],
		},
		rows: {
			generators: AT_V8,
			buses: [{ component_type: "Bus", name: "B" }] as ComponentBody[],
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z9 gas",
				body: { bus: "B", carrier: "gas" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: { generators: { p_nom: { "Z9 gas": { "0": "1" } } } },
	});
	await open();

	// Act
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	const reapplyOn = dialog.getByRole("button", { name: "Move to v4" });
	await waitFor(() => expect(reapplyOn).toBeEnabled());

	// Assert
	const create =
		"1 new component is left out: it is deleted with what it refers to.";
	const series = "1 series edit is left out with the component it belongs to.";
	expect(changes.getByText("deleted with what it refers to")).toBeVisible();
	const note = dialog.getByRole("status", { name: "Left out" });
	expect(within(note).getByText(create)).toBeVisible();
	expect(within(note).getByText(series)).toBeVisible();
	await userEvent.click(reapplyOn);
	expect(
		await screen.findByText(`No clashes. ${create} ${series}`),
	).toBeVisible();
	expect(await stored()).toMatchObject({
		baseVersion: "v8",
		entries: [
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: {},
	});
});

test("an update that points at a create a cascade delete takes says the reference names nothing, in the list and the toast", async () => {
	// Arrange
	current = "v8";
	serve({
		fields: {
			generators: [
				...FIELDS,
				{
					...field("bus", { value_type: "string", rank: 3 }),
					references: {
						kind: "component",
						component_types: ["Bus"],
						type_from_field: null,
						component_type: null,
						strength: "required",
						also_catalogue: false,
					},
				},
			],
			shapes: [
				field("component", { value_type: "string", rank: 1 }),
				{
					...field("idx", { value_type: "string", rank: 2 }),
					references: {
						kind: "component",
						component_types: [],
						type_from_field: "component",
						component_type: null,
						strength: "required",
						also_catalogue: false,
					},
				},
			],
		},
		referencedBy: {
			buses: [{ component_type: "Generator", field: "bus", pattern: null }],
			generators: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
		rows: {
			generators: AT_V8,
			buses: [{ component_type: "Bus", name: "B" }] as ComponentBody[],
			shapes: [
				{
					component_type: "Shape",
					name: "S1",
					component: "Generator",
					idx: "Z1 gas",
				},
			] as ComponentBody[],
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z9 gas",
				body: { bus: "B", carrier: "gas" },
			},
			{
				op: "update",
				type: "shapes",
				name: "S1",
				patch: { idx: "Z9 gas" },
				before: { idx: "Z1 gas" },
			},
			{ op: "delete", type: "buses", name: "B", cascade: true, referrers: [] },
		],
		series: {},
	});
	await open();

	// Act
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	const reapplyOn = dialog.getByRole("button", { name: "Move to v4" });
	await waitFor(() => expect(reapplyOn).toBeEnabled());

	// Assert
	expect(
		changes.getByText("idx names Z9 gas, which is not in v4"),
	).toBeVisible();
	await userEvent.click(reapplyOn);
	expect(
		await screen.findByText("S1.idx names Z9 gas, which is not in v4.", {
			exact: false,
		}),
	).toBeVisible();
});

test("a rename onto a taken name can take the next free name, and the references the rename moved follow it", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "north" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("north"), bus("south"), bus("south 2")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "north", "south"),
		update("Z1 gas", { bus: "south" }, { bus: "north" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("south is taken in v4")).toBeVisible();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Use south 3 for north" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(await stored()).toEqual(
		expect.objectContaining({
			entries: [
				RENAME("buses", "north", "south 3"),
				update("Z1 gas", { bus: "south 3" }, { bus: "north" }),
			],
		}),
	);
});

test("a created row onto a taken name can take the next free name, and the references to it follow", async () => {
	// Arrange
	const track = startUserpilot();
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "west" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("south"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		{ op: "create", type: "buses", name: "south", id: "c1", body: {} },
		update("Z1 gas", { bus: "south" }, { bus: "west" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	expect(changes.getByText("south is taken in v4")).toBeVisible();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Use south 2 for south" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(await stored()).toEqual(
		expect.objectContaining({
			entries: [
				{ op: "create", type: "buses", name: "south 2", id: "c1", body: {} },
				update("Z1 gas", { bus: "south 2" }, { bus: "west" }),
			],
		}),
	);
	expect(moves(track)).toEqual([
		["changes_moved", { outcome: "moved", renamed: 1, dropped: 0 }],
	]);
});

// The draft renames south to west, then north to south; v8 holds west, and points Z2
// wind at east.
async function chainedRenames() {
	current = "v8";
	serve({
		rows: {
			generators: [
				{ ...AT_V8[0], bus: "north" },
				{ ...AT_V8[1], bus: "east" },
			] as ComponentBody[],
			buses: [bus("north"), bus("south"), bus("east"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		RENAME("buses", "south", "west"),
		update("Z2 wind", { bus: "west" }, { bus: "south" }),
		RENAME("buses", "north", "south"),
		update("Z1 gas", { bus: "south" }, { bus: "north" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	return { dialog, changes };
}

test("Keep the old name on chained renames takes each reference back to the component it named", async () => {
	// Arrange
	const { dialog, changes } = await chainedRenames();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of south" }),
	);
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of north" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(await stored()).toEqual(
		expect.objectContaining({
			entries: [update("Z2 wind", { bus: "south" }, { bus: "east" })],
		}),
	);
});

test("a free name on one of chained renames and Keep the old name on the other leave each reference on the component it named", async () => {
	// Arrange
	const { dialog, changes } = await chainedRenames();

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Keep the old name of south" }),
	);
	await userEvent.click(
		changes.getByRole("button", { name: "Use south 2 for north" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(await stored()).toEqual(
		expect.objectContaining({
			entries: [
				update("Z2 wind", { bus: "south" }, { bus: "east" }),
				RENAME("buses", "north", "south 2"),
				update("Z1 gas", { bus: "south 2" }, { bus: "north" }),
			],
		}),
	);
});

test("a plan whose read of one name's references finds it gone waits for the other reads before it plans again", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: AT_V8,
			stores: [{ component_type: "Store", name: "S1" }] as ComponentBody[],
			links: [{ component_type: "Link", name: "L1" }] as ComponentBody[],
		},
	});
	storeDraft([
		{ op: "create", type: "stores", name: "S1", id: "c1", body: {} },
		{ op: "create", type: "links", name: "L1", id: "c2", body: {} },
	]);
	const log: string[] = [];
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get("*/frameworks/:framework/component-types/stores", () => {
			log.push("stores");
			return NOT_FOUND();
		}),
		http.get("*/frameworks/:framework/component-types/links", async () => {
			log.push("links asked");
			await held;
			log.push("links answered");
		}),
	);
	const { queryClient } = await open();
	const typeRead = (type: string) => (query: Query) =>
		String(query.queryKey[0]).endsWith(`/component-types/${type}`);
	await userEvent.click(
		within(await band()).getByRole("button", { name: /^Move changes to/ }),
	);
	await waitFor(() => {
		expect(
			queryClient.getQueryCache().findAll({ predicate: typeRead("stores") })[0]
				?.state.status,
		).toBe("error");
		expect(
			queryClient.isFetching({
				predicate: (query) => !typeRead("links")(query),
			}),
		).toBe(0);
	});
	expect(log).toEqual(["stores", "links asked"]);

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(log.filter((each) => each === "stores").length).toBeGreaterThan(1),
	);
	expect(log.indexOf("links answered")).toBeLessThan(
		log.indexOf("stores", log.indexOf("stores") + 1),
	);
});

test("the change list scrolls inside its viewport, which carries the height cap", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	await open();

	// Act
	const dialog = await openReapply();

	// Assert
	const changes = await dialog.findByRole("list", {
		name: "Changes to move",
	});
	expect(changes.closest('[data-slot="scroll-area-viewport"]')).toHaveClass(
		"max-h-80",
	);
});

test("choosing a free name for a created row keeps the focus on its toggle", async () => {
	// Arrange
	current = "v8";
	serve({
		rows: {
			generators: [{ ...AT_V8[0], bus: "west" }, AT_V8[1]] as ComponentBody[],
			buses: [bus("south"), bus("west")],
		},
		referencedBy: BUS_REFERENCES,
	});
	storeDraft([
		{ op: "create", type: "buses", name: "south", id: "c1", body: {} },
		update("Z1 gas", { bus: "south" }, { bus: "west" }),
	]);
	await open();
	const dialog = await openReapply();
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);
	const toggle = changes.getByRole("button", { name: "Use south 2 for south" });

	// Act
	await userEvent.click(toggle);

	// Assert
	await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "true"));
	expect(toggle).toHaveFocus();
});

test("a retired version's 404 does not hide another read's failure on Apply", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	let down = false;
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ request }) =>
				down && new URL(request.url).searchParams.get("version") === "v8"
					? NOT_FOUND()
					: undefined,
		),
		http.get(
			"*/projects/:project/networks/:name/series\\:index",
			async ({ request }) => {
				if (!down || new URL(request.url).searchParams.get("version") !== "v8")
					return;
				await delay(50);
				return STORAGE_DOWN();
			},
		),
	);
	const { queryClient } = await open();
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	await act(async () =>
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) =>
				JSON.stringify(queryKey).includes('"version":"v8"'),
		}),
	);
	down = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	const alert = within(await dialog.findByRole("alert"));
	expect(alert.getByText("The results cannot be read.")).toBeVisible();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

test("a version saved while the draft is stored leaves the rows it read out of the cache", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	server.use(
		http.get("*/projects/:project/networks/:name", async () => {
			const draft = (await storedInIndexedDb("conductor", DRAFT_STORE, KEY)) as
				| { baseVersion: string }
				| undefined;
			return HttpResponse.json(
				getGetNetworkResponseMock({
					project: "gb",
					name: "zonal",
					framework: "pypsa",
					version_id: draft?.baseVersion === "v8" ? "v9" : "v8",
					status: "not_run",
					timesteps: [],
					component_counts: { generators: 2 },
				}),
			);
		}),
	);
	const { queryClient } = await open();
	const dialog = await openReapply();
	await dialog.findByRole("list", { name: "Changes to move" });
	const written = vi.spyOn(queryClient, "setQueryData");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Move to v4" }));

	// Assert
	expect(await screen.findByText("Moved to v4")).toBeVisible();
	expect(
		written.mock.calls.filter(
			([, data]) =>
				typeof data === "object" &&
				data !== null &&
				"version_id" in data &&
				data.version_id === "v8",
		),
	).toEqual([]);
});
