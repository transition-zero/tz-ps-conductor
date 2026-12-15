import {
	getEditComponentsWithFormDataMockHandler,
	getEditComponentsWithJsonMockHandler,
	getListComponentsMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBatch,
	ComponentBody,
	FieldDescription,
	Run,
	RunCreate,
	RunMethod,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListAllNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
	getGetNetworkVersionMockHandler,
	getUpdateNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getListFrameworkComponentTypesMockHandler,
	getListFrameworkMethodsMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getCreateRunMockHandler,
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { createEntry, editField } from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateDraft,
	writeDraft,
} from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, field, NETWORK, PYPSA } from "@/test/components";
import { cellOf } from "@/test/grid-rows";
import {
	abortIndexedDbCommits,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import { installMultipartFormData } from "@/test/multipart-form-data";
import { overviewReads } from "@/test/overview-reads";
import { queryObserversNotified } from "@/test/query";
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
import { anotherTab } from "@/test/web-locks";
import { toast } from "@/ui/toast";

installMultipartFormData();

const onMac = vi.hoisted(() => ({ value: true }));

vi.mock("@/features/drafts/constants", () => ({
	get ON_MAC() {
		return onMac.value;
	},
}));

const gate = vi.hoisted(() => ({
	hold: undefined as Promise<void> | undefined,
}));

vi.mock("@/features/drafts/store", async (original) => {
	const store = await original<typeof import("@/features/drafts/store")>();
	return {
		...store,
		draftsSettled: async () => {
			await gate.hold;
			return store.draftsSettled();
		},
	};
});

const KEY = draftKey("gb", "zonal");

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
		is_offered: true,
		options: [
			{
				name: "solver",
				label: "Solver",
				value_type: "string",
				default: "highs",
				allowed_values: [
					{ value: "highs", label: "HiGHS" },
					{ value: "gurobi", label: "Gurobi" },
				],
				group: { slug: "pypsa", label: "PyPSA" },
				writes_inputs: false,
			},
		],
	},
] as RunMethod[];

const NUMBERS: Record<string, number> = { v7: 3, v8: 4, v9: 5 };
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
const update = (
	type: string,
	name: string,
	field: string,
	from: unknown,
	to: unknown,
) => ({
	op: "update",
	type,
	name,
	patch: { [field]: to },
	before: { [field]: from },
});

let current: string;
let batches: { body: ComponentBatch; ifMatch: string | null }[];
let solves: { body: RunCreate | null; ifMatch: string | null }[];
beforeEach(() => {
	overviewReads();
	onMac.value = true;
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
					warnings: [],
				},
			],
		})),
		getCreateRunMockHandler(async ({ request }) => {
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
			return run;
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

function saves(written = "v8", during: () => unknown = () => {}) {
	server.use(
		getEditComponentsWithJsonMockHandler(async ({ request }) => {
			batches.push({
				body: (await request.json()) as ComponentBatch,
				ifMatch: request.headers.get("If-Match"),
			});
			await during();
			current = written;
			return {
				version_id: written,
				components: [],
				warnings: [],
				removed: [],
			};
		}),
	);
}

function refuses(
	errors = [
		{
			location: "operations[0].p_nom",
			message: "p_nom must be at least 0 (got -5).",
		},
	],
	during: () => Promise<void> | void = () => {},
) {
	server.use(
		getEditComponentsWithJsonMockHandler(async ({ request }) => {
			batches.push({
				body: (await request.json()) as ComponentBatch,
				ifMatch: request.headers.get("If-Match"),
			});
			await during();
			throw HttpResponse.json(
				{
					type: "/problems/invalid-component-attributes",
					title: "Invalid component attributes",
					status: 422,
					detail: "One component is invalid.",
					errors,
				},
				{ status: 422 },
			);
		}),
	);
}

async function open(path = `${NETWORK}/components/generators`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await screen.findByRole("button", {
		name: /^V3 · Draft · 1 change/,
	});
	return rendered;
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

// Every record the draft store puts, as it puts it.
function watchPuts(puts: { baseVersion?: string }[]) {
	const watch = (db: IDBDatabase) => {
		const transaction = db.transaction.bind(db);
		db.transaction = ((...given: Parameters<typeof db.transaction>) => {
			const begun = transaction(...given);
			const objectStore = begun.objectStore.bind(begun);
			begun.objectStore = (name: string) => {
				const store = objectStore(name);
				const put = store.put.bind(store);
				store.put = (value: unknown, key?: IDBValidKey) => {
					puts.push(structuredClone(value) as { baseVersion?: string });
					return put(value, key);
				};
				return store;
			};
			return begun;
		}) as typeof db.transaction;
	};
	const open = indexedDB.open.bind(indexedDB);
	const spy = vi.spyOn(indexedDB, "open").mockImplementation((...args) => {
		const opening = open(...args);
		// A request has no result until it succeeds, so the connection is wrapped there.
		let succeeded: IDBOpenDBRequest["onsuccess"] = null;
		Object.defineProperty(opening, "onsuccess", {
			get: () => succeeded,
			set: (handler: IDBOpenDBRequest["onsuccess"]) => {
				succeeded =
					handler === null
						? null
						: (event) => {
								watch(opening.result);
								return handler.call(opening, event);
							};
			},
		});
		return opening;
	});
	onTestFinished(() => spy.mockRestore());
}

function storeEntries(entries: unknown[], series: object = {}) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries,
		series,
	});
}

const pressSave = (init: KeyboardEventInit = {}) =>
	fireEvent.keyDown(window, { key: "s", code: "KeyS", metaKey: true, ...init });

async function refuseAndGoTo() {
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
}

async function openSave() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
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
		await screen.findByRole("button", {
			name: "V4 · A version, open versions",
		}),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(screen.getByRole("button", { name: "Solve" })).toBeVisible();
}, 15_000);

test("a save tells the network's other tabs, once the draft is cleared", async () => {
	// Arrange
	saves();
	await open();
	const dialog = await openSave();
	const heard: unknown[] = [];
	const other = new BroadcastChannel("conductor.drafts");
	other.onmessage = ({ data }) => heard.push(data);
	onTestFinished(() => other.close());

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "saved", key: KEY }),
	);
	expect(heard.indexOf(KEY)).toBeLessThan(
		heard.findIndex((message) => typeof message === "object"),
	);
	expect(heard.indexOf(KEY)).toBeGreaterThanOrEqual(0);
}, 15_000);

