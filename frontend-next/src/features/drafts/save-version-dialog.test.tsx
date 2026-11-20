import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBatch,
	ComponentBody,
	FieldDescription,
	Run,
	RunCreate,
	RunMethod,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
	getGetNetworkVersionMockHandler,
	getUpdateNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkMethodsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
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
const RUNS = "*/projects/:project/networks/:name/runs";

const FIELDS: FieldDescription[] = [
	field("carrier", { value_type: "string", rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_max_pu", {
		group: "operation",
		default: 1,
		series: "optional",
		rank: 3,
	}),
];

const GENERATORS = [
	{ component_type: "Generator", name: "Z1 gas", carrier: "gas", p_nom: 1600 },
	{ component_type: "Generator", name: "Z2 wind", carrier: "wind", p_nom: 900 },
] as ComponentBody[];

const METHODS = [
	{
		name: "optimize",
		label: "Optimize",
		description: "Optimize the network.",
		preconditions: [],
		writes: "results",
		has_objective: true,
		options: [
			{
				name: "solver",
				label: "Solver",
				value_type: "string",
				default: "highs",
				allowed_values: ["highs", "gurobi"],
			},
		],
	},
] as RunMethod[];

const NUMBERS: Record<string, number> = { v7: 3, v8: 4 };
const STEPS = [
	"2026-01-01T00:00:00Z",
	"2026-01-01T01:00:00Z",
	"2026-01-01T02:00:00Z",
];
const EDIT = {
	op: "update",
	type: "generators",
	name: "Z1 gas",
	patch: { p_nom: 2000 },
	before: { p_nom: 1600 },
};
// The first step of Z2 wind's p_max_pu typed as 0.5.
const SERIES = { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } };

let current: string;
let batches: { body: ComponentBatch; ifMatch: string | null }[];
let solves: { body: RunCreate | null; ifMatch: string | null }[];

beforeEach(() => {
	current = "v7";
	batches = [];
	solves = [];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
	});
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: current,
				status: "not_run",
				timesteps: STEPS,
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
		getListFrameworkMethodsMockHandler({ items: METHODS }),
		getListNetworkMethodsMockHandler(() => ({
			version_id: current,
			items: [
				{
					name: "optimize",
					is_available: true,
					reason: null,
					detail: "This method can run on this version.",
				},
			],
		})),
		http.post(RUNS, async ({ request }) => {
			const text = await request.text();
			solves.push({
				body: text === "" ? null : (JSON.parse(text) as RunCreate),
				ifMatch: request.headers.get("If-Match"),
			});
			const run = getGetRunResponseMock({
				id: "r1",
				status: "queued",
				network: { project: "gb", name: "zonal", version_id: current },
			}) as Run;
			return HttpResponse.json(run, { status: 202 });
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
});

function saves() {
	server.use(
		http.post(BATCH, async ({ request }) => {
			batches.push({
				body: (await request.json()) as ComponentBatch,
				ifMatch: request.headers.get("If-Match"),
			});
			current = "v8";
			return HttpResponse.json({
				version_id: "v8",
				components: [],
				warnings: [],
				removed: [],
			});
		}),
	);
}

