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
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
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

function storeDraft(entries: unknown[]) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries,
		series: SERIES,
	});
	server.use(
		getGetNetworkSeriesMockHandler({
			version_id: "v7",
			timesteps: STEPS,
			series: { generators: { p_max_pu: { "Z2 wind": [1, 0.9, 0.8] } } },
		}),
	);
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