test("a save that deleted a component leaves none of that component's series in the draft", async () => {
	// Arrange
	storeEntries(
		[
			{
				op: "delete",
				type: "generators",
				name: "Z1 gas",
				cascade: false,
				referrers: [],
			},
		],
		{ generators: { p_max_pu: { "Z1 gas": { "0": "1" } } } },
	);
	saves();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	expect(batches[0]?.body.operations).toEqual([
		{ op: "delete", type: "generators", name: "Z1 gas" },
	]);
	expect(await stored()).toBeUndefined();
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
	expect(
		await screen.findByRole("button", {
			name: "V4 · A version, open versions",
		}),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
	expect(batches).toHaveLength(1);
	expect(batches[0]?.body.description).toBe("Raise Z1");
});

test("⌘S opens Save a new version while the draft holds a change", async () => {
	// Arrange
	await open();

	// Act
	fireEvent.keyDown(window, { key: "s", code: "KeyS", metaKey: true });

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();
});

test("Solve with a draft opens Save and solve, which saves and then solves the saved version", async () => {
	// Arrange
	saves();
	const { router } = await open();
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
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/solve`),
	);
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(batches).toHaveLength(1);
	expect(batches[0]?.ifMatch).toBe('"v7"');
	expect(solves).toHaveLength(1);
	expect(solves[0]?.ifMatch).toBe('"v8"');
	expect(await stored()).toBeUndefined();
});

test("a solve option's ⓘ in Save and solve opens its help card on a click", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "About Optimize" }));

	// Assert
	const help = within(await screen.findByRole("dialog", { name: "Optimize" }));
	expect(help.getByText("Optimize the network.")).toBeVisible();
});

test("Save only in the combined dialog saves the draft and starts no solve", async () => {
	// Arrange
	saves();
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save only" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(batches).toHaveLength(1);
	expect(await stored()).toBeUndefined();
	expect(solves).toEqual([]);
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
	expect(refusals.getByText("Generator")).toBeVisible();
	expect(
		screen.getByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();

	// Act
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	const refused = await screen.findByTestId(gridTestId.cell("Z1 gas", "p_nom"));
	await waitFor(() => expect(refused).toHaveFocus());
	expect(
		within(refused).getByTitle("p_nom must be at least 0 (got -5)."),
	).toBeInTheDocument();
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

test("a save leaves an edit it did not send on the old base, and never stores the sent entries on the new version", async () => {
	// Arrange
	const puts: { baseVersion?: string }[] = [];
	watchPuts(puts);
	saves("v8", () =>
		updateDraft("gb", "zonal", "v7", (draft) =>
			editField(
				draft,
				{ type: "generators", name: "Z2 wind" },
				"p_nom",
				950,
				GENERATORS[1],
			),
		),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	expect(await stored()).toMatchObject({
		baseVersion: "v7",
		entries: [update("generators", "Z2 wind", "p_nom", 900, 950)],
	});
	expect(puts.filter((record) => record.baseVersion === "v8")).toEqual([]);
	expect(puts.length).toBeGreaterThan(0);
});

test("a solve refused after the save landed is tried again on the saved version, without a second save", async () => {
	// Arrange
	saves();
	let refuseRun = true;
	server.use(
		getCreateRunMockHandler(async ({ request }) => {
			solves.push({ body: null, ifMatch: request.headers.get("If-Match") });
			if (refuseRun) {
				refuseRun = false;
				throw HttpResponse.json(
					{
						type: "/problems/validation-failed",
						title: "Refused",
						status: 422,
						detail: "The solver is busy.",
					},
					{ status: 422 },
				);
			}
			return getGetRunResponseMock({
				id: "r1",
				status: "queued",
				network: { project: "gb", name: "zonal", version_id: current },
			});
		}),
	);
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	expect(await dialog.findByText("The solver is busy.")).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
		"Edit 1 generator",
	);
	expect(dialog.getByRole("button", { name: "Keep editing" })).toBeEnabled();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() => expect(solves).toHaveLength(2));
	expect(solves[1]?.ifMatch).toBe('"v8"');
	expect(batches).toHaveLength(1);
});

test("Escape and ⌘S change nothing while the save is being sent", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	saves("v8", () => held);
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await waitFor(() => expect(batches).toHaveLength(1));

	// Act
	await userEvent.keyboard("{Escape}");
	pressSave();

	// Assert
	expect(screen.getByRole("dialog", { name: "Save and solve" })).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
	expect(dialog.queryByRole("button", { name: "Close" })).toBeNull();
	let solved = () => {};
	const solving = new Promise<void>((resolve) => {
		solved = resolve;
	});
	server.use(
		getCreateRunMockHandler(async () => {
			solves.push({ body: null, ifMatch: "held" });
			await solving;
			return getGetRunResponseMock({
				id: "r1",
				status: "queued",
				network: { project: "gb", name: "zonal", version_id: current },
			});
		}),
	);
	release();
	await waitFor(() => expect(solves).toHaveLength(1));
	await userEvent.keyboard("{Escape}");
	expect(screen.getByRole("dialog", { name: "Save and solve" })).toBeVisible();
	solved();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
});

test.each([
	[
		"another project's network of the same name",
		{ project: "uk", name: "zonal" },
	],
	["an earlier version", { project: "gb", name: "zonal", version: "v3" }],
])("the Save dialog closes when the page moves to %s", async (_, params) => {
	// Arrange
	saves();
	const { router } = await open();
	await openSave();

	// Act
	await act(async () =>
		"version" in params
			? router.navigate({
					to: "/projects/$project/networks/$name/versions/$version/components",
					params,
				})
			: router.navigate({
					to: "/projects/$project/networks/$name/components",
					params,
				}),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	expect(useSaveVersion.getState().network).toBeNull();
	expect(batches).toEqual([]);
});

test("the Save dialog stays open while its save is sent, though the page moves to another network", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	saves("v8", () => held);
	const { router } = await open();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await waitFor(() => expect(batches).toHaveLength(1));

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components",
			params: { project: "uk", name: "zonal" },
		}),
	);

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(
		screen.getByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();
	release();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
});

test("the Save dialog closes when the shell unmounts", async () => {
	// Arrange
	const { unmount } = await open();
	await openSave();

	// Act
	unmount();

	// Assert
	expect(useSaveVersion.getState().network).toBeNull();
});

test("⌘S does nothing while the Save dialog is open", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	await screen.findByRole("dialog", { name: "Save and solve" });

	// Act
	pressSave();

	// Assert
	expect(screen.getByRole("dialog", { name: "Save and solve" })).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("a held-down ⌘S opens nothing", async () => {
	// Arrange
	await open();

	// Act
	pressSave({ repeat: true });

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("⌘S does nothing while another dialog is open", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await screen.findByRole("dialog", { name: "Discard the draft?" });

	// Act
	pressSave();

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("⌘S another handler took opens nothing", async () => {
	// Arrange
	await open();
	const take = (event: KeyboardEvent) => event.preventDefault();
	document.addEventListener("keydown", take);

	// Act
	fireEvent.keyDown(document.body, { key: "s", code: "KeyS", metaKey: true });

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	document.removeEventListener("keydown", take);
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("the toast names the version the server wrote, past a gap in the numbers", async () => {
	// Arrange
	saves("v9");
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await screen.findByText("Saved v5")).toBeVisible();
});

test("a save the server finds unchanged says so and still solves the base version", async () => {
	// Arrange
	saves("v7");
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	await waitFor(() => expect(solves).toHaveLength(1));
	expect(solves[0]?.ifMatch).toBe('"v7"');
	expect(await stored()).toBeUndefined();
});

test("a solve that fails after a save the server found unchanged is tried again on the base version", async () => {
	// Arrange
	saves("v7");
	const sent: (string | null)[] = [];
	server.use(
		getCreateRunMockHandler(({ request }) => {
			sent.push(request.headers.get("If-Match"));
			if (sent.length === 1) {
				throw HttpResponse.json(
					{
						type: "/problems/unavailable",
						title: "Unavailable",
						status: 503,
						detail: "The server is busy.",
					},
					{ status: 503 },
				);
			}
			return getGetRunResponseMock({
				id: "r1",
				status: "queued",
				network: { project: "gb", name: "zonal", version_id: "v7" },
			});
		}),
	);
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	expect(await dialog.findByText("The server is busy.")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Save and solve" })).toBeEnabled();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(sent).toEqual(['"v7"', '"v7"']);
	expect(batches).toHaveLength(1);
});

test("a save that landed while the browser refused to clear the draft says the old draft was kept, not that the draft is unstored", async () => {
	// Arrange
	saves("v8", () => {
		abortIndexedDbCommits();
	});
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await screen.findByText("Saved v4")).toBeVisible();
	expect(
		await screen.findByText(
			"The version saved, but this browser kept the old draft. Discard it if it comes back.",
		),
	).toBeVisible();
	expect(
		screen.queryByText("This browser would not store your draft."),
	).toBeNull();
});

test("a save the server found unchanged while the browser refused to clear the draft does not say a version saved", async () => {
	// Arrange
	saves("v7", () => {
		abortIndexedDbCommits();
	});
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await screen.findByText(
			"Nothing changed, but this browser kept the old draft. Discard it if it comes back.",
		),
	).toBeVisible();
	expect(
		screen.queryByText(
			"The version saved, but this browser kept the old draft. Discard it if it comes back.",
		),
	).toBeNull();
});

test("a method the saved version cannot run is not solved", async () => {
	// Arrange
	saves();
	server.use(
		getListNetworkMethodsMockHandler(() => ({
			version_id: current,
			items: [
				{
					name: "optimize",
					is_available: current !== "v8",
					reason: null,
					warnings: [],
					detail:
						current === "v8"
							? "This version has no buses."
							: "This method can run on this version.",
				},
			],
		})),
	);
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await dialog.findByText("This version has no buses.")).toBeVisible();
	expect(batches).toHaveLength(1);
	expect(solves).toEqual([]);
});

test("a method the base version cannot run is saved and solved when the saved version can run it", async () => {
	// Arrange
	saves();
	let judged = 0;
	server.use(
		getListNetworkMethodsMockHandler(() => {
			judged += 1;
			return {
				version_id: current,
				items: [
					{
						name: "optimize",
						is_available: current === "v8",
						reason: null,
						warnings: [],
						detail:
							current === "v8"
								? "This method can run on this version."
								: "This version has no buses.",
					},
				],
			};
		}),
	);
	const { queryClient } = await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await waitFor(() => expect(judged).toBeGreaterThan(0));
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	await act(async () => queryObserversNotified());

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() => expect(solves).toHaveLength(1));
	expect(solves[0]?.ifMatch).toBe('"v8"');
});

const SET_POINTS =
	"This version holds dispatch set points (p_set), and an optimise keeps them.";

// The methods read of each version, which warns of set points on v8 alone; `available`
// says whether v8 can run Optimise.
function judgesSetPointsOnV8(available = true, held?: Promise<void>) {
	server.use(
		getListNetworkMethodsMockHandler(async () => {
			const at = current;
			if (at === "v7" && held !== undefined) await held;
			return {
				version_id: at,
				items: [
					{
						name: "optimize",
						is_available: at !== "v8" || available,
						reason: null,
						detail: "This method can run on this version.",
						warnings:
							at === "v8"
								? [{ type: "dispatch_fixed", detail: SET_POINTS }]
								: [],
					},
				],
			};
		}),
	);
}

function optimiseOn(version: string) {
	return getGetRunResponseMock({
		id: "r1",
		status: "queued",
		method: "optimize",
		solve_params: {},
		network: { project: "gb", name: "zonal", version_id: version },
	}) as Run;
}

function runStarts() {
	server.use(
		getCreateRunMockHandler(async ({ request }) => {
			solves.push({
				body: null,
				ifMatch: request.headers.get("If-Match"),
			});
			return optimiseOn(current);
		}),
	);
}

const setPointNotice = () => screen.queryByRole("dialog", { name: SET_POINTS });

test("a Save and solve whose saved version holds set points says so once the run is submitted", async () => {
	// Arrange
	saves();
	judgesSetPointsOnV8();
	runStarts();
	await open();
	const dialog = await openSaveAndSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await screen.findByRole("dialog", { name: SET_POINTS })).toBeVisible();
	expect(solves).toHaveLength(1);
});

test("a Save and solve's set point notice stays in front of the saved version's notice that lands after it", async () => {
	// Arrange
	saves();
	judgesSetPointsOnV8();
	runStarts();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	server.use(
		getGetNetworkVersionMockHandler(async ({ params }) => {
			if (params.versionId === "v8") await held;
			return {
				version_id: String(params.versionId),
				version_number: NUMBERS[String(params.versionId)] ?? 1,
				title: "A version",
				created_at: "2026-11-01T09:30:00Z",
				copied_from: null,
				parent_version_id: null,
				status: "not_run",
			};
		}),
	);
	await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await waitFor(() => expect(solves).toHaveLength(1));

	// Act
	release();

	// Assert
	await screen.findByRole("dialog", { name: /^Saved v/ });
	const notice = (
		await screen.findByText(SET_POINTS, { selector: "[data-slot=toast-title]" })
	).closest("[data-slot=toast-content]") as HTMLElement;
	expect(notice).not.toHaveAttribute("data-behind");
});

test("a Save and solve says the saved version holds set points although the saved version's number is never read", async () => {
	// Arrange
	saves();
	judgesSetPointsOnV8();
	runStarts();
	server.use(
		getGetNetworkVersionMockHandler(async ({ params }) => {
			if (params.versionId === "v8") await delay("infinite");
			return {
				version_id: String(params.versionId),
				version_number: NUMBERS[String(params.versionId)] ?? 1,
				title: "A version",
				created_at: "2026-11-01T09:30:00Z",
				copied_from: null,
				parent_version_id: null,
				status: "not_run",
			};
		}),
	);
	await open();
	const dialog = await openSaveAndSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await screen.findByRole("dialog", { name: SET_POINTS })).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /^Saved/ })).toBeNull();
});

test("a Save and solve whose read of the saved version's methods failed once reads it again and says it holds set points", async () => {
	// Arrange
	saves();
	runStarts();
	let failed = false;
	server.use(
		getListNetworkMethodsMockHandler(() => {
			const at = current;
			if (at === "v8" && !failed) {
				failed = true;
				throw HttpResponse.json(
					{ type: "/problems/unavailable", title: "Down", status: 503 },
					{ status: 503 },
				);
			}
			return {
				version_id: at,
				items: [
					{
						name: "optimize",
						is_available: true,
						reason: null,
						detail: "This method can run on this version.",
						warnings:
							at === "v8"
								? [{ type: "dispatch_fixed", detail: SET_POINTS }]
								: [],
					},
				],
			};
		}),
	);
	await open();
	const dialog = await openSaveAndSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await screen.findByRole("dialog", { name: SET_POINTS })).toBeVisible();
	expect(failed).toBe(true);
	expect(solves).toHaveLength(1);
});

test("a Save and solve the saved version cannot run shows no set point notice", async () => {
	// Arrange
	saves();
	judgesSetPointsOnV8(false);
	runStarts();
	await open();
	const dialog = await openSaveAndSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(
		await dialog.findByText("This method can run on this version."),
	).toBeVisible();
	expect(solves).toEqual([]);
	expect(setPointNotice()).toBeNull();
});

test("a Save and solve whose answer was lost says the saved version holds set points once it claims the run that started", async () => {
	// Arrange
	saves();
	judgesSetPointsOnV8();
	let started: Run | undefined;
	server.use(
		getCreateRunMockHandler(() => {
			started = optimiseOn("v8");
			throw HttpResponse.error();
		}),
		getListRunsMockHandler(() => {
			const items = started === undefined ? [] : [started];
			return { items, total: items.length, limit: 200, offset: 0 };
		}),
	);
	const { router } = await open();
	const dialog = await openSaveAndSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/solve`),
	);
	expect(await screen.findByRole("dialog", { name: SET_POINTS })).toBeVisible();
	expect(screen.getAllByRole("dialog", { name: SET_POINTS })).toHaveLength(1);
});

test("a Save and solve whose answer was lost says the saved version holds set points when the run that started has already finished", async () => {
	// Arrange
	saves();
	judgesSetPointsOnV8();
	let started: Run | undefined;
	server.use(
		getCreateRunMockHandler(() => {
			started = { ...optimiseOn("v8"), status: "succeeded" };
			throw HttpResponse.error();
		}),
		getListRunsMockHandler(() => {
			const items = started === undefined ? [] : [started];
			return { items, total: items.length, limit: 200, offset: 0 };
		}),
	);
	await open();
	const dialog = await openSaveAndSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await screen.findByRole("dialog", { name: SET_POINTS })).toBeVisible();
	expect(screen.getAllByRole("dialog", { name: SET_POINTS })).toHaveLength(1);
});

test("a Save and solve says the saved version holds set points although a read of the version it was on is still answering", async () => {
	// Arrange
	saves();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	judgesSetPointsOnV8(true, held);
	runStarts();
	await open();
	const dialog = await openSaveAndSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await screen.findByRole("dialog", { name: SET_POINTS })).toBeVisible();
	expect(solves).toHaveLength(1);
});

test("a Save and solve sent with the server's default method, as the solve options could not be read, says the saved version holds set points", async () => {
	// Arrange
	saves();
	judgesSetPointsOnV8();
	runStarts();
	server.use(
		getListFrameworkMethodsMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			);
		}),
	);
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByText(
		"Could not read the solve options. Solve with the defaults.",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await screen.findByRole("dialog", { name: SET_POINTS })).toBeVisible();
	expect(solves).toHaveLength(1);
});

test("Go to cell clears the filter that hides its row", async () => {
	// Arrange
	refuses();
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"wind",
	);
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z1 gas", "name"))).toBeNull(),
	);

	// Act
	await refuseAndGoTo();

	// Assert
	const refused = await screen.findByTestId(gridTestId.cell("Z1 gas", "p_nom"));
	await waitFor(() => expect(refused).toHaveFocus());
	expect(screen.getByRole("searchbox", { name: "Filter rows" })).toHaveValue(
		"",
	);
});

test.each([
	["keeps a column filter that shows its row", "wind", "wind"],
	["clears a column filter that hides its row", "gas", undefined],
])(
	"Go to cell on the type already open %s, and drops Only",
	async (_, hidden, left) => {
		// Arrange
		refuses();
		const filter = (value: string) => ({ carrier: { not: [value] } });
		const { router } = await renderWithRouter({
			initialLocation: `${NETWORK}/components/generators?only=Z1%20gas&only=Z2%20wind&filter=${encodeURIComponent(JSON.stringify(filter(hidden)))}`,
		});
		await screen.findByRole("button", { name: "Remove the carrier filter" });

		// Act
		await refuseAndGoTo();

		// Assert
		await waitFor(() =>
			expect(
				screen.getByTestId(gridTestId.cell("Z1 gas", "p_nom")),
			).toHaveFocus(),
		);
		await waitFor(() => expect(router.state.status).toBe("idle"));
		expect(router.state.location.search).toEqual(
			left === undefined ? {} : { filter: filter(left) },
		);
		expect(router.history.location.search).toBe(
			router.state.location.searchStr,
		);
		expect(
			await screen.findAllByText("Filters cleared to show Z1 gas"),
		).toHaveLength(1);
	},
);

test("Go to cell shows the hidden column it names", async () => {
	// Arrange
	localStorage.setItem(
		"conductor.columns.pypsa/generators",
		JSON.stringify(["carrier"]),
	);
	refuses();
	await open();
	expect(screen.queryByTestId(gridTestId.cell("Z1 gas", "p_nom"))).toBeNull();

	// Act
	await refuseAndGoTo();

	// Assert
	const refused = await screen.findByTestId(gridTestId.cell("Z1 gas", "p_nom"));
	await waitFor(() => expect(refused).toHaveFocus());
});

test("Go to cell for a field with no column focuses the row's name", async () => {
	// Arrange
	refuses([
		{ location: "operations[0].bus", message: "Bus Z9 does not exist." },
	]);
	await open();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	expect(refusals.getByText("bus: Bus Z9 does not exist.")).toBeVisible();

	// Act
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));

	// Assert
	const name = await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await waitFor(() => expect(name).toHaveFocus());
	expect(within(name).getByTitle("Bus Z9 does not exist.")).toBeInTheDocument();
});

test("a revisit does not focus the refused cell again", async () => {
	// Arrange
	refuses();
	await open();
	await refuseAndGoTo();
	const refused = await screen.findByTestId(gridTestId.cell("Z1 gas", "p_nom"));
	await waitFor(() => expect(refused).toHaveFocus());
	(document.activeElement as HTMLElement | null)?.blur();

	// Act
	const list = within(
		screen.getByRole("navigation", { name: "Component types" }),
	);
	await userEvent.click(list.getByRole("link", { name: /Buses/ }));
	await userEvent.click(list.getByRole("link", { name: /Generators/ }));

	// Assert
	const again = await screen.findByTestId(gridTestId.cell("Z1 gas", "p_nom"));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
	expect(again).not.toHaveFocus();
});

test("a refusal left by a discarded draft marks nothing after a new edit", async () => {
	// Arrange
	refuses([
		{ location: "operations[0]", message: "Z1 gas is refused." },
		{ location: "Generator.Z2 wind.carrier", message: "No carrier nuclear." },
	]);
	await open();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	expect(
		within(screen.getByTestId(gridTestId.cell("Z1 gas", "name"))).getByTitle(
			"Z1 gas is refused.",
		),
	).toBeInTheDocument();
	expect(
		within(
			screen.getByTestId(gridTestId.cell("Z2 wind", "carrier")),
		).getByTitle("No carrier nuclear."),
	).toBeInTheDocument();
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Discard" })).toBeNull(),
	);

	// Act
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z1 gas", "carrier")),
	);
	const input = await screen.findByRole("textbox", {
		name: "Carrier of Z1 gas",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "coal{Enter}");

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Discard" })).toBeVisible(),
	);
	expect(
		within(screen.getByTestId(gridTestId.cell("Z1 gas", "name"))).queryByTitle(
			"Z1 gas is refused.",
		),
	).toBeNull();
	expect(
		within(
			screen.getByTestId(gridTestId.cell("Z2 wind", "carrier")),
		).queryByTitle("No carrier nuclear."),
	).toBeNull();
});