function refuses() {
	server.use(
		http.post(BATCH, async ({ request }) => {
			batches.push({
				body: (await request.json()) as ComponentBatch,
				ifMatch: request.headers.get("If-Match"),
			});
			return HttpResponse.json(
				{
					type: "/problems/invalid-component-attributes",
					title: "Invalid component attributes",
					status: 422,
					detail: "One component is invalid.",
					errors: [
						{
							location: "operations[0].p_nom",
							message: "p_nom must be at least 0 (got -5).",
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
}

async function open(path = `${NETWORK}/components/generators`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(
		gridTestId.cell("Z1 gas", "name"),
		{},
		{ timeout: 5000 },
	);
	await screen.findByRole("button", {
		name: /^Version 3, draft with 1 change/,
	});
	return rendered;
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

async function openSave() {
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to save" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /Save version/ }),
	);
	return within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
}

test("Save version sends one batch and clears the draft", async () => {
	// Arrange
	saves();
	await open();
	const dialog = await openSave();
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
		"Edit 1 generator",
	);
	expect(dialog.getByText("1 change")).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	expect(batches).toEqual([
		{
			ifMatch: '"v7"',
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
		},
	]);
	expect(
		await screen.findByRole("button", { name: "Version 4, open versions" }),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(screen.getByRole("button", { name: "Solve" })).toBeVisible();
});

test("a description is sent once added, and Keep editing sends nothing", async () => {
	// Arrange
	saves();
	await open();
	let dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	expect(batches).toEqual([]);
	dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Add description" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description" }),
		"Raise Z1",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.description).toBe("Raise Z1");
});

test("⌘S opens Save a new version while the draft holds a change", async () => {
	// Arrange
	await open();

	// Act
	fireEvent.keyDown(window, { key: "s", metaKey: true });

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();
});

test("Solve with a draft opens Save and solve, which saves and then solves the saved version", async () => {
	// Arrange
	saves();
	await open();
	expect(screen.queryByRole("button", { name: "Solve" })).toBeNull();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
		"Edit 1 generator",
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	expect(dialog.getByRole("button", { name: "Save only" })).toBeVisible();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() => expect(solves).toHaveLength(1));
	expect(batches).toHaveLength(1);
	expect(batches[0]?.ifMatch).toBe('"v7"');
	expect(solves[0]?.ifMatch).toBe('"v8"');
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(await stored()).toBeUndefined();
});

test("a refused save lists the refusal with Go to cell, which focuses the cell holding the server's text", async () => {
	// Arrange
	refuses();
	await open();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	expect(
		refusals.getByText("p_nom: p_nom must be at least 0 (got -5)."),
	).toBeVisible();
	expect(
		screen.getByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();

	// Act
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	const refused = await screen.findByTestId(
		gridTestId.cell("Z1 gas", "p_nom"),
		{},
		{ timeout: 5000 },
	);
	await waitFor(() => expect(refused).toHaveFocus());
	expect(
		within(refused).getByTitle("p_nom must be at least 0 (got -5)."),
	).toBeInTheDocument();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

// Read by hand: undici's formData() refuses the File that jsdom's realm hands it.
async function multipart(request: Request): Promise<Record<string, string>> {
	const boundary = /boundary=(.+)$/.exec(
		request.headers.get("content-type") ?? "",
	)?.[1];
	const text = await request.text();
	return Object.fromEntries(
		text.split(`--${boundary}`).flatMap((part) => {
			const name = /name="([^"]+)"/.exec(part)?.[1];
			const body = part.split("\r\n\r\n").slice(1).join("\r\n\r\n");
			return name === undefined ? [] : [[name, body.replace(/\r\n$/, "")]];
		}),
	);
}

function storeDraft(
	entries: unknown[],
	{
		series = SERIES,
		extra = {},
		held = { "Z2 wind": [1, 0.9, 0.8] },
		heldAt = "v7",
	}: {
		series?: object;
		extra?: object;
		held?: Record<string, number[]>;
		heldAt?: string;
	} = {},
) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries,
		series,
		...extra,
	});
	server.use(
		getGetNetworkSeriesMockHandler({
			version_id: heldAt,
			timesteps: STEPS,
			series: { generators: { p_max_pu: held } },
		}),
	);
}

async function openSeriesSave() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "More ways to save" });
	return openSave();
}

function seriesWrites() {
	const patches: unknown[] = [];
	server.use(
		getUpdateNetworkSeriesMockHandler(async ({ request }) => {
			patches.push(await request.json());
			return {
				version_id: "v7",
				version_number: 3,
				title: "A version",
				created_at: "2026-11-20T09:30:00Z",
				created: false,
				changed: [],
				unchanged: [],
			};
		}),
	);
	return patches;
}

