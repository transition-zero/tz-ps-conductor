import type {
	ComponentBatch,
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
	getGetNetworkVersionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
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

const KEY = draftKey("gb", "zonal");
const BATCH = "*/projects/:project/networks/:name/components\\:batch";
const NUMBERS: Record<string, number> = { v7: 3, v8: 4 };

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
	arrange({ fields: { generators: FIELDS }, rows: { generators: AT_V8 } });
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
});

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
	await screen.findByTestId(
		gridTestId.cell("Z1 gas", "name"),
		{},
		{ timeout: 5000 },
	);
	return rendered;
}

const band = () => screen.findByRole("region", { name: "Stale draft" });

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

test("a version bump makes the draft stale: the chip turns red, the band shows and Discard leaves the tab row", async () => {
	// Arrange
	storeDraft([RAISE_Z1]);
	const { queryClient } = await open();
	await screen.findByRole("button", {
		name: /^Version 3, draft with 1 change/,
	});
	expect(screen.queryByRole("region", { name: "Stale draft" })).toBeNull();

	// Act
	current = "v8";
	await act(() =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	const shown = within(await band());
	expect(
		shown.getByText(
			"zonal changed to v4 while you were editing. Your 1 change sits on v3.",
		),
	).toBeVisible();
	expect(shown.getByRole("button", { name: "Discard" })).toBeVisible();
	expect(shown.getByRole("button", { name: "Re-apply on v4…" })).toBeVisible();
	const chip = await screen.findByRole("button", {
		name: "Version 3, stale draft, open versions",
	});
	expect(chip).toHaveTextContent("V3 · Stale");
	expect(screen.getAllByRole("button", { name: "Discard" })).toHaveLength(1);
});

test("Save is blocked while the draft is stale: Save and solve and ⌘S open Re-apply", async () => {
	// Arrange
	current = "v8";
	storeDraft([RAISE_Z1]);
	await open();
	await band();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Re-apply your changes on v4",
	});
	expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull();
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	fireEvent.keyDown(window, { key: "s", metaKey: true });
	expect(
		await screen.findByRole("dialog", { name: "Re-apply your changes on v4" }),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
	expect(batches).toEqual([]);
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
		within(await band()).getByRole("button", { name: "Re-apply on v4…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Re-apply your changes on v4" }),
	);
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to re-apply" }),
	);
	expect(
		changes.getByText("p_nom: 1,600 → 2,000 · v4 has 1,800"),
	).toBeVisible();
	expect(changes.getByText("already so in v4")).toBeVisible();
	expect(changes.getByText("no longer in v4")).toBeVisible();
	expect(
		dialog.getByText("1 field was also changed in v4. Yours replaces it."),
	).toBeVisible();
	const reapply = dialog.getByRole("button", { name: "Re-apply on v4" });
	expect(reapply).toBeDisabled();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop Z3 coal" }));
	await userEvent.click(reapply);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Re-apply your changes on v4" }),
		).toBeNull(),
	);
	expect(await screen.findByText("Re-applied on v4")).toBeVisible();
	expect(screen.queryByRole("region", { name: "Stale draft" })).toBeNull();
	expect(
		await screen.findByRole("button", {
			name: /^Version 4, draft with 1 change/,
		}),
	).toBeVisible();
	expect(await stored()).toMatchObject({
		baseVersion: "v8",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1800 })],
	});
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to save" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /Save version/ }),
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
			screen.getByRole("button", { name: "More ways to save" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: /Save version/ }),
		);
		const save = within(
			await screen.findByRole("dialog", { name: "Save a new version" }),
		);

		// Act
		await userEvent.click(save.getByRole("button", { name: "Save v4" }));

		// Assert
		expect(
			await screen.findByRole("dialog", {
				name: "Re-apply your changes on v4",
			}),
		).toBeVisible();
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull();
		expect(await band()).toBeVisible();
		expect(await stored()).toMatchObject({ baseVersion: "v7" });
	},
);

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
		await screen.findByRole("button", { name: "More ways to save" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /Save version/ }),
	);
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);

	// Act
	await userEvent.click(save.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Re-apply your changes on v4" }),
	).toBeVisible();
	expect(await band()).toBeVisible();
	expect(batches).toEqual([]);
});

test("Re-apply carries the draft's series onto the new version", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: SERIES,
	});
	await open();
	await userEvent.click(
		within(await band()).getByRole("button", { name: "Re-apply on v4…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Re-apply your changes on v4" }),
	);
	await dialog.findByRole("list", { name: "Changes to re-apply" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Re-apply on v4" }));

	// Assert
	expect(await screen.findByText("Re-applied on v4")).toBeVisible();
	expect(await stored()).toMatchObject({
		baseVersion: "v8",
		series: SERIES,
		seriesBaseAxis: { count: 0 },
	});
});

async function reapply() {
	await open();
	await userEvent.click(
		within(await band()).getByRole("button", { name: "Re-apply on v4…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Re-apply your changes on v4" }),
	);
	await dialog.findByRole("list", { name: "Changes to re-apply" });
	await userEvent.click(dialog.getByRole("button", { name: "Re-apply on v4" }));
	expect(await screen.findByText("Re-applied on v4")).toBeVisible();
}

test("Re-apply leaves out the series edits once the time axis has changed", async () => {
	// Arrange
	current = "v8";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [RAISE_Z1],
		series: SERIES,
		seriesBaseAxis: {
			count: 3,
			first: "2026-01-01T00:00:00Z",
			last: "2026-01-01T02:00:00Z",
		},
	});

	// Act
	await reapply();

	// Assert
	expect(await stored()).toEqual(
		expect.objectContaining({ baseVersion: "v8", series: {} }),
	);
});

test("Re-apply leaves out the series edits of a component the new version no longer holds", async () => {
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
	await reapply();

	// Assert
	expect(await stored()).toEqual(
		expect.objectContaining({ baseVersion: "v8", series: SERIES }),
	);
});