test("a refusal of an edit taken back by Undo marks nothing", async () => {
	// Arrange
	refuses([
		{
			location: "operations[1].p_nom",
			message: "p_nom must be at most 1000 (got 1200).",
		},
	]);
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom")),
	);
	const input = await screen.findByRole("textbox", {
		name: "P nom of Z2 wind",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "1200{Enter}");
	await stored();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	expect(
		within(screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom"))).getByTitle(
			"p_nom must be at most 1000 (got 1200).",
		),
	).toBeInTheDocument();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() =>
		expect(
			within(
				screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom")),
			).queryByTitle("p_nom must be at most 1000 (got 1200)."),
		).toBeNull(),
	);
});

test("a refusal of a delete marks nothing once Undo has brought the component back with its earlier update", async () => {
	// Arrange
	await open();
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));

	// Act
	act(() =>
		useSaveVersion.getState().refuse(KEY, [
			{
				entry: { type: "generators", name: "Z1 gas" },
				field: undefined,
				message: "Z1 gas is used by Z1 line.",
				part: "components",
				sentOp: "delete",
			},
		]),
	);

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(
		within(screen.getByTestId(gridTestId.cell("Z1 gas", "name"))).queryByTitle(
			"Z1 gas is used by Z1 line.",
		),
	).toBeNull();
});

test("a refusal of a rename taken back by Undo marks nothing while another edit of the component is kept", async () => {
	// Arrange
	refuses([{ location: "operations[0].name", message: "Z1 solar is taken." }]);
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z1 gas", "name")),
	);
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z1 solar{Enter}");
	await stored();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	expect(
		within(screen.getByTestId(gridTestId.cell("Z1 gas", "name"))).getByTitle(
			"Z1 solar is taken.",
		),
	).toBeInTheDocument();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("Z1 gas", "name"))).toBeVisible(),
	);
	expect(
		within(screen.getByTestId(gridTestId.cell("Z1 gas", "name"))).queryByTitle(
			"Z1 solar is taken.",
		),
	).toBeNull();
	expect(
		within(screen.getByTestId(gridTestId.cell("Z1 gas", "p_nom"))).getByText(
			"2,000",
		),
	).toBeVisible();
});

test("a refusal of a value Undo replaced with an earlier edit of the same cell marks nothing", async () => {
	// Arrange
	refuses([
		{
			location: "operations[1].p_nom",
			message: "p_nom must be at most 1000 (got 1200).",
		},
	]);
	await open();
	const cell = () => screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom"));
	const type = async (value: string) => {
		await userEvent.dblClick(cell());
		const input = await screen.findByRole("textbox", {
			name: "P nom of Z2 wind",
		});
		await userEvent.clear(input);
		await userEvent.type(input, `${value}{Enter}`);
		await stored();
	};
	await type("800");
	await type("1200");
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	expect(
		within(cell()).getByTitle("p_nom must be at most 1000 (got 1200)."),
	).toBeInTheDocument();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() => expect(within(cell()).getByText("800")).toBeVisible());
	expect(
		within(cell()).queryByTitle("p_nom must be at most 1000 (got 1200)."),
	).toBeNull();
});

test("an empty failure says the save could not be made", async () => {
	// Arrange
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/internal", title: "", status: 500, detail: "" },
				{ status: 500 },
			);
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await dialog.findByText("Could not save the version. Try again."),
	).toBeVisible();
});

test("the suggested title counts each type in its own words", async () => {
	// Arrange
	storeEntries([
		update("generators", "Z1 gas", "p_nom", 1600, 2000),
		update("generators", "Z2 wind", "p_nom", 900, 950),
		update("buses", "Z1", "v_nom", null, 400),
	]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "Save version" });

	// Act
	const dialog = await openSave();

	// Assert
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
		"Edit 2 generators, 1 bus",
	);
});

test("one edit reads as one, before the type list has answered", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await delay("infinite");
			return { items: PYPSA };
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });

	// Act
	const dialog = await openSave();

	// Assert
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
		"Edit 1 generator",
	);
});

test("the refusal list names each component by its type in the singular", async () => {
	// Arrange
	refuses();
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	expect(refusals.getByText("Generator")).toBeVisible();
	expect(refusals.queryByText("Generators")).toBeNull();
});

test("a refusal of a cell the save did not send stays until the cell is edited, while one of an edit Undo takes back goes", async () => {
	// Arrange
	refuses([
		{
			location: "operations[1].p_nom",
			message: "p_nom must be at most 1000 (got 1200).",
		},
		{ location: "Generator.Z1 gas.carrier", message: "No carrier gas." },
	]);
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom")),
	);
	const input = await screen.findByRole("textbox", {
		name: "P nom of Z2 wind",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "1200{Enter}");
	await stored();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	const carrier = () =>
		screen.getByTestId(gridTestId.cell("Z1 gas", "carrier"));
	expect(within(carrier()).getByTitle("No carrier gas.")).toBeInTheDocument();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await waitFor(() =>
		expect(
			within(
				screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom")),
			).queryByTitle("p_nom must be at most 1000 (got 1200)."),
		).toBeNull(),
	);

	// Assert
	expect(within(carrier()).getByTitle("No carrier gas.")).toBeInTheDocument();
	await userEvent.dblClick(carrier());
	const typed = await screen.findByRole("textbox", {
		name: "Carrier of Z1 gas",
	});
	await userEvent.clear(typed);
	await userEvent.type(typed, "coal{Enter}");
	await waitFor(() =>
		expect(within(carrier()).queryByTitle("No carrier gas.")).toBeNull(),
	);
});

test("a later save that lands takes away a refusal of a cell it did not send", async () => {
	// Arrange
	refuses([
		{ location: "Generator.Z2 wind.carrier", message: "No carrier nuclear." },
	]);
	await open();
	let dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	const carrier = () =>
		screen.getByTestId(gridTestId.cell("Z2 wind", "carrier"));
	expect(
		within(carrier()).getByTitle("No carrier nuclear."),
	).toBeInTheDocument();
	saves();
	dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "V4 · A version, open versions",
		}),
	).toBeVisible();
	expect(within(carrier()).queryByTitle("No carrier nuclear.")).toBeNull();
});

test("Go to cell is off while a second try of a refused save is sent", async () => {
	// Arrange
	refuses([
		{ location: "Generator.Z2 wind.carrier", message: "No carrier nuclear." },
	]);
	await open();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await act(async () => {
		updateDraft("gb", "zonal", "v7", (draft) =>
			editField(
				draft,
				{ type: "generators", name: "Z2 wind" },
				"p_nom",
				950,
				GENERATORS[1],
			),
		);
		await draftsSettled();
	});
	saves("v8", () => delay("infinite"));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(2));
	expect(dialog.getByRole("button", { name: "Go to cell" })).toBeDisabled();
});

test("Go to cell on a type not yet visited waits for its fields, then shows the hidden column and focuses the cell", async () => {
	// Arrange
	arrange({
		fields: {
			generators: FIELDS,
			buses: [field("v_nom", { unit: "kV", rank: 1 }), field("x")],
		},
		rows: {
			generators: GENERATORS,
			buses: [{ component_type: "Bus", name: "Z1", v_nom: 400 }],
		},
	});
	server.use(
		http.get("*/frameworks/:framework/component-types/buses", async () => {
			await delay(150);
		}),
	);
	storeEntries([
		update("generators", "Z1 gas", "p_nom", 1600, 2000),
		update("buses", "Z1", "x", null, -1),
	]);
	refuses([{ location: "operations[1].x", message: "x must be at least 0." }]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await screen.findByRole("button", { name: "Save version" });

	// Act
	await refuseAndGoTo();

	// Assert
	const refused = await screen.findByTestId(gridTestId.cell("Z1", "x"));
	await waitFor(() => expect(refused).toHaveFocus());
	expect(
		within(refused).getByTitle("x must be at least 0."),
	).toBeInTheDocument();
});

test("after Go to cell, a person who never chose columns still has the defaults for the others", async () => {
	// Arrange
	const fields = [...FIELDS, field("x"), field("y")];
	arrange({ fields: { generators: fields }, rows: { generators: GENERATORS } });
	storeEntries([update("generators", "Z1 gas", "x", null, -1)]);
	refuses([{ location: "operations[0].x", message: "x must be at least 0." }]);
	const { queryClient } = await open();
	await refuseAndGoTo();
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("Z1 gas", "x"))).toHaveFocus(),
	);
	expect(screen.queryByTestId(gridTestId.cell("Z2 wind", "y"))).toBeNull();
	arrange({
		fields: { generators: fields },
		rows: {
			generators: [
				GENERATORS[0],
				{ ...GENERATORS[1], y: 3 },
			] as ComponentBody[],
		},
	});

	// Act
	await act(async () => queryClient.invalidateQueries());

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("Z2 wind", "y")),
	).toBeInTheDocument();
	expect(
		screen.getByTestId(gridTestId.cell("Z1 gas", "x")),
	).toBeInTheDocument();
	expect(localStorage.getItem("conductor.columns.pypsa/generators")).toBeNull();
});

test("a solve refused because the network moved on after the save says the version was saved, and offers no retry", async () => {
	// Arrange
	saves();
	server.use(
		getCreateRunMockHandler(({ request }) => {
			solves.push({ body: null, ifMatch: request.headers.get("If-Match") });
			current = "v9";
			throw HttpResponse.json(
				{
					type: "/problems/precondition-failed",
					title: "Precondition failed",
					status: 412,
					detail: "The network has a newer version.",
				},
				{ status: 412 },
			);
		}),
	);
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	expect(
		await dialog.findByText(
			"The version was saved, but zonal now has a newer version, so nothing was solved.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Save and solve" })).toBeDisabled();
	expect(dialog.getByRole("button", { name: "Save only" })).toBeDisabled();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(batches).toHaveLength(1);
	expect(solves).toHaveLength(1);
});

test("the solve options are locked while the save is sent, and a retry after a failure of unknown outcome sends the same key", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	saves("v8", () => held);
	const keys: (string | null)[] = [];
	server.use(
		getCreateRunMockHandler(({ request }) => {
			keys.push(request.headers.get("Idempotency-Key"));
			if (keys.length === 1) {
				throw HttpResponse.json(
					{
						type: "/problems/unavailable",
						title: "Unavailable",
						status: 503,
						detail: "The server is busy.",
					},
					{ status: 503 },
				);
			}
			return getGetRunResponseMock({
				id: "r1",
				status: "queued",
				network: { project: "gb", name: "zonal", version_id: current },
			});
		}),
	);
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(dialog.getByRole("combobox", { name: "Solver" })).toBeDisabled();
	release();
	expect(await dialog.findByText("The server is busy.")).toBeVisible();
	expect(dialog.getByRole("combobox", { name: "Solver" })).toBeEnabled();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(keys).toHaveLength(2);
	expect(keys[0]).toMatch(/\S/);
	expect(keys[1]).toBe(keys[0]);
	expect(batches).toHaveLength(1);
});

test("a Save dialog whose component edits are taken away suggests a title from the series left, and can still save", async () => {
	// Arrange
	storeEntries([update("generators", "Z1 gas", "p_nom", 1600, 2000)], {
		generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } },
	});
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();
	expect(dialog.getByText("2 changes")).toBeVisible();

	// Act
	await act(async () => {
		writeDraft("gb", "zonal", undefined);
		await draftsSettled();
	});

	// Assert
	expect(await dialog.findByText("1 change")).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
		"Edit p_max_pu for 1 generator",
	);
	expect(dialog.queryByText("A version needs a title.")).toBeNull();
	expect(dialog.getByRole("button", { name: "Save v4" })).toBeEnabled();
});

test("⌘S does nothing while a drawer is open", async () => {
	// Arrange
	await open();
	const drawer = document.createElement("div");
	drawer.setAttribute("role", "dialog");
	document.body.append(drawer);

	// Act
	pressSave();

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	drawer.remove();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("⌘S opens Save a new version while a toast shows", async () => {
	// Arrange
	await open();
	act(() => {
		toast.add({ title: "Exported 2 rows as CSV", type: "success" });
	});
	await screen.findByText("Exported 2 rows as CSV");

	// Act
	pressSave();

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();
});

async function openSaveAndSolve() {
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	return dialog;
}

function solveRefused(detail = "The solver is busy.") {
	server.use(
		getCreateRunMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/validation-failed",
					title: "Refused",
					status: 422,
					detail,
				},
				{ status: 422 },
			);
		}),
	);
}

function stale() {
	return HttpResponse.json(
		{
			type: "/problems/precondition-failed",
			title: "Precondition failed",
			status: 412,
			detail: "The network has a newer version.",
		},
		{ status: 412 },
	);
}

// The draft store's channel, as another tab of this browser posts on it.
async function fromAnotherTab(record: object | undefined) {
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		KEY,
		record && { ...record, stamp: "another tab" },
	);
	const channel = new BroadcastChannel("conductor.drafts");
	channel.postMessage(KEY);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	channel.close();
}

test("a save that lands after a failed try takes the failure away", async () => {
	// Arrange
	let tries = 0;
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			tries += 1;
			if (tries === 1) throw HttpResponse.error();
			current = "v8";
			return {
				version_id: "v8",
				components: [],
				warnings: [],
				removed: [],
			};
		}),
	);
	solveRefused();
	await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	expect(
		await dialog.findByText("Could not save the version. Try again."),
	).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await dialog.findByText("The solver is busy.")).toBeVisible();
	expect(
		dialog.queryByText("Could not save the version. Try again."),
	).toBeNull();
	expect(
		dialog.getByRole("button", { name: "Add description" }),
	).toBeDisabled();
});