test("a draft holding series saves them with its components, and its series part is cleared", async () => {
	// Arrange
	storeDraft([EDIT]);
	const sent: { batch: unknown; series: unknown; ifMatch: string | null }[] =
		[];
	server.use(
		http.post(BATCH, async ({ request }) => {
			const parts = await multipart(request);
			sent.push({
				batch: JSON.parse(parts.batch ?? ""),
				series: JSON.parse(parts.series ?? ""),
				ifMatch: request.headers.get("If-Match"),
			});
			current = "v8";
			return HttpResponse.json({
				version_id: "v8",
				components: [],
				warnings: [],
				removed: [],
			});
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "More ways to save" });
	const dialog = await openSave();
	expect(dialog.getByText("2 changes")).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toEqual({
		ifMatch: '"v7"',
		batch: {
			title: "Edit 1 generator; edit p_max_pu for 1 generator",
			operations: [
				{
					op: "update",
					type: "generators",
					name: "Z1 gas",
					body: { p_nom: 2000 },
				},
			],
		},
		series: { generators: { p_max_pu: { "Z2 wind": [0.5, 0.9, 0.8] } } },
	});
	expect(
		await screen.findByRole("button", { name: "Version 4, open versions" }),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a draft of series alone is saved through the series route", async () => {
	// Arrange
	storeDraft([]);
	const patches: {
		body: unknown;
		title: string | null;
		ifMatch: string | null;
	}[] = [];
	server.use(
		getUpdateNetworkSeriesMockHandler(async ({ request }) => {
			patches.push({
				body: await request.json(),
				title: new URL(request.url).searchParams.get("title"),
				ifMatch: request.headers.get("If-Match"),
			});
			current = "v8";
			return {
				version_id: "v8",
				version_number: 4,
				title: "Edit p_max_pu for 1 generator",
				created_at: "2026-11-20T09:30:00Z",
				created: true,
				changed: [],
				unchanged: [],
			};
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "More ways to save" });
	const dialog = await openSave();
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
		"Edit p_max_pu for 1 generator",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toEqual({
		body: { generators: { p_max_pu: { "Z2 wind": [0.5, 0.9, 0.8] } } },
		title: "Edit p_max_pu for 1 generator",
		ifMatch: '"v7"',
	});
	expect(batches).toEqual([]);
	expect(
		await screen.findByRole("button", { name: "Version 4, open versions" }),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a series fallback is read at the draft's base, not from rows cached at a newer version", async () => {
	// Arrange
	storeDraft([], { held: {} });
	server.use(
		getListComponentsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			const items = GENERATORS.map((row) =>
				row.name === "Z2 wind"
					? { ...row, p_max_pu: version === "v7" ? 0.6 : 0.7 }
					: row,
			);
			return {
				version_id: version ?? "v7",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	const patches: unknown[] = [];
	server.use(
		getUpdateNetworkSeriesMockHandler(async ({ request }) => {
			patches.push(await request.json());
			current = "v8";
			return {
				version_id: "v8",
				version_number: 4,
				title: "A version",
				created_at: "2026-11-20T09:30:00Z",
				created: true,
				changed: [],
				unchanged: [],
			};
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toEqual({
		generators: { p_max_pu: { "Z2 wind": [0.5, 0.6, 0.6] } },
	});
});

test("a draft whose parts rest on different versions is not written", async () => {
	// Arrange
	saves();
	// The series read answers at the series' own base, so only the parts' check stops it.
	storeDraft([EDIT], { extra: { seriesBaseVersion: "v6" }, heldAt: "v6" });
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await dialog.findByText("The network version changed. Your draft is kept."),
	).toBeVisible();
	expect(batches).toEqual([]);
	expect(await stored()).toMatchObject({ seriesBaseVersion: "v6" });
});

test("series the network holds since the draft was made are stale: nothing is written and the draft is kept", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([], { heldAt: "v8" });
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await dialog.findByText("The network version changed. Your draft is kept."),
	).toBeVisible();
	expect(patches).toEqual([]);
	expect(await stored()).toMatchObject({ series: SERIES });
});

test("series edits that leave every series as held send nothing, clear the draft and say so", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([], {
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "1" } } } },
	});
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeVisible();
	expect(patches).toEqual([]);
	expect(await stored()).toBeUndefined();
});

test("a series write the server finds unchanged says Nothing changed.", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([]);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeVisible();
	expect(patches).toHaveLength(1);
});

test("a series cell that is no number keeps the dialog open with the timestep it leaves empty", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([], {
		series: { generators: { p_max_pu: { "Z2 wind": { "1": "lots" } } } },
	});
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await dialog.findByText("Z2 wind p_max_pu has no value at 1 timestep."),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("a series that cannot be read says so, and is not taken for a refusal", async () => {
	// Arrange
	storeDraft([]);
	server.use(
		http.get("*/projects/:project/networks/:name/series", () =>
			HttpResponse.json(
				{
					type: "/problems/validation-failed",
					title: "Validation failed",
					status: 422,
					detail: "The store is unavailable.",
					errors: [
						{
							location: "Generator.Z2 wind.p_max_pu",
							message: "Not a readable attribute.",
						},
					],
				},
				{ status: 422 },
			),
		),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await dialog.findByText("The store is unavailable.")).toBeVisible();
	expect(dialog.queryByRole("list", { name: "Refused changes" })).toBeNull();
});

test("a refused series of a series-only save lists it with Go to cell, which focuses the cell holding the server's text", async () => {
	// Arrange
	storeDraft([]);
	server.use(
		getUpdateNetworkSeriesMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/invalid-uploaded-series",
					title: "Invalid series",
					status: 422,
					detail: "One series is invalid.",
					errors: [
						{
							location: "Generator.Z2 wind.p_max_pu",
							message: "p_max_pu must be at most 1 (got 1.5).",
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
	const dialog = await openSeriesSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	expect(
		refusals.getByText("p_max_pu: p_max_pu must be at most 1 (got 1.5)."),
	).toBeVisible();

	// Act
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));

	// Assert
	const refused = screen.getByTestId(gridTestId.cell("Z2 wind", "p_max_pu"));
	await waitFor(() => expect(refused).toHaveFocus());
	expect(
		within(refused).getByTitle("p_max_pu must be at most 1 (got 1.5)."),
	).toBeInTheDocument();
});