test("a save the server finds unchanged after a failed try takes the failure away", async () => {
	// Arrange
	let tries = 0;
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			tries += 1;
			if (tries === 1) throw HttpResponse.error();
			return {
				version_id: "v7",
				components: [],
				warnings: [],
				removed: [],
			};
		}),
	);
	solveRefused();
	await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	expect(
		await dialog.findByText("Could not save the version. Try again."),
	).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await dialog.findByText("The solver is busy.")).toBeVisible();
	expect(
		dialog.queryByText("Could not save the version. Try again."),
	).toBeNull();
});

test("the description is locked once the save lands", async () => {
	// Arrange
	saves();
	solveRefused();
	await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(
		dialog.getByRole("button", { name: "Add description" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description" }),
		"Why",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(await dialog.findByText("The solver is busy.")).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "Description" })).toBeDisabled();
});

test("a retry refused as stale after a solve whose answer was lost goes to the run that started", async () => {
	// Arrange
	saves();
	const landed = getGetRunResponseMock({
		id: "r1",
		status: "queued",
		method: "optimize",
		solve_params: {},
		network: { project: "gb", name: "zonal", version_id: "v8" },
	}) as Run;
	// Listed only from the retry on, so no read of the runs can claim it before then.
	let shown = false;
	const posts: { key: string | null; status: number }[] = [];
	server.use(
		getCreateRunMockHandler(({ request }) => {
			const key = request.headers.get("Idempotency-Key");
			if (posts.length === 0) {
				posts.push({ key, status: 0 });
				throw HttpResponse.error();
			}
			shown = true;
			current = "v9";
			const refusal = stale();
			posts.push({ key, status: refusal.status });
			throw refusal;
		}),
		getListRunsMockHandler(() => {
			const items = shown ? [landed] : [];
			return { items, total: items.length, limit: 200, offset: 0 };
		}),
	);
	const { router } = await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	expect(
		await dialog.findByText("Could not start the solve. Try again."),
	).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/solve`),
	);
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(batches).toHaveLength(1);
	expect(posts.map((each) => each.status)).toEqual([0, 412]);
	expect(posts[1]?.key).toBe(posts[0]?.key);
});

test("a retry with another solve option, refused as stale after a solve whose answer was lost, does not claim the run the first option started", async () => {
	// Arrange
	saves();
	let landed: Run | undefined;
	server.use(
		getCreateRunMockHandler(() => {
			if (landed === undefined) {
				landed = getGetRunResponseMock({
					id: "r1",
					status: "cancelled",
					method: "optimize",
					solve_params: {},
					network: { project: "gb", name: "zonal", version_id: "v8" },
				}) as Run;
				throw HttpResponse.error();
			}
			current = "v9";
			throw stale();
		}),
		getListRunsMockHandler(() => {
			const items = landed === undefined ? [] : [landed];
			return { items, total: items.length, limit: 200, offset: 0 };
		}),
	);
	const { router } = await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await dialog.findByText("Could not start the solve. Try again.");
	await userEvent.click(dialog.getByRole("combobox", { name: "Solver" }));
	await userEvent.click(await screen.findByRole("option", { name: "Gurobi" }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(
		await dialog.findByText(
			"The version was saved, but zonal now has a newer version, so nothing was solved.",
		),
	).toBeVisible();
	expect(router.state.location.pathname).not.toBe(`${NETWORK}/solve`);
});

test("a retry refused as stale after a solve whose answer was lost does not claim a run that was already on the version, and says nothing was solved", async () => {
	// Arrange
	saves("v7");
	const earlier = getGetRunResponseMock({
		id: "r0",
		status: "queued",
		network: { project: "gb", name: "zonal", version_id: "v7" },
	}) as Run;
	let tries = 0;
	server.use(
		getCreateRunMockHandler(() => {
			tries += 1;
			if (tries === 1) throw HttpResponse.error();
			current = "v8";
			throw stale();
		}),
		getListRunsMockHandler(() => ({
			items: [earlier],
			total: 1,
			limit: 200,
			offset: 0,
		})),
	);
	const { router } = await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await dialog.findByText("Could not start the solve. Try again.");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(
		await dialog.findByText(/now has a newer version, so nothing was solved\./),
	).toBeVisible();
	expect(router.state.location.pathname).not.toBe(`${NETWORK}/solve`);
});

test("a retry refused as stale after a solve whose answer was lost, with no run found, says nothing was solved", async () => {
	// Arrange
	saves();
	let tries = 0;
	server.use(
		getCreateRunMockHandler(() => {
			tries += 1;
			if (tries === 1) throw HttpResponse.error();
			current = "v9";
			throw stale();
		}),
	);
	await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await dialog.findByText("Could not start the solve. Try again.");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(
		await dialog.findByText(
			"The version was saved, but zonal now has a newer version, so nothing was solved.",
		),
	).toBeVisible();
	expect(dialog.queryByText(/could not be confirmed/)).toBeNull();
	expect(dialog.getByRole("button", { name: "Save and solve" })).toBeDisabled();
});

test("another tab's Discard while the save is sent keeps the dialog locked until the answer, which it then shows", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	refuses(undefined, () => held);
	await open();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await waitFor(() => expect(batches).toHaveLength(1));

	// Act
	await fromAnotherTab(undefined);
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Discard" })).toBeNull(),
	);

	// Assert
	expect(
		screen.getByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Keep editing" })).toBeDisabled();
	release();
	expect(
		await dialog.findByRole("list", { name: "Refused changes" }),
	).toBeVisible();
});

test("a refusal that comes before the type list is shown at once, and linked to its cell once the list answers", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await answered;
			return { items: PYPSA };
		}),
	);
	refuses([
		{ location: "Generator.Z2 wind.carrier", message: "No carrier nuclear." },
	]);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(await dialog.findByText("No carrier nuclear.")).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "Title" })).toBeEnabled();
	expect(dialog.queryByRole("button", { name: "Go to cell" })).toBeNull();

	// Act
	answer();

	// Assert
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	expect(refusals.getByText("carrier: No carrier nuclear.")).toBeVisible();
	expect(refusals.getByRole("button", { name: "Go to cell" })).toBeVisible();
});

test("a refusal when the type list cannot be read shows every message the server sent", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/internal", title: "", status: 500, detail: "" },
				{ status: 500 },
			);
		}),
	);
	refuses([
		{ location: "Generator.Z1 gas.carrier", message: "No carrier gas." },
		{ location: "Generator.Z2 wind.carrier", message: "No carrier nuclear." },
	]);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await dialog.findByText("No carrier gas.")).toBeVisible();
	expect(dialog.getByText("No carrier nuclear.")).toBeVisible();
});

test("a refusal addressed by operation offers no Go to cell when the type list cannot be read", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/internal", title: "", status: 500, detail: "" },
				{ status: 500 },
			);
		}),
	);
	refuses();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await dialog.findByText("p_nom must be at least 0 (got -5)."),
	).toBeVisible();
	expect(dialog.queryByRole("button", { name: "Go to cell" })).toBeNull();
});

test("a refusal with two messages that name no cell shows both beside the cells it can place", async () => {
	// Arrange
	refuses([
		{
			location: "operations[0].p_nom",
			message: "p_nom must be at least 0 (got -5).",
		},
		{ location: "body.operations", message: "Too many operations." },
		{ location: "body", message: "The batch is invalid." },
	]);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await dialog.findByText("Too many operations.")).toBeVisible();
	expect(dialog.getByText("The batch is invalid.")).toBeVisible();
});

test("a draft whose component edits settle away is not sent as an empty batch", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([update("generators", "Z1 gas", "p_nom", 1600, 2000)], {
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
		held: { "Z2 wind": [0.5, 0.9, 0.8] },
	});
	const dialog = await openSeriesSave();

	// Act
	fireEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	updateDraft("gb", "zonal", "v7", (draft) => ({ ...draft, entries: [] }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeVisible();
	expect(batches).toHaveLength(0);
	await settle();
	expect(track).not.toHaveBeenCalled();
});

test("a refusal of a draft another tab discards while Components is not shown marks nothing on a fresh draft", async () => {
	// Arrange
	refuses([
		{ location: "Generator.Z2 wind.carrier", message: "No carrier nuclear." },
	]);
	await open();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	expect(
		within(
			screen.getByTestId(gridTestId.cell("Z2 wind", "carrier")),
		).getByTitle("No carrier nuclear."),
	).toBeInTheDocument();
	const tabs = within(screen.getByRole("navigation", { name: "Network" }));
	await userEvent.click(tabs.getByRole("link", { name: /Overview/ }));
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z2 wind", "name"))).toBeNull(),
	);
	await fromAnotherTab(undefined);
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Discard" })).toBeNull(),
	);
	await act(async () => {
		updateDraft("gb", "zonal", "v7", (draft) =>
			editField(
				draft,
				{ type: "generators", name: "Z1 gas" },
				"p_nom",
				2100,
				GENERATORS[0],
			),
		);
		await draftsSettled();
	});

	// Act
	await userEvent.click(tabs.getByRole("link", { name: /Components/ }));

	// Assert
	const carrier = await screen.findByTestId(
		gridTestId.cell("Z2 wind", "carrier"),
	);
	expect(within(carrier).queryByTitle("No carrier nuclear.")).toBeNull();
});

test("a save the server finds unchanged takes away the refusals held from before", async () => {
	// Arrange
	// The series edit leaves the series as held, so only the batch is sent.
	storeDraft([update("generators", "Z1 gas", "p_nom", 1600, 2000)], {
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "1" } } } },
	});
	refuses([
		{ location: "Generator.Z2 wind.carrier", message: "No carrier nuclear." },
	]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await screen.findByRole("button", { name: "Save version" });
	let dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	const carrier = () =>
		screen.getByTestId(gridTestId.cell("Z2 wind", "carrier"));
	expect(
		within(carrier()).getByTitle("No carrier nuclear."),
	).toBeInTheDocument();
	saves("v7");
	dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeVisible();
	await waitFor(() =>
		expect(within(carrier()).queryByTitle("No carrier nuclear.")).toBeNull(),
	);
});

test("the toast keeps the version's title first and lists at most five warnings", async () => {
	// Arrange
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			current = "v8";
			return {
				version_id: "v8",
				components: [],
				removed: [],
				warnings: Array.from({ length: 7 }, (_, index) => ({
					type: "unusual-value",
					location: `generators.G${index}`,
					message: `Warning ${index}.`,
				})),
			};
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await screen.findByText("Saved v4")).toBeVisible();
	expect(screen.getByText("Edit 1 generator")).toBeVisible();
	expect(screen.getByText("generators.G4: Warning 4.")).toBeVisible();
	expect(screen.queryByText("generators.G5: Warning 5.")).toBeNull();
	expect(screen.getByText("and 2 more")).toBeVisible();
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
		steps = STEPS,
	}: {
		series?: object;
		extra?: object;
		held?: Record<string, number[]>;
		heldAt?: string;
		steps?: string[];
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
			timesteps: steps,
			series: { generators: { p_max_pu: held } },
		}),
	);
}

async function openSeriesSave() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "Save version" });
	return openSave();
}

// Re-apply opens over the Stale band; a band drawn while it is open is hidden from
// the accessibility tree until it closes.
async function expectReapply() {
	const reapply = await screen.findByRole("dialog", {
		name: "Move your changes to v4",
	});
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
	await userEvent.click(
		within(reapply).getByRole("button", { name: "Cancel" }),
	);
	expect(
		await screen.findByRole("region", { name: "Draft behind" }),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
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

test("a save that keeps a reference naming no component shows the server's warning", async () => {
	// Arrange
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			current = "v8";
			return {
				version_id: "v8",
				components: [],
				removed: [],
				warnings: [
					{
						type: "unresolved-advisory-reference",
						location: "shapes.S-bus.idx",
						message: "idx names no Bus.",
					},
				],
			};
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await screen.findByText("shapes.S-bus.idx: idx names no Bus."),
	).toBeVisible();
});

test("a draft holding series saves them with its components, and its series part is cleared", async () => {
	// Arrange
	storeDraft([EDIT]);
	const sent: { batch: unknown; series: unknown; ifMatch: string | null }[] =
		[];
	server.use(
		getEditComponentsWithFormDataMockHandler(async ({ request }) => {
			const parts = await multipart(request);
			sent.push({
				batch: JSON.parse(parts.batch ?? ""),
				series: JSON.parse(parts.series ?? ""),
				ifMatch: request.headers.get("If-Match"),
			});
			current = "v8";
			return {
				version_id: "v8",
				components: [],
				warnings: [],
				removed: [],
			};
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "Save version" });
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
		await screen.findByRole("button", {
			name: "V4 · A version, open versions",
		}),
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
	await screen.findByRole("button", { name: "Save version" });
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
		await screen.findByRole("button", {
			name: "V4 · A version, open versions",
		}),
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

test("a series the draft removes is sent as null, beside another's edit, and the draft is cleared", async () => {
	// Arrange
	storeDraft([], {
		extra: { seriesRemoved: { generators: { p_max_pu: { "Z1 gas": true } } } },
	});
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
	expect(dialog.getByText("2 changes")).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toEqual({
		generators: { p_max_pu: { "Z1 gas": null, "Z2 wind": [0.5, 0.9, 0.8] } },
	});
	expect(
		await screen.findByRole("button", {
			name: "V4 · A version, open versions",
		}),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a draft whose parts rest on different versions shows stale, and ⌘S opens Re-apply rather than writing it", async () => {
	// Arrange
	saves();
	storeDraft([EDIT], { extra: { seriesBaseVersion: "v6" }, heldAt: "v6" });
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	expect(
		await screen.findByRole("region", { name: "Draft behind" }),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Save version" })).toBeNull();

	// Act
	pressSave();

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Move your changes to v3" }),
	).toBeVisible();
	expect(batches).toEqual([]);
	expect(await stored()).toMatchObject({ seriesBaseVersion: "v6" });
});

test("series the network holds since the draft was made are stale: nothing is written, the draft is kept and Re-apply opens", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([], { heldAt: "v8" });
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			current = "v8";
			return {
				version_id: "v8",
				timesteps: STEPS,
				series: { generators: { p_max_pu: { "Z2 wind": [1, 0.9, 0.8] } } },
			};
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await expectReapply();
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

test("series edits that leave every series as held keep the draft when a solve published a newer version meanwhile", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([], {
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "1" } } } },
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			const read = {
				version_id: "v7",
				timesteps: STEPS,
				series: { generators: { p_max_pu: { "Z2 wind": [1, 0.9, 0.8] } } },
			};
			current = "v8";
			return read;
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await expectReapply();
	expect(screen.queryByText("Nothing changed.")).toBeNull();
	expect(patches).toEqual([]);
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
});

test("series edits that leave every series as held keep the draft when the latest version cannot be checked", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([], {
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "1" } } } },
	});
	let unreachable = false;
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			unreachable = true;
			return {
				version_id: "v7",
				timesteps: STEPS,
				series: { generators: { p_max_pu: { "Z2 wind": [1, 0.9, 0.8] } } },
			};
		}),
		getGetNetworkMockHandler(() => {
			if (unreachable) {
				throw HttpResponse.json(
					{
						type: "/problems/unavailable",
						title: "Unavailable",
						status: 503,
						detail: "The server is busy.",
					},
					{ status: 503 },
				);
			}
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: "v7",
				status: "not_run",
				timesteps: STEPS,
				component_counts: { generators: 2 },
			});
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await dialog.findByText(
			"Could not check the latest version. Your draft is kept.",
		),
	).toBeVisible();
	expect(screen.queryByText("Nothing changed.")).toBeNull();
	expect(patches).toEqual([]);
	expect(await stored()).toMatchObject({ baseVersion: "v7" });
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

test("a series write the server answers with a newer version than the draft's base keeps the draft as stale", async () => {
	// Arrange
	server.use(
		getUpdateNetworkSeriesMockHandler(() => {
			current = "v8";
			return {
				version_id: "v8",
				version_number: 4,
				title: "A version",
				created_at: "2026-11-20T09:30:00Z",
				created: false,
				changed: [],
				unchanged: [],
			};
		}),
	);
	storeDraft([]);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await expectReapply();
	expect(screen.queryByText("Nothing changed.")).toBeNull();
	expect(await stored()).toMatchObject({ series: SERIES });
});

test("a solve that fails after a series write the server found unchanged is tried again on the base version", async () => {
	// Arrange
	seriesWrites();
	storeDraft([]);
	const sent: (string | null)[] = [];
	server.use(
		getCreateRunMockHandler(({ request }) => {
			sent.push(request.headers.get("If-Match"));
			if (sent.length === 1) {
				throw HttpResponse.json(
					{
						type: "/problems/unavailable",
						title: "Unavailable",
						status: 503,
						detail: "The server is busy.",
					},
					{ status: 503 },
				);
			}
			return getGetRunResponseMock({
				id: "r1",
				status: "queued",
				network: { project: "gb", name: "zonal", version_id: "v7" },
			}) as Run;
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Save and solve" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	expect(await dialog.findByText("The server is busy.")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Save and solve" })).toBeEnabled();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(sent).toEqual(['"v7"', '"v7"']);
});

test("a partial edit of a port-family member series falls back on the member's own value", async () => {
	// Arrange
	arrange({
		fields: {
			links: [
				field("bus0", { value_type: "string", required: true, rank: 1 }),
				field("efficiency", { default: 1, series: "optional", rank: 2 }),
			],
		},
		families: {
			links: [
				{
					name: "efficiency",
					base: "efficiency",
					input: true,
					pattern: "^efficiency[2-9]$",
					members: "",
					references: null,
				},
			],
		},
		rows: {
			links: [
				{ component_type: "Link", name: "L1", bus0: "Z1", efficiency2: 0.8 },
			] as ComponentBody[],
		},
	});
	const patches = seriesWrites();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { links: { efficiency2: { L1: { "0": "0.7" } } } },
	});
	server.use(
		getGetNetworkSeriesMockHandler({
			version_id: "v7",
			timesteps: STEPS,
			series: {},
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/links` });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toEqual({
		links: { efficiency2: { L1: [0.7, 0.8, 0.8] } },
	});
});

test("a series cell that is no number keeps the dialog's Save off, naming the cell's text and timestep", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([], {
		series: { generators: { p_max_pu: { "Z2 wind": { "1": "lots" } } } },
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "Save version" });

	// Act
	act(() =>
		useSaveVersion.getState().open({ project: "gb", name: "zonal" }, false),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	expect(dialog.getByRole("button", { name: "Save v4" })).toBeDisabled();
	expect(
		await dialog.findByText(
			'Z2 wind p_max_pu: "lots" is not a number at 2026-01-01T01:00:00Z.',
		),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("cells that are no number in two types' components of one name are each listed apart", async () => {
	// Arrange
	const errors = vi.spyOn(console, "error");
	storeDraft([], {
		series: {
			generators: { p_max_pu: { X: { "1": "lots" } } },
			storage_units: { p_max_pu: { X: { "1": "lots" } } },
		},
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "Save version" });

	// Act
	act(() =>
		useSaveVersion.getState().open({ project: "gb", name: "zonal" }, false),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	expect(
		await dialog.findAllByText(
			'X p_max_pu: "lots" is not a number at 2026-01-01T01:00:00Z.',
		),
	).toHaveLength(2);
	expect(
		errors.mock.calls.filter((call) => String(call[0]).includes("same key")),
	).toEqual([]);
});

test("a removal of a series whose component is gone from the base keeps the dialog open, naming it", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([], {
		series: {},
		extra: { seriesRemoved: { generators: { p_max_pu: { "Z9 gone": true } } } },
	});
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await dialog.findByText("Z9 gone is no longer in zonal."),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("a refused removal stays marked on its cell", async () => {
	// Arrange
	storeDraft([], {
		series: {},
		extra: { seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } } },
	});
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
							message: "p_max_pu is required.",
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	expect(refusals.getByText("p_max_pu: p_max_pu is required.")).toBeVisible();
	expect(
		within(
			screen.getByTestId(gridTestId.cell("Z2 wind", "p_max_pu")),
		).getByTitle("p_max_pu is required."),
	).toBeInTheDocument();
});

test("a series cell left empty keeps the dialog's Save off, naming its timestep", async () => {
	// Arrange
	const patches = seriesWrites();
	storeDraft([], {
		series: { generators: { p_max_pu: { "Z2 wind": { "2": "" } } } },
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "Save version" });

	// Act
	act(() =>
		useSaveVersion.getState().open({ project: "gb", name: "zonal" }, false),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	expect(dialog.getByRole("button", { name: "Save v4" })).toBeDisabled();
	expect(
		await dialog.findByText(
			"Z2 wind p_max_pu has no value at 2026-01-01T02:00:00Z.",
		),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("a series that cannot be read says so, and is not taken for a refusal", async () => {
	// Arrange
	storeDraft([]);
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			throw HttpResponse.json(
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
			);
		}),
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

// Each multipart batch as sent, refused with `refuse` when given.
function multipartBatches(refuse?: () => Response) {
	const sent: { batch: ComponentBatch; series: unknown }[] = [];
	server.use(
		getEditComponentsWithFormDataMockHandler(async ({ request }) => {
			const parts = await multipart(request);
			sent.push({
				batch: JSON.parse(parts.batch ?? "") as ComponentBatch,
				series: JSON.parse(parts.series ?? ""),
			});
			if (refuse !== undefined) throw refuse();
			current = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);
	return sent;
}

const refusal = (location: string, message: string) => () =>
	HttpResponse.json(
		{
			type: "/problems/invalid-component-attributes",
			title: "Invalid component attributes",
			status: 422,
			detail: "One component is invalid.",
			errors: [{ location, message }],
		},
		{ status: 422 },
	);

const RENAME = update("generators", "Z2 wind", "name", "Z2 wind", "__proto__");

test("the series of a component the draft renames to __proto__ are sent under that name", async () => {
	// Arrange
	storeDraft([EDIT, RENAME]);
	const sent = multipartBatches();
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	// A string, since `__proto__` in an object literal sets the prototype instead.
	expect(JSON.stringify(sent[0]?.series)).toBe(
		'{"generators":{"p_max_pu":{"__proto__":[0.5,0.9,0.8]}}}',
	);
});

const SERIES_REFUSAL = refusal(
	"Generator.Z2 wind.p_max_pu",
	"p_max_pu must be at most 1 (got 1.5).",
);
const EDITED_AGAIN = {
	generators: { p_max_pu: { "Z2 wind": { "0": "0.4" } } },
};

test("after a series-only refusal, Save stays off until the series changes", async () => {
	// Arrange
	storeDraft([]);
	server.use(
		getUpdateNetworkSeriesMockHandler(() => {
			throw SERIES_REFUSAL();
		}),
	);
	const dialog = await openSeriesSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	expect(dialog.getByRole("button", { name: "Save v4" })).toBeDisabled();

	// Act
	await fromAnotherTab({
		baseVersion: "v7",
		entries: [],
		series: EDITED_AGAIN,
	});

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Save v4" })).toBeEnabled(),
	);
});

test("after a refusal of a draft with both parts, a change to the series alone allows a retry", async () => {
	// Arrange
	storeDraft([EDIT]);
	multipartBatches(SERIES_REFUSAL);
	const dialog = await openSeriesSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	expect(dialog.getByRole("button", { name: "Save v4" })).toBeDisabled();

	// Act
	await fromAnotherTab({
		baseVersion: "v7",
		entries: [EDIT],
		series: EDITED_AGAIN,
	});

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Save v4" })).toBeEnabled(),
	);
});

test("a series whose base version is gone, on a network that has moved on, is stale and the draft is kept", async () => {
	// Arrange
	let gone = false;
	const patches = seriesWrites();
	storeDraft([]);
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			if (gone && new URL(request.url).searchParams.get("version") === "v7") {
				throw HttpResponse.json(
					{
						type: "/problems/version-not-found",
						title: "Version not found",
						status: 404,
						detail: "No version v7 of zonal.",
					},
					{ status: 404 },
				);
			}
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: current,
				status: "not_run",
				timesteps: STEPS,
				component_counts: { generators: 2 },
			});
		}),
	);
	const dialog = await openSeriesSave();
	current = "v8";
	gone = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await expectReapply();
	expect(screen.queryByText("No version v7 of zonal.")).toBeNull();
	expect(patches).toEqual([]);
	expect(await stored()).toMatchObject({ series: SERIES });
});

const STALE_WRITES = [
	["precondition-failed", 412],
	["version-conflict", 409],
] as const;

test.each(STALE_WRITES)(
	"a batch refused as %s shows the draft stale, opens Re-apply and keeps the draft",
	async (slug, status) => {
		// Arrange
		storeDraft([EDIT]);
		multipartBatches(() => {
			current = "v8";
			return HttpResponse.json(
				{
					type: `/problems/${slug}`,
					title: "Stale",
					status,
					detail: "The network has a newer version.",
				},
				{ status },
			);
		});
		const dialog = await openSeriesSave();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

		// Assert
		await expectReapply();
		expect(screen.queryByText("The network has a newer version.")).toBeNull();
		expect(await stored()).toMatchObject({ entries: [EDIT], series: SERIES });
	},
);

test("a save refused as stale opens Re-apply while the network is still read again", async () => {
	// Arrange
	storeDraft([EDIT]);
	let hold = false;
	server.use(
		http.get("*/projects/:project/networks/:name", async () => {
			if (hold) await delay("infinite");
		}),
	);
	multipartBatches(() => {
		current = "v8";
		hold = true;
		return HttpResponse.json(
			{
				type: "/problems/precondition-failed",
				title: "Stale",
				status: 412,
				detail: "The network has a newer version.",
			},
			{ status: 412 },
		);
	});
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: /^Move your changes to/ }),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
	expect(await stored()).toMatchObject({ entries: [EDIT], series: SERIES });
});

test.each(STALE_WRITES)(
	"a series write refused as %s shows the draft stale, opens Re-apply and keeps the draft",
	async (slug, status) => {
		// Arrange
		storeDraft([]);
		server.use(
			getUpdateNetworkSeriesMockHandler(() => {
				current = "v8";
				throw HttpResponse.json(
					{
						type: `/problems/${slug}`,
						title: "Stale",
						status,
						detail: "The network has a newer version.",
					},
					{ status },
				);
			}),
		);
		const dialog = await openSeriesSave();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

		// Assert
		await expectReapply();
		expect(screen.queryByText("The network has a newer version.")).toBeNull();
		expect(await stored()).toMatchObject({ entries: [], series: SERIES });
	},
);

test("a draft of 6,000 series sends each one in full", async () => {
	// Arrange
	const names = Array.from({ length: 6000 }, (_, index) => `G${index}`);
	storeDraft([], {
		series: {
			generators: {
				p_max_pu: Object.fromEntries(
					names.map((each) => [each, { "0": "0.5" }]),
				),
			},
		},
		held: {},
	});
	server.use(
		getListComponentsMockHandler(() => {
			const items = names.map(
				(each) =>
					({
						component_type: "Generator",
						name: each,
						carrier: "wind",
					}) as ComponentBody,
			);
			return {
				version_id: "v7",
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
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
		"Edit p_max_pu for 6,000 generators",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toEqual({
		generators: {
			p_max_pu: Object.fromEntries(names.map((each) => [each, [0.5, 1, 1]])),
		},
	});
}, 15_000);

const RENAMED = update(
	"generators",
	"Z2 wind",
	"name",
	"Z2 wind",
	"Z2 offshore",
);

test.each([
	["as held", [EDIT], "Z2 wind"],
	["under the name the draft gives it", [EDIT, RENAMED], "Z2 offshore"],
])(
	"a sent series the batch refuses, %s, is marked until its edit is taken back",
	async (_, entries, saved) => {
		// Arrange
		storeDraft(entries);
		const sent = multipartBatches(
			refusal(
				`Generator.${saved}.p_max_pu`,
				"p_max_pu must be at most 1 (got 1.5).",
			),
		);
		const dialog = await openSeriesSave();
		await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
		await dialog.findByRole("list", { name: "Refused changes" });
		await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
		expect(sent[0]?.series).toEqual({
			generators: { p_max_pu: { [saved]: [0.5, 0.9, 0.8] } },
		});
		const cell = () =>
			screen.getByTestId(gridTestId.cell("Z2 wind", "p_max_pu"));
		expect(
			within(cell()).getByTitle("p_max_pu must be at most 1 (got 1.5)."),
		).toBeInTheDocument();

		// Act
		// The series edit is taken back where it was made: series are edited in
		// the old app, which shared the draft.
		await fromAnotherTab({ baseVersion: "v7", entries, series: {} });

		// Assert
		await waitFor(() =>
			expect(
				within(cell()).queryByTitle("p_max_pu must be at most 1 (got 1.5)."),
			).toBeNull(),
		);
	},
);

const REFUSED_SERIES = "p_max_pu must be at most 1 (got 1.5).";

async function refusedSeriesCell() {
	storeDraft([EDIT]);
	multipartBatches(SERIES_REFUSAL);
	const dialog = await openSeriesSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	const cell = () => screen.getByTestId(gridTestId.cell("Z2 wind", "p_max_pu"));
	expect(within(cell()).getByTitle(REFUSED_SERIES)).toBeInTheDocument();
	return cell;
}

test("a sent series the batch refuses stays marked through an unrelated draft edit", async () => {
	// Arrange
	const cell = await refusedSeriesCell();

	// Act
	await fromAnotherTab({
		baseVersion: "v7",
		entries: [{ ...EDIT, patch: { p_nom: 2100 } }],
		series: SERIES,
	});

	// Assert
	expect(within(cell()).getByTitle(REFUSED_SERIES)).toBeInTheDocument();
});

test("a sent whole series holding NaN that the batch refuses stays marked through an unrelated draft edit", async () => {
	// Arrange
	const values = {
		generators: {
			p_max_pu: { "Z2 wind": new Float64Array([Number.NaN, 0.5, 0.5]) },
		},
	};
	storeDraft([EDIT], { series: {}, extra: { values } });
	multipartBatches(SERIES_REFUSAL);
	const dialog = await openSeriesSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	const cell = () => screen.getByTestId(gridTestId.cell("Z2 wind", "p_max_pu"));
	expect(within(cell()).getByTitle(REFUSED_SERIES)).toBeInTheDocument();

	// Act
	await fromAnotherTab({
		baseVersion: "v7",
		entries: [{ ...EDIT, patch: { p_nom: 2100 } }],
		series: {},
		values,
	});

	// Assert
	expect(within(cell()).getByTitle(REFUSED_SERIES)).toBeInTheDocument();
});

test("a sent series the batch refuses is cleared when its value changes", async () => {
	// Arrange
	const cell = await refusedSeriesCell();

	// Act
	await fromAnotherTab({
		baseVersion: "v7",
		entries: [EDIT],
		series: EDITED_AGAIN,
	});

	// Assert
	await waitFor(() =>
		expect(within(cell()).queryByTitle(REFUSED_SERIES)).toBeNull(),
	);
});

test("a series the route refuses for a missing component, when the latest version cannot be read, leaves Save to retry", async () => {
	// Arrange
	storeDraft([]);
	let written = false;
	let patches = 0;
	server.use(
		getUpdateNetworkSeriesMockHandler(() => {
			patches += 1;
			written = true;
			throw HttpResponse.json(
				{
					type: "/problems/invalid-uploaded-series",
					title: "Invalid series",
					status: 422,
					detail: "One series is invalid.",
					errors: [
						{
							location: "Generator.Z2 wind.p_max_pu",
							message: "No such component.",
						},
					],
				},
				{ status: 422 },
			);
		}),
		getGetNetworkMockHandler(() => {
			if (written) {
				throw HttpResponse.json(
					{
						type: "/problems/unavailable",
						title: "Unavailable",
						status: 503,
						detail: "The server is busy.",
					},
					{ status: 503 },
				);
			}
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: "v7",
				status: "not_run",
				timesteps: STEPS,
				component_counts: { generators: 2 },
			});
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(
		await dialog.findByText(
			"Could not check the latest version. Your draft is kept.",
		),
	).toBeVisible();
	expect(dialog.queryByRole("list", { name: "Refused changes" })).toBeNull();
	expect(dialog.getByRole("button", { name: "Save v4" })).toBeEnabled();
	written = false;
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await waitFor(() => expect(patches).toBe(2));
});

test("a mixed-attribute series draft of over a thousand series suggests a title with a formatted count", async () => {
	// Arrange
	const cells = (prefix: string) =>
		Object.fromEntries(
			Array.from({ length: 600 }, (_, index) => [
				`${prefix}${index}`,
				{ "0": "0.5" },
			]),
		);
	storeDraft([], {
		series: { generators: { p_max_pu: cells("A"), p_min_pu: cells("B") } },
		held: {},
	});

	// Act
	const dialog = await openSeriesSave();

	// Assert
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
		"Edit 1,200 series",
	);
});

test("a mixed draft of 6,000 series and 6,000 renames sends every series under its new name", async () => {
	// Arrange
	const names = Array.from({ length: 6000 }, (_, index) => `G${index}`);
	storeDraft(
		names.map((each) =>
			update("generators", each, "name", each, each.replace("G", "H")),
		),
		{
			series: {
				generators: {
					p_max_pu: Object.fromEntries(
						names.map((each) => [each, { "0": "0.5" }]),
					),
				},
			},
			held: {},
		},
	);
	server.use(
		getListComponentsMockHandler(() => {
			const items = names.map(
				(each) =>
					({
						component_type: "Generator",
						name: each,
						carrier: "wind",
					}) as ComponentBody,
			);
			return {
				version_id: "v7",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	const sent = multipartBatches();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.batch.operations).toHaveLength(6000);
	expect(sent[0]?.series).toEqual({
		generators: {
			p_max_pu: Object.fromEntries(
				names.map((each) => [each.replace("G", "H"), [0.5, 1, 1]]),
			),
		},
	});
}, 60_000);

test("an existing component named constructor with no held series, on a one-timestep network, saves its series edit", async () => {
	// Arrange
	const step = STEPS.slice(0, 1);
	storeDraft([], {
		series: { generators: { p_max_pu: { constructor: { "0": "0.5" } } } },
		held: {},
		steps: step,
	});
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: current,
				status: "not_run",
				timesteps: step,
				component_counts: { generators: 3 },
			}),
		),
		getListComponentsMockHandler(() => {
			const items = [
				...GENERATORS,
				{ component_type: "Generator", name: "constructor", carrier: "wind" },
			] as ComponentBody[];
			return {
				version_id: "v7",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	const patches = seriesWrites();
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toEqual({
		generators: { p_max_pu: { constructor: [0.5] } },
	});
});

test("a series-only save refused for a component gone from a network that moved on is stale, not a refusal", async () => {
	// Arrange
	storeDraft([]);
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			current = "v8";
			return {
				version_id: "v7",
				timesteps: STEPS,
				series: { generators: { p_max_pu: { "Z2 wind": [1, 0.9, 0.8] } } },
			};
		}),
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
							message: "No generator Z2 wind.",
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await expectReapply();
	expect(screen.queryByRole("list", { name: "Refused changes" })).toBeNull();
	expect(await stored()).toMatchObject({ series: SERIES });
});

const CREATE = {
	op: "create",
	type: "generators",
	name: "New wind",
	body: { carrier: "wind" },
};

test("a refused series of a component the draft creates is unmarked once its series edit is taken back, though the create stays", async () => {
	// Arrange
	const series = { generators: { p_max_pu: { "New wind": { "0": "0.5" } } } };
	storeDraft([CREATE], { series });
	const sent = multipartBatches(
		refusal("Generator.New wind.p_max_pu", "p_max_pu must be at most 1."),
	);
	const dialog = await openSeriesSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	expect(sent[0]?.series).toEqual({
		generators: { p_max_pu: { "New wind": [0.5, 1, 1] } },
	});
	const cell = () => cellOf("New wind", "p_max_pu");
	expect(
		await within(cell()).findByTitle("p_max_pu must be at most 1."),
	).toBeInTheDocument();

	// Act
	await fromAnotherTab({ baseVersion: "v7", entries: [CREATE], series: {} });

	// Assert
	await waitFor(() =>
		expect(
			within(cell()).queryByTitle("p_max_pu must be at most 1."),
		).toBeNull(),
	);
});

const TITLE_REFUSAL = (location: string) =>
	HttpResponse.json(
		{
			type: "/problems/validation-failed",
			title: "Validation failed",
			status: 422,
			detail: "the request is not valid",
			errors: [{ location, message: "The title is too long." }],
		},
		{ status: 422 },
	);

test("a component refused in a mixed save is listed with Go to cell and marked", async () => {
	// Arrange
	storeDraft([update("generators", "Z1 gas", "name", "Z1 gas", "Z1 renamed")]);
	multipartBatches(
		refusal("body.batch.operations.0.body.name", "Name is taken."),
	);
	const dialog = await openSeriesSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	expect(refusals.getByText("name: Name is taken.")).toBeVisible();

	// Act
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));

	// Assert
	const refused = await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await waitFor(() => expect(refused).toHaveFocus());
	expect(within(refused).getByTitle("Name is taken.")).toBeInTheDocument();
});

test("a title the multipart batch refuses is shown on the title field", async () => {
	// Arrange
	storeDraft([EDIT]);
	multipartBatches(() => TITLE_REFUSAL("body.batch.title"));
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("textbox", { name: "Title" }),
		).toHaveAccessibleDescription("The title is too long."),
	);
	expect(dialog.getAllByText("The title is too long.")).toHaveLength(1);
});

test("a title the series route refuses is shown on the title field", async () => {
	// Arrange
	storeDraft([]);
	server.use(
		getUpdateNetworkSeriesMockHandler(() => {
			throw TITLE_REFUSAL("query.title");
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("textbox", { name: "Title" }),
		).toHaveAccessibleDescription("The title is too long."),
	);
	expect(dialog.getAllByText("The title is too long.")).toHaveLength(1);
});

test("the draft is cleared before a slow refetch of the network's queries answers", async () => {
	// Arrange
	saves();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	server.use(
		getGetNetworkMockHandler(async () => {
			if (batches.length > 0) await held;
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: current,
				status: "not_run",
				timesteps: [],
				component_counts: { generators: 2 },
			});
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	await waitFor(async () => expect(await stored()).toBeUndefined());
	release();
});

test("a save that lands marks Home's list of all networks stale", async () => {
	// Arrange
	saves();
	const { queryClient } = await open();
	const key = getListAllNetworksQueryKey({ sort: "-updated_at", limit: 6 });
	queryClient.setQueryData(key, { items: [], total: 0, limit: 6, offset: 0 });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() =>
		expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true),
	);
});

test("Save and solve whose component edits settle away solves the base version without a batch", async () => {
	// Arrange
	storeDraft([update("generators", "Z1 gas", "p_nom", 1600, 2000)], {
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
		held: { "Z2 wind": [0.5, 0.9, 0.8] },
	});
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save and solve" });
	const dialog = await openSaveAndSolve();

	// Act
	fireEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	updateDraft("gb", "zonal", "v7", (draft) => ({ ...draft, entries: [] }));

	// Assert
	await waitFor(() => expect(solves).toHaveLength(1));
	expect(solves[0]?.ifMatch).toBe('"v7"');
	expect(batches).toHaveLength(0);
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
});

test("a retry refused as stale after a solve whose answer was lost goes to the run that started although the network cannot be read", async () => {
	// Arrange
	saves();
	const landed = getGetRunResponseMock({
		id: "r1",
		status: "queued",
		method: "optimize",
		solve_params: {},
		network: { project: "gb", name: "zonal", version_id: "v8" },
	}) as Run;
	// Listed only from the retry on, so no read of the runs can claim it before then.
	let shown = false;
	const posts: { key: string | null; status: number }[] = [];
	server.use(
		getCreateRunMockHandler(({ request }) => {
			const key = request.headers.get("Idempotency-Key");
			if (posts.length === 0) {
				posts.push({ key, status: 0 });
				throw HttpResponse.error();
			}
			shown = true;
			current = "v9";
			const refusal = stale();
			posts.push({ key, status: refusal.status });
			throw refusal;
		}),
		getListRunsMockHandler(() => {
			const items = shown ? [landed] : [];
			return { items, total: items.length, limit: 200, offset: 0 };
		}),
	);
	const { router } = await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await dialog.findByText("Could not start the solve. Try again.");
	server.use(
		getGetNetworkMockHandler(() => {
			throw HttpResponse.json({ title: "Down", status: 500 }, { status: 500 });
		}),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/solve`),
	);
	expect(batches).toHaveLength(1);
	expect(posts.map((each) => each.status)).toEqual([0, 412]);
	expect(posts[1]?.key).toBe(posts[0]?.key);
});

test("Save only is offered while the solve options load, and saves without them", async () => {
	// Arrange
	saves();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	server.use(
		getListFrameworkMethodsMockHandler(async () => {
			await held;
			return { items: METHODS };
		}),
	);
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Save only" }),
	);

	// Assert
	expect(dialog.queryByRole("combobox", { name: "Solver" })).toBeNull();
	await waitFor(() => expect(batches).toHaveLength(1));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(solves).toHaveLength(0);
});

test("a solve refused as stale after a save the server found unchanged does not say the version was saved", async () => {
	// Arrange
	saves("v7");
	server.use(
		getCreateRunMockHandler(() => {
			current = "v9";
			throw stale();
		}),
	);
	await open();
	const dialog = await openSaveAndSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(
		await dialog.findByText(
			"zonal now has a newer version, so nothing was solved.",
		),
	).toBeVisible();
	expect(dialog.queryByText(/was saved/)).toBeNull();
});

test("a solve whose answer was lost, refused as stale after a save the server found unchanged, does not say the version was saved", async () => {
	// Arrange
	saves("v7");
	let tries = 0;
	server.use(
		getCreateRunMockHandler(() => {
			tries += 1;
			if (tries === 1) throw HttpResponse.error();
			current = "v9";
			throw stale();
		}),
	);
	await open();
	const dialog = await openSaveAndSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await dialog.findByText("Could not start the solve. Try again.");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	expect(
		await dialog.findByText(
			"zonal now has a newer version, so nothing was solved.",
		),
	).toBeVisible();
	expect(dialog.queryByText(/was saved/)).toBeNull();
});

test("Ctrl+S on a Mac opens nothing", async () => {
	// Arrange
	await open();

	// Act
	fireEvent.keyDown(window, { key: "s", code: "KeyS", ctrlKey: true });

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("Ctrl+S opens Save a new version off a Mac, and ⌘S does not", async () => {
	// Arrange
	onMac.value = false;
	await open();

	// Act
	fireEvent.keyDown(window, { key: "s", code: "KeyS", metaKey: true });
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
	fireEvent.keyDown(window, { key: "s", code: "KeyS", ctrlKey: true });
	expect(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();
});

test("⌘S opens Save a new version on a layout whose S key types another letter", async () => {
	// Arrange
	await open();

	// Act
	fireEvent.keyDown(window, { key: "ы", code: "KeyS", metaKey: true });

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();
});

test("an edit of a refused cell that the browser refuses to store leaves the refusal marked", async () => {
	// Arrange
	refuses([
		{ location: "Generator.Z1 gas.carrier", message: "No carrier gas." },
	]);
	await open();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	const carrier = () =>
		screen.getByTestId(gridTestId.cell("Z1 gas", "carrier"));
	expect(within(carrier()).getByTitle("No carrier gas.")).toBeInTheDocument();
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);

	// Act
	await userEvent.dblClick(carrier());
	const typed = await screen.findByRole("textbox", {
		name: "Carrier of Z1 gas",
	});
	await userEvent.clear(typed);
	await userEvent.type(typed, "coal{Enter}");
	await act(async () => draftsSettled());

	// Assert
	expect(within(carrier()).getByTitle("No carrier gas.")).toBeInTheDocument();
});

test("the toast lists a warning the server repeats once", async () => {
	// Arrange
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			current = "v8";
			return {
				version_id: "v8",
				components: [],
				removed: [],
				warnings: Array.from({ length: 2 }, () => ({
					type: "unusual-value",
					location: "generators.G1",
					message: "Warning.",
				})),
			};
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await screen.findByText("Saved v4")).toBeVisible();
	expect(screen.getAllByText("generators.G1: Warning.")).toHaveLength(1);
});

test("a refused numeric cell keeps its value right-aligned beside the mark", async () => {
	// Arrange
	refuses();
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByRole("list", { name: "Refused changes" });
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));

	// Assert
	expect(
		within(screen.getByTestId(gridTestId.cell("Z1 gas", "p_nom"))).getByTitle(
			"p_nom must be at least 0 (got -5).",
		),
	).toHaveClass("justify-end");
});

test("⌘S opens Save a new version on a layout where S sits on another key", async () => {
	// Arrange
	await open();

	// Act
	fireEvent.keyDown(window, { key: "s", code: "Semicolon", metaKey: true });

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();
});

test("⌘ and the key that sits where S is on QWERTY but types R opens nothing", async () => {
	// Arrange
	await open();

	// Act
	fireEvent.keyDown(window, { key: "r", code: "KeyS", metaKey: true });
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("⌘S opens Save a new version while a cell's editor is open", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z1 gas", "carrier")),
	);
	const typed = await screen.findByRole("textbox", {
		name: "Carrier of Z1 gas",
	});

	// Act
	fireEvent.keyDown(typed, { key: "s", code: "KeyS", metaKey: true });

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	).toBeVisible();
});

test("⌘S in a cell's editor opens nothing once another tab takes over while the edit settled", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z1 gas", "carrier")),
	);
	const typed = await screen.findByRole("textbox", {
		name: "Carrier of Z1 gas",
	});
	let release = () => {};
	gate.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => {
		gate.hold = undefined;
		release();
	});
	fireEvent.keyDown(typed, { key: "s", code: "KeyS", metaKey: true });
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "Carrier of Z1 gas" }),
		).toBeNull(),
	);
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		{ steal: true },
		() => new Promise<void>(() => {}),
	);
	await screen.findByText("Editing in another tab");

	// Act
	release();

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("a save whose lock another tab steals while it reads what to send sends nothing", async () => {
	// Arrange
	await open();
	const dialog = await openSave();
	let release = () => {};
	gate.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => {
		gate.hold = undefined;
		release();
	});
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		{ steal: true },
		() => new Promise<void>(() => {}),
	);
	await screen.findByText("Editing in another tab");

	// Act
	release();

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(batches).toHaveLength(0);
});

test("⌘S in a cell's editor opens nothing once a dialog opened while the edit settled", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z1 gas", "carrier")),
	);
	const typed = await screen.findByRole("textbox", {
		name: "Carrier of Z1 gas",
	});
	let release = () => {};
	gate.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => {
		gate.hold = undefined;
		release();
	});
	fireEvent.keyDown(typed, { key: "s", code: "KeyS", metaKey: true });
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "Carrier of Z1 gas" }),
		).toBeNull(),
	);
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await screen.findByRole("dialog", { name: "Discard the draft?" });

	// Act
	release();

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("⌘S in a cell's editor opens nothing once the page was left while the edit settled", async () => {
	// Arrange
	const { unmount } = await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z1 gas", "carrier")),
	);
	const typed = await screen.findByRole("textbox", {
		name: "Carrier of Z1 gas",
	});
	let release = () => {};
	gate.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => {
		gate.hold = undefined;
		release();
	});
	fireEvent.keyDown(typed, { key: "s", code: "KeyS", metaKey: true });
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "Carrier of Z1 gas" }),
		).toBeNull(),
	);
	unmount();

	// Act
	release();

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(useSaveVersion.getState().network).toBeNull();
});

test("⌘S ends the edit in a cell's editor, so the batch carries what was typed", async () => {
	// Arrange
	saves();
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z2 wind", "carrier")),
	);
	const typed = await screen.findByRole("textbox", {
		name: "Carrier of Z2 wind",
	});
	await userEvent.clear(typed);
	await userEvent.type(typed, "solar");

	// Act
	fireEvent.keyDown(typed, { key: "s", code: "KeyS", metaKey: true });
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Title" })).toHaveFocus(),
	);
	expect(dialog.getByRole("button", { name: "Save v4" })).toBeVisible();
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toContainEqual(
		expect.objectContaining({
			op: "update",
			name: "Z2 wind",
			body: { carrier: "solar" },
		}),
	);
});

// Clears the draft once the save has begun and is waiting on the store to settle.
async function emptyDuringSettle(base: string, press: () => void) {
	let release = () => {};
	gate.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => {
		gate.hold = undefined;
		release();
	});
	press();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Keep editing" })).toBeDisabled(),
	);
	updateDraft("gb", "zonal", base, (draft) => ({ ...draft, entries: [] }));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	release();
}

test("Save and solve of a draft that settles away entirely solves the base version", async () => {
	// Arrange
	saves();
	storeEntries([update("generators", "Z1 gas", "p_nom", 1600, 2000)]);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save and solve" });
	const dialog = await openSaveAndSolve();

	// Act
	await emptyDuringSettle("v7", () =>
		fireEvent.click(dialog.getByRole("button", { name: "Save and solve" })),
	);

	// Assert
	await waitFor(() => expect(solves).toHaveLength(1));
	expect(solves[0]?.ifMatch).toBe('"v7"');
	expect(batches).toHaveLength(0);
});

test("a required field a created component holds only as a draft series is not listed as empty, and Save stays on", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("p_set", { required: true, series: "optional", rank: 0 }),
				...FIELDS,
			],
		},
		rows: { generators: GENERATORS },
	});
	storeDraft([createEntry({ type: "generators", name: "G9" }, {})], {
		series: {},
		extra: {
			values: { generators: { p_set: { G9: new Float64Array([1, 2, 3]) } } },
		},
	});

	// Act
	const dialog = await openSeriesSave();

	// Assert
	expect(
		dialog.queryByRole("list", { name: "Required fields left empty" }),
	).toBeNull();
	expect(dialog.getByRole("button", { name: "Save v4" })).toBeEnabled();
});

test("a create that lands while the save waits on the store, with a required field empty, is held, not sent", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("bus", { value_type: "string", required: true, rank: 0 }),
				...FIELDS,
			],
		},
		rows: { generators: GENERATORS },
	});
	saves();
	await open();
	const dialog = await openSave();
	let release = () => {};
	gate.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => {
		gate.hold = undefined;
		release();
	});
	fireEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Keep editing" })).toBeDisabled(),
	);
	updateDraft("gb", "zonal", "v7", (draft) => ({
		...draft,
		entries: [
			...draft.entries,
			createEntry({ type: "generators", name: "G9" }, {}),
		],
	}));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Act
	release();

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(batches).toEqual([]);
	expect(
		within(
			dialog.getByRole("list", { name: "Required fields left empty" }),
		).getByText("G9"),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Save v4" })).toBeDisabled();
});

test("a solve that fails after the draft settled away can be tried again, on the base version", async () => {
	// Arrange
	saves();
	let posted = 0;
	server.use(
		getCreateRunMockHandler(({ request }) => {
			posted += 1;
			solves.push({ body: null, ifMatch: request.headers.get("If-Match") });
			if (posted === 1) {
				throw HttpResponse.json(
					{
						type: "/problems/unavailable",
						title: "Unavailable",
						status: 503,
						detail: "The server is busy.",
					},
					{ status: 503 },
				);
			}
			return getGetRunResponseMock({
				id: "r1",
				status: "queued",
				network: { project: "gb", name: "zonal", version_id: current },
			});
		}),
	);
	storeEntries([update("generators", "Z1 gas", "p_nom", 1600, 2000)]);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save and solve" });
	const dialog = await openSaveAndSolve();
	await emptyDuringSettle("v7", () =>
		fireEvent.click(dialog.getByRole("button", { name: "Save and solve" })),
	);
	expect(await dialog.findByText("The server is busy.")).toBeVisible();

	// Act
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Save and solve" }),
		).toBeEnabled(),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() => expect(solves).toHaveLength(2));
	expect(solves[1]?.ifMatch).toBe('"v7"');
	expect(batches).toHaveLength(0);
});

test("Save version of a draft that settles away entirely closes without a batch", async () => {
	// Arrange
	const track = startUserpilot();
	saves();
	storeEntries([update("generators", "Z1 gas", "p_nom", 1600, 2000)]);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await emptyDuringSettle("v7", () =>
		fireEvent.click(dialog.getByRole("button", { name: "Save v4" })),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	expect(batches).toHaveLength(0);
	expect(solves).toHaveLength(0);
	await settle();
	expect(track).not.toHaveBeenCalled();
});

test("the solve after a save is posted although the new version's number cannot be read yet", async () => {
	// Arrange
	saves();
	server.use(
		getGetNetworkVersionMockHandler(async ({ params }) => {
			if (params.versionId === "v8") await delay("infinite");
			return {
				version_id: String(params.versionId),
				version_number: NUMBERS[String(params.versionId)] ?? 1,
				title: "A version",
				created_at: "2026-11-01T09:30:00Z",
				copied_from: null,
				parent_version_id: null,
				status: "not_run",
			};
		}),
	);
	await open();
	const dialog = await openSaveAndSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() => expect(solves).toHaveLength(1));
	expect(solves[0]?.ifMatch).toBe('"v8"');
});

test("an edit after a save lands waits for the rows of the saved version, and then lands on it", async () => {
	// Arrange
	saves();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	server.use(
		getGetNetworkMockHandler(async () => {
			if (batches.length > 0) await held;
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: current,
				status: "not_run",
				timesteps: [],
				component_counts: { generators: 2 },
			});
		}),
		getListComponentsMockHandler(async ({ params }) => {
			if (batches.length > 0) await held;
			return {
				version_id: current,
				items:
					params.type === "generators"
						? GENERATORS.map((each) =>
								current === "v8" && each.name === "Z1 gas"
									? { ...each, p_nom: 2000 }
									: each,
							)
						: [],
				total: 2,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	const carrier = () =>
		screen.getByTestId(gridTestId.cell("Z1 gas", "carrier"));

	// Act
	await userEvent.dblClick(carrier());

	// Assert
	expect(
		screen.queryByRole("textbox", { name: "Carrier of Z1 gas" }),
	).toBeNull();
	release();
	await waitFor(() =>
		expect(
			within(screen.getByTestId(gridTestId.cell("Z1 gas", "p_nom"))).getByText(
				"2,000",
			),
		).toBeVisible(),
	);
	await waitFor(async () => {
		await userEvent.dblClick(carrier());
		expect(
			screen.getByRole("textbox", { name: "Carrier of Z1 gas" }),
		).toBeVisible();
	});
	await userEvent.type(
		screen.getByRole("textbox", { name: "Carrier of Z1 gas" }),
		"x{Enter}",
	);
	expect(await stored()).toMatchObject({ baseVersion: "v8" });
});

test("a solve refused as stale when the settled-away draft sent no batch does not say the version was saved", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [update("generators", "Z1 gas", "p_nom", 1600, 2000)],
		series: {},
	});
	server.use(
		getCreateRunMockHandler(() => {
			throw stale();
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save and solve" });
	const dialog = await openSaveAndSolve();

	// Act
	await emptyDuringSettle("v7", () =>
		fireEvent.click(dialog.getByRole("button", { name: "Save and solve" })),
	);

	// Assert
	expect(
		await dialog.findByText(
			"zonal now has a newer version, so nothing was solved.",
		),
	).toBeVisible();
	expect(dialog.queryByText(/was saved/)).toBeNull();
	expect(batches).toHaveLength(0);
});

async function openClean() {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
	});
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	return rendered;
}

test("⌘S in a first edit still open in a cell's editor opens Save with that edit", async () => {
	// Arrange
	saves();
	await openClean();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z2 wind", "carrier")),
	);
	const typed = await screen.findByRole("textbox", {
		name: "Carrier of Z2 wind",
	});
	await userEvent.clear(typed);
	await userEvent.type(typed, "solar");

	// Act
	fireEvent.keyDown(typed, { key: "s", code: "KeyS", metaKey: true });
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Title" })).toHaveFocus(),
	);
	expect(dialog.getByText("1 change")).toBeVisible();
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toContainEqual(
		expect.objectContaining({ name: "Z2 wind", body: { carrier: "solar" } }),
	);
});

test("⌘S over text the editor refuses keeps the editor open with its reason and opens nothing", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom")),
	);
	const typed = await screen.findByRole("textbox", { name: /of Z2 wind/ });
	await userEvent.clear(typed);
	await userEvent.type(typed, "abc");

	// Act
	fireEvent.keyDown(typed, { key: "s", code: "KeyS", metaKey: true });

	// Assert
	expect(await screen.findByRole("alert")).toBeVisible();
	expect(typed).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("a Save whose drafts do not settle says nothing was saved, and Save can be pressed again", async () => {
	// Arrange
	saves();
	await open();
	const dialog = await openSave();
	const aborted = Promise.reject(new Error("The transaction was aborted."));
	aborted.catch(() => {});
	gate.hold = aborted;
	onTestFinished(() => {
		gate.hold = undefined;
	});
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	expect(
		await dialog.findByText(
			"Could not finish storing your draft. Nothing was saved, and your draft is kept.",
		),
	).toBeVisible();
	gate.hold = undefined;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	// The save reads the new version's number after it lands, and that read must not
	// outlive the file.
	expect(await screen.findByText("Saved v4")).toBeVisible();
});

const settle = () =>
	act(() => new Promise((resolve) => setTimeout(resolve, 50)));

test("a save that wrote a version sends version_saved with the counts of what it changed", async () => {
	// Arrange
	const track = startUserpilot();
	saves();
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	await settle();
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("version_saved", {
		components_added: 0,
		components_edited: 1,
		components_deleted: 0,
		component_types: 1,
		series_changed: 0,
		constraints: 0,
	});
});

test("a save of components and a series counts the series written", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft(
		[
			EDIT,
			{
				op: "delete",
				type: "loads",
				name: "L1",
				cascade: false,
				referrers: [],
			},
			{
				op: "create",
				type: "generators",
				name: "G9",
				body: { component_type: "Generator", name: "G9", carrier: "gas" },
			},
		],
		{
			series: {
				generators: {
					p_max_pu: { "Z2 wind": { "0": "0.5" }, "Z1 gas": { "0": "0.7" } },
				},
			},
			held: { "Z2 wind": [1, 0.9, 0.8], "Z1 gas": [1, 1, 1] },
		},
	);
	multipartBatches();
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalled());
	await settle();
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("version_saved", {
		components_added: 1,
		components_edited: 1,
		components_deleted: 1,
		component_types: 2,
		series_changed: 2,
		constraints: 0,
	});
});

test("Save and solve sends version_saved once", async () => {
	// Arrange
	const track = startUserpilot();
	saves();
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() => expect(solves).toHaveLength(1));
	await settle();
	expect(
		track.mock.calls.filter(([event]) => event === "version_saved"),
	).toHaveLength(1);
});

test("a save the server finds unchanged sends no version_saved", async () => {
	// Arrange
	const track = startUserpilot();
	saves("v7");
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeVisible();
	await settle();
	expect(track).not.toHaveBeenCalled();
});

test("a save refused as stale sends one version_save_refused listing each kind it held", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([EDIT]);
	multipartBatches(() => {
		current = "v8";
		return HttpResponse.json(
			{
				type: "/problems/precondition-failed",
				title: "Stale",
				status: 412,
				detail: "The network has a newer version.",
			},
			{ status: 412 },
		);
	});
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await expectReapply();
	await settle();
	expect(track.mock.calls).toEqual([
		["version_save_refused", { what: "components,series", reason: "stale" }],
		["changes_moved", { outcome: "cancelled", renamed: 0, dropped: 0 }],
	]);
});

test("a save the server refuses sends version_save_refused with the problem's slug for the kind it refused", async () => {
	// Arrange
	const track = startUserpilot();
	refuses();
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await dialog.findByRole("list", { name: "Refused changes" });
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"version_save_refused",
			{ what: "components", reason: "invalid-component-attributes" },
		],
	]);
});

test("a refused series write sends version_save_refused for series", async () => {
	// Arrange
	const track = startUserpilot();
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

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await dialog.findByRole("list", { name: "Refused changes" });
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"version_save_refused",
			{ what: "series", reason: "invalid-uploaded-series" },
		],
	]);
});

test("a refusal whose problem type is no slug sends the reason refused", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/Not A Slug",
					title: "Refused",
					status: 422,
					detail: "Refused.",
				},
				{ status: 422 },
			);
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await dialog.findByText("Refused.");
	await settle();
	expect(track.mock.calls).toEqual([
		["version_save_refused", { what: "components", reason: "refused" }],
	]);
});

test("a series removal for a component the base no longer holds sends version_save_refused as series_invalid", async () => {
	// Arrange
	const track = startUserpilot();
	seriesWrites();
	storeDraft([], {
		series: {},
		extra: { seriesRemoved: { generators: { p_max_pu: { "Z9 gone": true } } } },
	});
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await dialog.findByText("Z9 gone is no longer in zonal.");
	await settle();
	expect(track.mock.calls).toEqual([
		["version_save_refused", { what: "series", reason: "series_invalid" }],
	]);
});

test("a create held for a required field sends version_save_refused as required", async () => {
	// Arrange
	const track = startUserpilot();
	arrange({
		fields: {
			generators: [
				field("bus", { value_type: "string", required: true, rank: 0 }),
				...FIELDS,
			],
		},
		rows: { generators: GENERATORS },
	});
	saves();
	await open();
	const dialog = await openSave();
	let release = () => {};
	gate.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => {
		gate.hold = undefined;
		release();
	});
	fireEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Keep editing" })).toBeDisabled(),
	);
	updateDraft("gb", "zonal", "v7", (draft) => ({
		...draft,
		entries: [
			...draft.entries,
			createEntry({ type: "generators", name: "G9" }, {}),
		],
	}));
	await settle();

	// Act
	release();

	// Assert
	await settle();
	expect(track.mock.calls).toEqual([
		["version_save_refused", { what: "components", reason: "required" }],
	]);
});

async function saveAndSolve() {
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
}

test("Save and solve sends version_saved, then run_started with saved_first yes", async () => {
	// Arrange
	const track = startUserpilot();
	saves();
	await open();

	// Act
	await saveAndSolve();

	// Assert
	await waitFor(() => expect(solves).toHaveLength(1));
	await settle();
	expect(track.mock.calls.map(([event]) => event)).toEqual([
		"version_saved",
		"run_started",
	]);
	expect(track).toHaveBeenLastCalledWith("run_started", {
		framework: "pypsa",
		saved_first: "yes",
		method: expect.any(String),
		first_run: "yes",
		network_size: "under_1k",
	});
});

test("Save and solve over a save the server finds unchanged sends run_started with saved_first no, and no version_saved", async () => {
	// Arrange
	const track = startUserpilot();
	saves("v7");
	await open();

	// Act
	await saveAndSolve();

	// Assert
	await waitFor(() => expect(solves).toHaveLength(1));
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"run_started",
			{
				framework: "pypsa",
				saved_first: "no",
				method: expect.any(String),
				first_run: "yes",
				network_size: "under_1k",
			},
		],
	]);
});

test("a retry whose first solve was lost sends run_started once, with the first attempt's saved_first", async () => {
	// Arrange
	const track = startUserpilot();
	saves();
	const landed = getGetRunResponseMock({
		id: "r1",
		status: "queued",
		method: "optimize",
		solve_params: {},
		network: { project: "gb", name: "zonal", version_id: "v8" },
	}) as Run;
	let shown = false;
	let posted = 0;
	server.use(
		getCreateRunMockHandler(() => {
			posted += 1;
			if (posted === 1) throw HttpResponse.error();
			shown = true;
			current = "v9";
			throw HttpResponse.json(
				{
					type: "/problems/precondition-failed",
					title: "Stale",
					status: 412,
					detail: "The network has a newer version.",
				},
				{ status: 412 },
			);
		}),
		getListRunsMockHandler(() => {
			const items = shown ? [landed] : [];
			return { items, total: items.length, limit: 200, offset: 0 };
		}),
	);
	const { router } = await open();
	await userEvent.click(screen.getByRole("button", { name: "Save and solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await dialog.findByText("Could not start the solve. Try again.");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/solve`),
	);
	await settle();
	expect(track.mock.calls.filter(([event]) => event === "run_started")).toEqual(
		[
			[
				"run_started",
				{
					framework: "pypsa",
					saved_first: "yes",
					method: "optimize",
					first_run: "yes",
					solver: "highs",
					advanced_changed: 0,
					network_size: "under_1k",
				},
			],
		],
	);
});

test("a component renamed and edited in one save counts as one edited", async () => {
	// Arrange
	const track = startUserpilot();
	saves();
	storeEntries([
		update("generators", "Z1 gas", "name", "Z1 gas", "Z1 renamed"),
		update("generators", "Z1 gas", "p_nom", 1600, 2100),
	]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.body.operations).toHaveLength(2);
	await settle();
	expect(track).toHaveBeenCalledWith(
		"version_saved",
		expect.objectContaining({ components_edited: 1, component_types: 1 }),
	);
});

test("a refusal shown again once the type list answers is sent once", async () => {
	// Arrange
	const track = startUserpilot();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await answered;
			return { items: PYPSA };
		}),
	);
	refuses([
		{ location: "Generator.Z2 wind.carrier", message: "No carrier nuclear." },
	]);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByText("No carrier nuclear.");

	// Act
	answer();

	// Assert
	await dialog.findByRole("list", { name: "Refused changes" });
	await settle();
	expect(
		track.mock.calls.filter(([event]) => event === "version_save_refused"),
	).toHaveLength(1);
});

test("a series cell refused while the type list is cold sends version_save_refused for series alone, once the list answers", async () => {
	// Arrange
	const track = startUserpilot();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await answered;
			return { items: PYPSA };
		}),
	);
	storeDraft([EDIT]);
	multipartBatches(
		refusal("Generator.Z2 wind.p_max_pu", "p_max_pu must be at most 1."),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByText("p_max_pu must be at most 1.");
	await settle();
	expect(track).not.toHaveBeenCalled();

	// Act
	answer();

	// Assert
	await dialog.findByRole("list", { name: "Refused changes" });
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"version_save_refused",
			{ what: "series", reason: "invalid-component-attributes" },
		],
	]);
});

test("a refusal whose type list cannot be read sends the kinds the save held", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			);
		}),
	);
	storeDraft([EDIT]);
	multipartBatches(
		refusal("Generator.Z2 wind.p_max_pu", "p_max_pu must be at most 1."),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await dialog.findByText("p_max_pu must be at most 1.");
	await settle();
	expect(track.mock.calls.filter(([event]) => event !== "error_shown")).toEqual(
		[
			[
				"version_save_refused",
				{ what: "components,series", reason: "invalid-component-attributes" },
			],
		],
	);
});

test("a refusal whose dialog is closed before the cold type list answers is still sent, by the kind the list places", async () => {
	// Arrange
	const track = startUserpilot();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await answered;
			return { items: PYPSA };
		}),
	);
	storeDraft([EDIT]);
	multipartBatches(
		refusal("Generator.Z2 wind.p_max_pu", "p_max_pu must be at most 1."),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));
	await dialog.findByText("p_max_pu must be at most 1.");
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);

	// Act
	answer();

	// Assert
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"version_save_refused",
			{ what: "series", reason: "invalid-component-attributes" },
		],
	]);
});

test("a series-only save counts the series the server reports changed", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([], {
		series: {
			generators: {
				p_max_pu: { "Z2 wind": { "0": "0.5" }, "Z1 gas": { "0": "0.7" } },
			},
		},
		held: { "Z2 wind": [1, 0.9, 0.8], "Z1 gas": [1, 1, 1] },
	});
	server.use(
		getUpdateNetworkSeriesMockHandler(() => {
			current = "v8";
			return {
				version_id: "v8",
				version_number: 4,
				title: "A version",
				created_at: "2026-11-20T09:30:00Z",
				created: true,
				changed: [
					{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
				],
				unchanged: [
					{ type: "generators", attribute: "p_max_pu", component: "Z1 gas" },
				],
			};
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalled());
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"version_saved",
			{
				components_added: 0,
				components_edited: 0,
				components_deleted: 0,
				component_types: 1,
				series_changed: 1,
				constraints: 0,
			},
		],
	]);
});

test("a title-only refusal of a save with components and a series sends no version_save_refused", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([EDIT]);
	multipartBatches(() => TITLE_REFUSAL("body.batch.title"));
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await dialog.findByText("The title is too long.");
	await settle();
	expect(track).not.toHaveBeenCalled();
});

test("a type edit and a series of another type count both types", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([update("loads", "L1", "p_set", 1, 2)]);
	multipartBatches();
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalled());
	expect(track).toHaveBeenCalledWith(
		"version_saved",
		expect.objectContaining({ component_types: 2 }),
	);
});

test("a series refusal whose version check then fails is still sent as series", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([]);
	let refused = false;
	server.use(
		getUpdateNetworkSeriesMockHandler(() => {
			refused = true;
			throw HttpResponse.json(
				{
					type: "/problems/invalid-uploaded-series",
					title: "Invalid series",
					status: 422,
					detail: "One series is invalid.",
				},
				{ status: 422 },
			);
		}),
		getGetNetworkMockHandler(() => {
			if (refused) throw HttpResponse.json({}, { status: 503 });
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: "v7",
				status: "not_run",
				timesteps: STEPS,
				component_counts: { generators: 2 },
			});
		}),
	);
	const dialog = await openSeriesSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await dialog.findByText(
		"Could not check the latest version. Your draft is kept.",
	);
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"version_save_refused",
			{ what: "series", reason: "invalid-uploaded-series" },
		],
	]);
});

test("an invalid-uploaded-series refusal names series though the type list cannot be read", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			);
		}),
	);
	storeDraft([EDIT]);
	multipartBatches(() =>
		HttpResponse.json(
			{
				type: "/problems/invalid-uploaded-series",
				title: "Invalid series",
				status: 422,
				detail: "One series is invalid.",
			},
			{ status: 422 },
		),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save v4" }));

	// Assert
	await dialog.findByText("One series is invalid.");
	await settle();
	expect(track.mock.calls.filter(([event]) => event !== "error_shown")).toEqual(
		[
			[
				"version_save_refused",
				{ what: "series", reason: "invalid-uploaded-series" },
			],
		],
	);
});
