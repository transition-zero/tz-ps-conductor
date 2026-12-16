import {
	getEditComponentsWithFormDataMockHandler,
	getListComponentsMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
	NetworkSeries,
	NetworkSeriesWrite,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
	getUpdateNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { handoverRefusal } from "@/features/drafts/draft-lock";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	readDraftRecord,
} from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, COUNTS, field, NETWORK } from "@/test/components";
import {
	holdIndexedDbWrites,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import { heardElsewhere, takeOverElsewhere } from "@/test/other-tabs";
import {
	act,
	createEvent,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const KEY = draftKey("gb", "zonal");

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
	field("marginal_cost", {
		group: "costs",
		default: 0,
		series: "optional",
		rank: 4,
	}),
];

const generator = (name: string) =>
	({ component_type: "Generator", name, bus: "Z1" }) as ComponentBody;

const LABELS = ["2019-01-07 00:00", "2019-01-07 01:00", "2019-01-07 02:00"];

const NEW_SOLAR = {
	op: "create",
	type: "generators",
	name: "New solar",
	id: "solar-1",
	body: { bus: "Z1" },
};

interface Patch {
	ifMatch: string | null;
	title: string | null;
	description: string | null;
	body: unknown;
}

// Each series PATCH; the first `answers` are given in turn, then a new version.
function capturePatches(
	...answers: ((() => Response | Promise<Response>) | undefined)[]
) {
	const patches: Patch[] = [];
	server.use(
		getUpdateNetworkSeriesMockHandler(async ({ request }) => {
			const url = new URL(request.url);
			patches.push({
				ifMatch: request.headers.get("If-Match"),
				title: url.searchParams.get("title"),
				description: url.searchParams.get("description"),
				body: await request.json(),
			});
			const answer = answers[patches.length - 1];
			if (answer !== undefined) throw await answer();
			return {
				version_id: `v${7 + patches.length}`,
				version_number: 3 + patches.length,
				title: "A version",
				created_at: "2026-11-27T09:30:00Z",
				created: true,
				changed: [
					{ type: "generators", attribute: "p_max_pu", component: "G1" },
					{ type: "generators", attribute: "p_max_pu", component: "G2" },
					{ type: "generators", attribute: "p_max_pu", component: "G3" },
				],
				unchanged: [],
			} as NetworkSeriesWrite;
		}),
	);
	return patches;
}

const problem = (status: number, type: string, detail: string) =>
	HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

function arrangePage(names = ["G1", "G2", "G3", "G4"], timesteps = LABELS) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: names.map(generator) },
		series: {
			generators: {
				p_max_pu: Object.fromEntries(
					names
						.filter((name) => name === "G2" || name === "G3")
						.map((name) => [name, timesteps.length]),
				),
			},
		},
		timesteps,
	});
	server.use(
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const url = new URL(request.url);
			return {
				version_id: url.searchParams.get("version") ?? "v7",
				timesteps,
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							url.searchParams
								.getAll("component")
								.map((name) => [name, timesteps.map(() => 0.5)]),
						),
					},
				},
			};
		}),
	);
}

beforeEach(() => {
	localStorage.clear();
	arrangePage();
});

const PAGE = `${NETWORK}/components/generators/series?attribute=p_max_pu`;

const csv = (lines: readonly string[], name = "sheet.csv") =>
	new File([lines.join("\n")], name, { type: "text/csv" });

const SHEET_LINES = [
	"timestep,g2,G3 [p.u.],G1,New solar,Hydro,notes",
	"2019-01-07 00:00,0.1,0.4,0.7,1,9,",
	"2019-01-07 01:00,0.2,0.5,0.8,1,9,",
	"2019-01-07 02:00,0.3,0.6,0.9,1,9,",
];

const SHEET = csv(
	[
		"timestep,g2,G3 [p.u.],G1,New solar,Hydro,notes",
		"2019-01-07 00:00,0.1,0.4,0.7,1,9,",
		"2019-01-07 01:00,0.2,0.5,0.8,1,9,",
		"2019-01-07 02:00,0.3,0.6,0.9,1,9,",
	],
	"winter.csv",
);

async function openDialog() {
	const user = userEvent.setup({ applyAccept: false });
	const { queryClient, router } = await renderWithRouter({
		initialLocation: PAGE,
	});
	await screen.findByRole("grid", { name: "Values" });
	await user.click(
		await screen.findByRole("button", { name: "Import a sheet" }),
	);
	const element = await screen.findByRole("dialog", {
		name: "Import p_max_pu",
	});
	return { user, element, dialog: within(element), queryClient, router };
}

function chooser() {
	const input = document.querySelector<HTMLInputElement>(
		'[role="dialog"] input[type="file"]',
	);
	if (input === null) throw new Error("No file input in the dialog");
	return input;
}

async function choose(file = SHEET) {
	const opened = await openDialog();
	await opened.user.upload(chooser(), file);
	await opened.dialog.findByRole("list", { name: "Columns" });
	return opened;
}

const result = (dialog: ReturnType<typeof within>, column: string) =>
	dialog.getByRole("listitem", { name: column });

function dropOnWindow(files: File[]) {
	const dataTransfer = { files, types: ["Files"], dropEffect: "none" };
	fireEvent(
		document.body,
		createEvent.dragEnter(document.body, { dataTransfer }),
	);
	fireEvent(
		document.body,
		createEvent.dragOver(document.body, { dataTransfer }),
	);
	const drop = createEvent.drop(document.body, { dataTransfer });
	fireEvent(document.body, drop);
	return drop;
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { series?: unknown; values?: unknown }
		| undefined;
}

test("columns are matched to generators by name, and each says what it will do", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [NEW_SOLAR],
		series: {},
	});

	// Act
	const { dialog } = await choose();

	// Assert
	const goesTo = (column: string) =>
		dialog.getByRole("combobox", { name: `${column} goes to` });
	expect(goesTo("g2")).toHaveTextContent("G2");
	expect(result(dialog, "g2")).toHaveTextContent("Replaces its series");
	expect(goesTo("G3 [p.u.]")).toHaveTextContent("G3");
	expect(result(dialog, "G3 [p.u.]")).toHaveTextContent("Replaces its series");
	expect(goesTo("G1")).toHaveTextContent("G1");
	expect(result(dialog, "G1")).toHaveTextContent("New series");
	expect(goesTo("New solar")).toHaveTextContent("Not imported");
	expect(result(dialog, "New solar")).toHaveTextContent(
		"New solar is not saved yet",
	);
	expect(result(dialog, "Hydro")).toHaveTextContent(
		"No generator by this name",
	);
	expect(result(dialog, "notes")).toHaveTextContent("Empty");
	expect(dialog.getByText("3 of 6 columns matched")).toBeVisible();
	expect(
		dialog.getByText("G4 gets no column and keeps what it holds."),
	).toBeVisible();
	expect(
		dialog.getByText("9 values, of the 20,000,000 one import can write."),
	).toBeVisible();
	expect(
		dialog.getByText("2 replaced · 1 new series · 3 columns not imported"),
	).toBeVisible();
	expect(dialog.getByText("v4")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Import 3 series" })).toBeEnabled();
});

test("Import writes one version at once, with the If-Match of the version shown, and leaves the draft alone", async () => {
	// Arrange
	const patches = capturePatches();
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Import p_max_pu" }),
		).toBeNull(),
	);
	expect(patches).toHaveLength(1);
	expect(patches[0]).toMatchObject({
		ifMatch: '"v7"',
		title: "Import p_max_pu for 3 generators",
		body: {
			generators: {
				p_max_pu: {
					G2: [0.1, 0.2, 0.3],
					G3: [0.4, 0.5, 0.6],
					G1: [0.7, 0.8, 0.9],
				},
			},
		},
	});
	expect(patches[0]?.description).toContain("Imported from winter.csv");
	expect(
		await screen.findByText("Imported p_max_pu: 1 new, 2 replaced."),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("an import tells the network's other tabs a version was saved", async () => {
	// Arrange
	capturePatches();
	const heard = heardElsewhere();
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "saved", key: "gb/zonal" }),
	);
});

test("an import confirmed while another tab takes the network over is not sent, and says why", async () => {
	// Arrange
	const patches = capturePatches();
	const { user, dialog } = await choose();
	takeOverElsewhere("gb", "zonal");
	await waitFor(() =>
		expect(handoverRefusal("gb", "zonal")).toBe(
			"Another tab is taking over editing.",
		),
	);

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	expect(
		await dialog.findByText("Another tab is taking over editing."),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("a column pointed at a component by hand imports there, and one left out is not sent", async () => {
	// Arrange
	const patches = capturePatches();
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Hydro goes to" }));
	await user.click(await screen.findByRole("option", { name: "G4" }));
	await user.click(dialog.getByRole("combobox", { name: "G1 goes to" }));
	await user.click(await screen.findByRole("option", { name: "Not imported" }));
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({
		generators: {
			p_max_pu: {
				G2: [0.1, 0.2, 0.3],
				G3: [0.4, 0.5, 0.6],
				G4: [9, 9, 9],
			},
		},
	});
});

test("over 20,000,000 values the dialog refuses, and nothing is sent", async () => {
	// Arrange
	const hours = Array.from({ length: 100_000 }, (_, index) =>
		new Date(Date.UTC(2019, 0, 1, index))
			.toISOString()
			.slice(0, 16)
			.replace("T", " "),
	);
	const names = Array.from({ length: 201 }, (_, index) => `G${index + 10}`);
	arrangePage(names, hours);
	const patches = capturePatches();
	const sheet = csv([
		`timestep,${names.join(",")}`,
		`${hours[0]},${names.map(() => "1").join(",")}`,
	]);

	const { user, dialog } = await choose(sheet);

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 201 series" }));

	// Assert
	expect(patches).toEqual([]);
	expect(dialog.getByText("Too many values")).toBeVisible();
	expect(
		dialog.getByText(
			"This would write 20,100,000 values, over the limit of 20,000,000. Leave some columns out.",
		),
	).toBeVisible();
	expect(
		dialog.getByRole("button", { name: "Import 201 series" }),
	).toBeDisabled();
}, 120_000);

test("draft edits to a series the import replaces are named, and Import asks first", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9", "1": "0.8" } } } },
	});
	const { user, dialog } = await choose();
	expect(dialog.getByText("G2 has unsaved edits")).toBeVisible();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	const guard = within(
		await screen.findByRole("alertdialog", {
			name: "Unsaved edits to 1 series this import replaces",
		}),
	);
	expect(
		guard.getByText(
			"2 cells of p_max_pu in G2 are in the draft. Writing a new version first would leave them out of date.",
		),
	).toBeVisible();

	// Act
	await user.click(guard.getByRole("button", { name: "Cancel" }));

	// Assert
	expect(patches).toEqual([]);
	expect((await stored())?.series).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.9", "1": "0.8" } } },
	});
});

test("Discard edits drops only the replaced series' edits from the draft, then writes the version", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {
			generators: {
				p_max_pu: { G2: { "0": "0.9" }, G4: { "1": "0.2" } },
			},
		},
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.ifMatch).toBe('"v7"');
	expect((await stored())?.series).toEqual({
		generators: { p_max_pu: { G4: { "1": "0.2" } } },
	});
});

test("a Discard the draft refuses sends nothing, and the guard says so", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));
	const restore = refuseIndexedDbWrites();

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	expect(
		await guard.findByText(
			"The edits were not discarded. Try again once the draft is up to date.",
		),
	).toBeVisible();
	restore();
	expect(patches).toEqual([]);
});

test("Save draft… saves the draft first, then writes the import on the version the save wrote", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));

	// Act
	await user.click(guard.getByRole("button", { name: "Save draft…" }));
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await user.click(save.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(2));
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { G2: expect.any(Array) } },
	});
	expect(patches[1]).toMatchObject({
		ifMatch: '"v8"',
		title: "Import p_max_pu for 3 generators",
	});
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Import p_max_pu" }),
		).toBeNull(),
	);
});

test("a version written meanwhile refuses the import as stale, and the dialog stays open", async () => {
	// Arrange
	const patches = capturePatches(() =>
		problem(412, "/problems/precondition-failed", "The version moved on."),
	);
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	expect(
		await dialog.findByText("zonal changed since you opened it."),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Reload" })).toBeVisible();
	expect(patches).toHaveLength(1);
	expect(
		dialog.getByRole("button", { name: "Import 3 series" }),
	).toBeDisabled();
});

test("a server refusal shows its detail and keeps the dialog open", async () => {
	// Arrange
	capturePatches(() =>
		problem(422, "/problems/validation-error", "p_max_pu of G2 is bad."),
	);
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	expect(await dialog.findByText("p_max_pu of G2 is bad.")).toBeVisible();
});

test("a .csv dropped on the window while the dialog is open loads into it, and no page overlay shows", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	const drop = dropOnWindow([SHEET]);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	expect(await dialog.findByText("winter.csv")).toBeVisible();
	expect(await dialog.findByRole("list", { name: "Columns" })).toBeVisible();
	expect(screen.queryByText(/^Drop/)).toBeNull();
});

test("a file over 50 MB is refused before it is read", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	const big = csv(["timestep,G1"], "big.csv");
	Object.defineProperty(big, "size", { value: 50_000_001 });
	const read = vi.spyOn(big, "text");

	// Act
	await user.upload(chooser(), big);

	// Assert
	expect(
		await dialog.findByText(
			"The file is over 50 MB, the most an import takes.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: /^Import/ })).toBeDisabled();
	expect(read).not.toHaveBeenCalled();
});

test("an earlier version offers no Import a sheet", async () => {
	// Arrange / Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v6/components/generators/series?attribute=p_max_pu`,
	});
	await screen.findByRole("grid", { name: "Values" });

	// Assert
	expect(screen.queryByRole("button", { name: "Import a sheet" })).toBeNull();
});

test("the dialog with a sheet chosen has no accessibility violations", async () => {
	// Arrange
	await choose();

	// Act
	const results = await axe.run(document.body);

	// Assert
	expect(results.violations).toEqual([]);
});

test("names match ignoring case, surrounding spaces and runs of spaces or underscores, exact names first", async () => {
	// Arrange
	arrangePage(["Z4_2 solar", "Gen A", "gen a", "G 1"]);
	const sheet = csv([
		"timestep,Z4_2_solar,gen a,Gen A,GEN A,g__1,G 1",
		"2019-01-07 00:00,1,2,3,4,5,6",
		"2019-01-07 01:00,1,2,3,4,5,6",
		"2019-01-07 02:00,1,2,3,4,5,6",
	]);

	// Act
	const { dialog } = await choose(sheet);

	// Assert
	const goesTo = (column: string) =>
		dialog.getByRole("combobox", { name: `${column} goes to` });
	expect(goesTo("Z4_2_solar")).toHaveTextContent("Z4_2 solar");
	expect(goesTo("gen a")).toHaveTextContent("gen a");
	expect(goesTo("Gen A")).toHaveTextContent("Gen A");
	expect(goesTo("GEN A")).toHaveTextContent("Not imported");
	expect(goesTo("g__1")).toHaveTextContent("Not imported");
	expect(goesTo("G 1")).toHaveTextContent("G 1");
});

test("a Discard the draft refused never imports, though a later draft write lands", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));
	const restore = refuseIndexedDbWrites();
	await user.click(guard.getByRole("button", { name: "Discard edits" }));
	await guard.findByText(
		"The edits were not discarded. Try again once the draft is up to date.",
	);
	restore();
	await user.click(guard.getByRole("button", { name: "Cancel" }));
	await user.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

	// Act
	await user.dblClick(
		within(screen.getByRole("grid", { name: "Values" })).getByTestId(
			gridTestId.cell("1", "c:G3"),
		),
	);
	const input = await screen.findByRole("textbox", {
		name: "p_max_pu of G3 at 2019-01-07 01:00",
	});
	await user.clear(input);
	await user.type(input, "0.2{Enter}");

	// Assert
	expect((await stored())?.series).toEqual({
		generators: {
			p_max_pu: { G2: { "0": "0.9" }, G3: { "1": "0.2" } },
		},
	});
	expect(patches).toEqual([]);
});

test("a save that renames a component the import writes to imports nothing, and says why", async () => {
	// Arrange
	const patches = capturePatches();
	server.use(
		getEditComponentsWithFormDataMockHandler({
			version_id: "v8",
			components: [],
			warnings: [],
			removed: [],
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G2",
				patch: { name: "G2 old" },
				before: { name: "G2" },
			},
		],
		series: { generators: { p_max_pu: { G3: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));

	// Act
	await user.click(guard.getByRole("button", { name: "Save draft…" }));
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await user.click(save.getByRole("button", { name: /^Save v/ }));

	// Assert
	expect(
		await dialog.findByText(
			"The save renamed or removed components this import writes to. Check the columns, then import again.",
		),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("a save whose cascading delete takes a component the import writes to imports nothing, and says why", async () => {
	// Arrange
	const patches = capturePatches();
	server.use(
		getEditComponentsWithFormDataMockHandler({
			version_id: "v8",
			components: [null],
			warnings: [],
			removed: [],
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "Z1",
				cascade: true,
				referrers: [{ type: "generators", name: "G2" }],
			},
		],
		series: { generators: { p_max_pu: { G3: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: /^Import \d series$/ }));
	const guard = within(await screen.findByRole("alertdialog"));

	// Act
	await user.click(guard.getByRole("button", { name: "Save draft…" }));
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await user.click(save.getByRole("button", { name: /^Save v/ }));

	// Assert
	expect(
		await dialog.findByText(
			"The save renamed or removed components this import writes to. Check the columns, then import again.",
		),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("Reload after a stale refusal matches the columns again on the new version, and Import is asked again", async () => {
	// Arrange
	const patches = capturePatches(() =>
		problem(412, "/problems/precondition-failed", "The version moved on."),
	);
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	await dialog.findByText("zonal changed since you opened it.");
	server.use(
		getListComponentsMockHandler({
			version_id: "v8",
			items: ["G1", "G2x", "G3", "G4"].map(generator),
			total: 4,
			limit: null,
			offset: 0,
		}),
		getGetNetworkMockHandler(({ request }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: new URL(request.url).searchParams.get("version") ?? "v8",
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			}),
		),
	);

	// Act
	await user.click(dialog.getByRole("button", { name: "Reload" }));

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("combobox", { name: "g2 goes to" }),
		).toHaveTextContent("Not imported"),
	);
	expect(patches).toHaveLength(1);

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 2 series" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(2));
	expect(patches[1]?.ifMatch).toBe('"v8"');
	expect(patches[1]?.body).toEqual({
		generators: { p_max_pu: { G3: [0.4, 0.5, 0.6], G1: [0.7, 0.8, 0.9] } },
	});
});

test("a stale refusal of an import sent on the version before leaves Import on for the columns matched on the new one", async () => {
	// Arrange
	let refuse = () => {};
	const held = new Promise<void>((resolve) => {
		refuse = resolve;
	});
	const patches = capturePatches(async () => {
		await held;
		return problem(
			412,
			"/problems/precondition-failed",
			"The version moved on.",
		);
	});
	const { user, dialog, queryClient } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	await waitFor(() => expect(patches).toHaveLength(1));
	rowsAt("v8", ["G1", "G2x", "G3", "G4"]);
	networkAt("v8", LABELS, "v8")();
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() =>
		expect(
			dialog.getByRole("combobox", { name: "g2 goes to" }),
		).toHaveTextContent("Not imported"),
	);

	// Act
	refuse();

	// Assert
	expect(
		await dialog.findByText(
			"The network moved to another version. Check the columns, then import again.",
		),
	).toBeVisible();
	expect(dialog.queryByText("zonal changed since you opened it.")).toBeNull();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 2 series" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(2));
	expect(patches[1]?.ifMatch).toBe('"v8"');
});

async function guardSaveDraft(...answers: ((() => Response) | undefined)[]) {
	const patches = capturePatches(...answers);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const opened = await choose();
	await opened.user.click(
		opened.dialog.getByRole("button", { name: "Import 3 series" }),
	);
	const guard = within(await screen.findByRole("alertdialog"));
	await opened.user.click(guard.getByRole("button", { name: "Save draft…" }));
	const element = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	return { ...opened, patches, save: within(element) };
}

test("a save that fails, then succeeds on a retry, imports on the version the retry wrote", async () => {
	// Arrange
	const { user, save, patches } = await guardSaveDraft(() =>
		problem(500, "/problems/internal", "The save failed."),
	);
	await user.click(save.getByRole("button", { name: /^Save v/ }));
	await waitFor(() => expect(patches).toHaveLength(1));
	await waitFor(() =>
		expect(save.getByRole("button", { name: /^Save v/ })).toBeEnabled(),
	);

	// Act
	await user.click(save.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(3));
	expect(patches[2]).toMatchObject({
		ifMatch: '"v9"',
		title: "Import p_max_pu for 3 generators",
	});
});

test("Keep editing in Save version imports nothing, says so, and leaves the dialog usable", async () => {
	// Arrange
	const { user, save, dialog, patches } = await guardSaveDraft();

	// Act
	await user.click(save.getByRole("button", { name: "Keep editing" }));

	// Assert
	expect(
		await dialog.findByText(
			"The draft was not saved, so nothing was imported.",
		),
	).toBeVisible();
	expect(patches).toEqual([]);
	expect(dialog.getByRole("button", { name: "Import 3 series" })).toBeEnabled();
});

test("a file dropped while Save version is open does not change what the import writes", async () => {
	// Arrange
	const { user, save, dialog } = await guardSaveDraft();

	// Act
	dropOnWindow([
		csv(
			[
				"timestep,G4",
				"2019-01-07 00:00,1",
				"2019-01-07 01:00,1",
				"2019-01-07 02:00,1",
			],
			"other.csv",
		),
	]);
	await user.click(save.getByRole("button", { name: "Keep editing" }));

	// Assert
	await dialog.findByText("The draft was not saved, so nothing was imported.");
	expect(dialog.getByText("winter.csv")).toBeVisible();
	expect(dialog.queryByText("other.csv")).toBeNull();
});

test("rows pasted into the dialog are read as its file", async () => {
	// Arrange
	const { user, element, dialog } = await openDialog();
	act(() => element.focus());

	// Act
	await user.paste(
		"timestep\tG1\n2019-01-07 00:00\t1\n2019-01-07 01:00\t2\n2019-01-07 02:00\t3",
	);

	// Assert
	expect(await dialog.findByText("clipboard.csv")).toBeVisible();
	expect(
		dialog.getByRole("combobox", { name: "G1 goes to" }),
	).toHaveTextContent("G1");
});

// The rows read at `version` from here on.
function rowsAt(version: string, names = ["G1", "G2", "G3", "G4"]) {
	const reads: string[] = [];
	server.use(
		getListComponentsMockHandler(() => {
			reads.push(version);
			return {
				version_id: version,
				items: names.map(generator),
				total: names.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	return reads;
}

// The network at `version` answers with `timesteps` once `release` is called; read
// without a version, it is at `current`.
function networkAt(version: string, timesteps: string[], current = "v7") {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === version) await held;
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: asked ?? current,
				status: "not_run",
				timesteps: asked === version ? timesteps : LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			});
		}),
	);
	return () => release();
}

test("after Reload, Import stays off until the new version's axis is read, then fits the file to that axis", async () => {
	// Arrange
	const patches = capturePatches(() =>
		problem(412, "/problems/precondition-failed", "The version moved on."),
	);
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	await dialog.findByText("zonal changed since you opened it.");
	const reads = rowsAt("v8");
	const release = networkAt("v8", [
		"2019-01-08 00:00",
		"2019-01-08 01:00",
		"2019-01-08 02:00",
	]);

	// Act
	await user.click(dialog.getByRole("button", { name: "Reload" }));
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	await act(async () => {});
	await user.click(dialog.getByRole("button", { name: /^Import \d/ }));

	// Assert
	expect(patches).toHaveLength(1);

	// Act
	release();

	// Assert
	expect(
		await dialog.findByText("hourly, 8 Jan 2019 to 8 Jan 2019 · 3 timesteps"),
	).toBeVisible();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(2));
	expect(patches[1]?.ifMatch).toBe('"v8"');
});

test("a new file keeps a stale refusal, and Import off, until Reload", async () => {
	// Arrange
	const patches = capturePatches(() =>
		problem(412, "/problems/precondition-failed", "The version moved on."),
	);
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	await dialog.findByText("zonal changed since you opened it.");

	// Act
	await user.upload(chooser(), csv(SHEET_LINES, "again.csv"));
	await dialog.findByText("again.csv");

	// Assert
	expect(dialog.getByText("zonal changed since you opened it.")).toBeVisible();
	expect(
		dialog.getByRole("button", { name: "Import 3 series" }),
	).toBeDisabled();
	expect(patches).toHaveLength(1);
});

test("a rename another tab adds while Save version is open stops the import after the save", async () => {
	// Arrange
	server.use(
		getEditComponentsWithFormDataMockHandler({
			version_id: "v8",
			components: [],
			warnings: [],
			removed: [],
		}),
	);
	const { user, save, patches } = await guardSaveDraft();

	// Act
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G3",
				patch: { name: "G3 old" },
				before: { name: "G3" },
			},
		],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
		stamp: "another tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await waitFor(() =>
		expect(screen.getAllByText(/G3 old/).length).toBeGreaterThan(0),
	);
	await user.click(save.getByRole("button", { name: /^Save v/ }));

	// Assert
	expect(
		await screen.findByText(
			"The save renamed or removed components this import writes to. Check the columns, then import again.",
		),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("closing Save version unsaved imports nothing, though another tab cleared the edits meanwhile", async () => {
	// Arrange
	const { user, save, dialog, patches } = await guardSaveDraft();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		stamp: "another tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await act(async () => draftsSettled());

	// Act
	const keep = save.queryByRole("button", { name: "Keep editing" });
	if (keep !== null) await user.click(keep);

	// Assert
	expect(
		await dialog.findByText(
			"The draft was not saved, so nothing was imported.",
		),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("an import refused after Save draft… keeps its refusal once the page reads the saved version", async () => {
	// Arrange
	const { user, save, dialog, patches } = await guardSaveDraft(undefined, () =>
		problem(422, "/problems/validation-error", "p_max_pu of G2 is bad."),
	);
	const reads = rowsAt("v8");

	// Act
	await user.click(save.getByRole("button", { name: /^Save v/ }));
	await dialog.findByText("p_max_pu of G2 is bad.");
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	await act(async () => {});

	// Assert
	expect(patches).toHaveLength(2);
	expect(dialog.getByText("p_max_pu of G2 is bad.")).toBeVisible();
});

// Save version's record of a save that landed on a base another tab re-applied the
// draft onto while it was open; staged, as that race needs a second tab's re-apply.
test("a save that lands on a newer base imports nothing, and asks for the columns to be checked", async () => {
	// Arrange
	const { save, patches } = await guardSaveDraft();
	expect(save.getByRole("button", { name: /^Save v/ })).toBeVisible();

	// Act
	act(() =>
		useSaveVersion.getState().settleSave(KEY, "v9", {
			sent: { baseVersion: "v8", moved: [] },
		}),
	);

	// Assert
	expect(
		await screen.findByText(
			"The network moved to another version. Check the columns, then import again.",
		),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("a new version known while the guard asks closes it, so Discard cannot send", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog, queryClient } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	await screen.findByRole("alertdialog");
	const reads = rowsAt("v8");
	networkAt("v8", LABELS);

	// Act
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));

	// Assert
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(patches).toEqual([]);
});

test("a Discard over edits another tab changed since the guard asked discards nothing, and says so", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {
			generators: { p_max_pu: { G2: { "0": "0.9", "1": "0.3" } } },
		},
		stamp: "another tab",
	});

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));
	await act(async () => draftsSettled());

	// Assert
	await waitFor(() =>
		expect(
			screen.getByText(
				"Another tab changed this draft, so your change was not stored.",
			),
		).toBeVisible(),
	);
	expect((await stored())?.series).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.9", "1": "0.3" } } },
	});
	expect(patches).toEqual([]);
});

test("a component named __proto__ is matched, counted as new and sent", async () => {
	// Arrange
	arrangePage(["G1", "__proto__"]);
	const patches = capturePatches();
	const sheet = csv([
		"timestep,__proto__",
		"2019-01-07 00:00,1",
		"2019-01-07 01:00,2",
		"2019-01-07 02:00,3",
	]);
	const { user, dialog } = await choose(sheet);

	// Act
	expect(result(dialog, "__proto__")).toHaveTextContent("New series");
	await user.click(dialog.getByRole("button", { name: "Import 1 series" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	const body = patches[0]?.body as {
		generators: { p_max_pu: Record<string, unknown> };
	};
	expect(Object.keys(body.generators.p_max_pu)).toEqual(["__proto__"]);
});

test("an edit another tab makes after the guard asked is not discarded with the ones it showed", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {
			generators: { p_max_pu: { G2: { "0": "0.9", "1": "0.3" } } },
		},
		stamp: "another tab",
	});
	const channel = new BroadcastChannel("conductor.drafts");
	channel.postMessage(KEY);
	channel.close();
	await act(async () => draftsSettled());

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByText(
				"Another tab changed these edits, so they were not discarded. Check them and try again.",
			),
		).toBeVisible(),
	);
	expect((await stored())?.series).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.9", "1": "0.3" } } },
	});
	expect(patches).toEqual([]);
});

test("a Discard over a whole series another tab changed from NaN to Infinity discards nothing, and says so", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { G2: new Float64Array([Number.NaN, 1, 1]) } },
		},
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: {
				p_max_pu: { G2: new Float64Array([Number.POSITIVE_INFINITY, 1, 1]) },
			},
		},
		stamp: "another tab",
	});

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByText(
				"Another tab changed this draft, so your change was not stored.",
			),
		).toBeVisible(),
	);
	expect(patches).toEqual([]);
});

test("a Discard that lands after the network moved to another version imports nothing, and says so", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog, queryClient } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));
	const release = holdIndexedDbWrites();
	await user.click(guard.getByRole("button", { name: "Discard edits" }));
	const reads: string[] = [];
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null) reads.push("current");
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: asked ?? "v8",
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			});
		}),
	);

	// Act
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	await act(async () => release());
	await act(async () => draftsSettled());

	// Assert
	expect(
		await dialog.findByText(
			"The edits were discarded, but the network moved to another version. Check the columns, then import again.",
		),
	).toBeVisible();
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(patches).toEqual([]);
});

test("once the version shown has no timesteps, Import a sheet is off", async () => {
	// Arrange
	const { user, element, queryClient } = await openDialog();
	await user.click(within(element).getByRole("button", { name: "Cancel" }));
	rowsAt("v8");
	const release = networkAt("v8", [], "v8");

	// Act
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() =>
		expect(screen.queryByRole("grid", { name: "Values" })).toBeNull(),
	);
	release();

	// Assert
	expect(await screen.findByRole("grid", { name: "Values" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Import a sheet" })).toBeDisabled();
});

test("a heading guarded against formulas is read once, so it names no other component", async () => {
	// Arrange
	arrangePage(["G1", "=G2"]);
	const sheet = csv([
		"timestep,''=G2",
		"2019-01-07 00:00,1",
		"2019-01-07 01:00,2",
		"2019-01-07 02:00,3",
	]);

	// Act
	const { dialog } = await choose(sheet);

	// Assert
	expect(
		dialog.getByRole("combobox", { name: "'=G2 goes to" }),
	).toHaveTextContent("Not imported");
});

test("a guarded heading over two header rows is read once, so it names no other component", async () => {
	// Arrange
	arrangePage(["G1", "=G2 wind"]);
	const sheet = csv([
		",''=G2",
		"timestep,wind",
		"2019-01-07 00:00,1",
		"2019-01-07 01:00,2",
		"2019-01-07 02:00,3",
	]);

	// Act
	const { dialog } = await choose(sheet);

	// Assert
	expect(
		dialog.getByRole("combobox", { name: "'=G2 wind goes to" }),
	).toHaveTextContent("Not imported");
});

test("a file read slowly is matched against the components of the version the page has moved to", async () => {
	// Arrange
	const { user, dialog, queryClient } = await openDialog();
	let answer = (_text: string) => {};
	const slow = new File(["x"], "slow.csv", { type: "text/csv" });
	slow.text = () =>
		new Promise<string>((resolve) => {
			answer = resolve;
		});
	await user.upload(chooser(), slow);
	const reads = rowsAt("v8", ["G1", "G2x", "G3", "G4"]);
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	await act(async () => {});

	// Act
	await act(async () => answer(SHEET_LINES.join("\n")));

	// Assert
	expect(
		await dialog.findByRole("combobox", { name: "g2 goes to" }),
	).toHaveTextContent("Not imported");
});

test("an edit another tab adds to another target while the guard asks is not overwritten", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(
		await screen.findByRole("alertdialog", {
			name: "Unsaved edits to 1 series this import replaces",
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {
			generators: { p_max_pu: { G2: { "0": "0.9" }, G3: { "1": "0.4" } } },
		},
		stamp: "another tab",
	});
	const channel = new BroadcastChannel("conductor.drafts");
	channel.postMessage(KEY);
	channel.close();
	await act(async () => draftsSettled());
	expect(
		guard.getByText(
			"1 cell of p_max_pu in G2 is in the draft. Writing a new version first would leave it out of date.",
		),
	).toBeVisible();

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByText(
				"Another tab changed these edits, so they were not discarded. Check them and try again.",
			),
		).toBeVisible(),
	);
	expect((await stored())?.series).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.9" }, G3: { "1": "0.4" } } },
	});
	expect(patches).toEqual([]);
});

test("a Discard pending while the page settles on a new version imports nothing, and says so", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog, element, queryClient } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));
	const release = holdIndexedDbWrites();
	await user.click(guard.getByRole("button", { name: "Discard edits" }));
	const reads = rowsAt("v8", ["G1x", "G2", "G3", "G4"]);
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: new URL(request.url).searchParams.get("version") ?? "v8",
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			}),
		),
	);

	// Act
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	await waitFor(() =>
		expect(
			within(element).getByRole("combobox", {
				name: "G1 goes to",
				hidden: true,
			}),
		).toHaveTextContent("Not imported"),
	);
	await act(async () => release());
	await act(async () => draftsSettled());

	// Assert
	expect(
		await dialog.findByText(
			"The edits were discarded, but the network moved to another version. Check the columns, then import again.",
		),
	).toBeVisible();
	expect(patches).toEqual([]);
});

test("Discard over a draft that deletes one target and edits another discards and imports", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "G1",
				cascade: false,
				referrers: [],
			},
		],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect((await stored())?.series).toEqual({});
});

test("a guard whose draft another tab cleared closes, and says so", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		stamp: "another tab",
	});
	const channel = new BroadcastChannel("conductor.drafts");
	channel.postMessage(KEY);
	channel.close();
	await act(async () => draftsSettled());

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	expect(
		await dialog.findByText(
			"Another tab changed these edits, so they were not discarded. Check them and try again.",
		),
	).toBeVisible();
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(patches).toEqual([]);
});

test("the page moving to another attribute while the guard asks leaves the import on its own", async () => {
	// Arrange
	const patches = capturePatches();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, router } = await openDialog();
	await user.upload(chooser(), SHEET);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	await dialog.findByRole("list", { name: "Columns" });
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));

	// Act
	await act(async () =>
		router.navigate({
			to: ".",
			search: { attribute: "marginal_cost" },
		}),
	);

	// Assert
	expect(
		guard.getByText(
			"1 cell of p_max_pu in G2 is in the draft. Writing a new version first would leave it out of date.",
		),
	).toBeVisible();

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toMatchObject({
		generators: { p_max_pu: expect.any(Object) },
	});
});

test("the page moving to another component type closes the import, so its columns are not written there", async () => {
	// Arrange
	const names = ["G1", "G2", "G3", "G4"];
	arrange({
		fields: { generators: FIELDS, loads: FIELDS },
		rows: { generators: names.map(generator), loads: names.map(generator) },
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		timesteps: LABELS,
	});
	const patches = capturePatches();
	const user = userEvent.setup({ applyAccept: false });
	// Loads is read first, so the page has its rows when Back returns to it.
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/loads/series?attribute=p_max_pu`,
	});
	await screen.findByRole("grid", { name: "Values" });
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components/$type/series",
			params: { project: "gb", name: "zonal", type: "generators" },
			search: { attribute: "p_max_pu" },
		}),
	);
	await waitFor(() =>
		expect(
			screen.getByRole("button", { name: "Import a sheet" }),
		).toBeEnabled(),
	);
	await user.click(screen.getByRole("button", { name: "Import a sheet" }));
	await user.upload(chooser(), SHEET);
	await screen.findByRole("list", { name: "Columns" });

	// Act
	await act(async () => router.history.back());
	await waitFor(() =>
		expect(router.state.location.pathname).toContain("/loads/"),
	);
	await act(async () => {});

	// Assert
	expect(screen.queryByRole("dialog", { name: "Import p_max_pu" })).toBeNull();
	expect(patches).toEqual([]);
});

test("an import refused as stale after its Discard says the edits were discarded, and offers Reload", async () => {
	// Arrange
	const patches = capturePatches(() =>
		problem(412, "/problems/precondition-failed", "The version moved on."),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	expect(
		await dialog.findByText(
			"The edits were discarded, but the network moved to another version. Check the columns, then import again.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Reload" })).toBeVisible();
	expect(patches).toHaveLength(1);
});

test("a heading that exactly names a component the draft creates is not matched to a saved one", async () => {
	// Arrange
	arrangePage(["G1", "north solar"]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "North_Solar",
				id: "north-1",
				body: { bus: "Z1" },
			},
		],
		series: {},
	});
	const sheet = csv([
		"timestep,North_Solar",
		"2019-01-07 00:00,1",
		"2019-01-07 01:00,2",
		"2019-01-07 02:00,3",
	]);

	// Act
	const { dialog } = await choose(sheet);

	// Assert
	expect(
		dialog.getByRole("combobox", { name: "North_Solar goes to" }),
	).toHaveTextContent("Not imported");
	expect(result(dialog, "North_Solar")).toHaveTextContent(
		"North_Solar is not saved yet",
	);
});

test("the column list scrolls in the app's scroll area", async () => {
	// Arrange / Act
	const { dialog } = await choose();

	// Assert
	expect(
		dialog
			.getByRole("list", { name: "Columns" })
			.closest('[data-slot="scroll-area"]'),
	).not.toBeNull();
});

test("a retry after Save draft… writes on the version the save wrote, though the page still shows the older one", async () => {
	// Arrange
	const { user, save, dialog, patches } = await guardSaveDraft(undefined, () =>
		problem(422, "/problems/validation-error", "p_max_pu of G2 is bad."),
	);
	await user.click(save.getByRole("button", { name: /^Save v/ }));
	await dialog.findByText("p_max_pu of G2 is bad.");

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(3));
	expect(patches[2]?.ifMatch).toBe('"v8"');
});

test("a retry after Save draft… over edits another tab made on the saved version waits for it, then asks first", async () => {
	// Arrange
	const { user, save, dialog, patches, queryClient } = await guardSaveDraft(
		undefined,
		() => problem(422, "/problems/validation-error", "p_max_pu of G2 is bad."),
	);
	await user.click(save.getByRole("button", { name: /^Save v/ }));
	await dialog.findByText("p_max_pu of G2 is bad.");
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v8",
		entries: [],
		series: { generators: { p_max_pu: { G3: { "0": "0.9" } } } },
		stamp: "another tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await waitFor(() =>
		expect(readDraftRecord("gb", "zonal")?.baseVersion).toBe("v8"),
	);

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	await act(async () => {});

	// Assert
	expect(patches).toHaveLength(2);
	expect(screen.queryByRole("alertdialog")).toBeNull();

	// Act
	rowsAt("v8");
	networkAt("v8", LABELS, "v8")();
	await act(async () => queryClient.invalidateQueries());

	// Assert
	const guard = within(await screen.findByRole("alertdialog"));
	expect(guard.getByText(/G3/)).toBeVisible();
	expect(patches).toHaveLength(2);
});

test("a column remapped after Save draft…'s import was refused waits for the saved version, then is matched again on it", async () => {
	// Arrange
	const { user, save, dialog, patches, queryClient } = await guardSaveDraft(
		undefined,
		() => problem(422, "/problems/validation-error", "p_max_pu of G2 is bad."),
	);
	await user.click(save.getByRole("button", { name: /^Save v/ }));
	await dialog.findByText("p_max_pu of G2 is bad.");

	// Act
	await user.click(dialog.getByRole("combobox", { name: "Hydro goes to" }));
	await user.click(await screen.findByRole("option", { name: "G4" }));

	// Assert
	expect(
		dialog.getByRole("button", { name: "Import 4 series" }),
	).toBeDisabled();

	// Act
	rowsAt("v8", ["G1", "G2x", "G3", "G4"]);
	networkAt("v8", LABELS, "v8")();
	await act(async () => queryClient.invalidateQueries());

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("combobox", { name: "Hydro goes to" }),
		).toHaveTextContent("Not imported"),
	);
	expect(
		dialog.getByRole("combobox", { name: "g2 goes to" }),
	).toHaveTextContent("Not imported");

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 2 series" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(3));
	expect(patches[2]?.ifMatch).toBe('"v8"');
	expect(patches[2]?.body).toEqual({
		generators: { p_max_pu: { G3: [0.4, 0.5, 0.6], G1: [0.7, 0.8, 0.9] } },
	});
});

test("an import the server finds already written at a newer version keeps the dialog open as stale", async () => {
	// Arrange
	server.use(
		getUpdateNetworkSeriesMockHandler({
			version_id: "v9",
			version_number: 5,
			title: "A version",
			created_at: "2026-11-27T09:30:00Z",
			created: false,
			changed: [],
			unchanged: [],
		}),
	);
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	expect(
		await dialog.findByText("zonal changed since you opened it."),
	).toBeVisible();
	expect(screen.queryByText(/^Nothing changed/)).toBeNull();
});

test("an import after Discard that the server finds already written at a newer version says the edits were discarded", async () => {
	// Arrange
	server.use(
		getUpdateNetworkSeriesMockHandler({
			version_id: "v9",
			version_number: 5,
			title: "A version",
			created_at: "2026-11-27T09:30:00Z",
			created: false,
			changed: [],
			unchanged: [],
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	const { user, dialog } = await choose();
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));
	const guard = within(await screen.findByRole("alertdialog"));

	// Act
	await user.click(guard.getByRole("button", { name: "Discard edits" }));

	// Assert
	expect(
		await dialog.findByText(
			"The edits were discarded, but the network moved to another version. Check the columns, then import again.",
		),
	).toBeVisible();
	expect(dialog.getByText("zonal changed since you opened it.")).toBeVisible();
});

test("an import that wrote a version sends version_saved with the series written, and series_edited with the cells", async () => {
	// Arrange
	const track = startUserpilot();
	capturePatches();
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	expect(
		await screen.findByText("Imported p_max_pu: 1 new, 2 replaced."),
	).toBeVisible();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(track.mock.calls).toEqual([
		[
			"version_saved",
			{
				components_added: 0,
				components_edited: 0,
				components_deleted: 0,
				component_types: 1,
				series_changed: 3,
				constraints: 0,
			},
		],
		[
			"series_edited",
			{
				via: "import_sheet",
				component_type: "generators",
				attribute: "p_max_pu",
				cells: 9,
			},
		],
	]);
});

test("an import the server refuses sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	capturePatches(() =>
		problem(422, "/problems/validation-error", "p_max_pu of G2 is bad."),
	);
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	expect(await dialog.findByText("p_max_pu of G2 is bad.")).toBeVisible();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(track).not.toHaveBeenCalled();
});

test("an import the server finds unchanged sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getUpdateNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			version_number: 3,
			title: "A version",
			created_at: "2026-11-27T09:30:00Z",
			created: false,
			changed: [],
			unchanged: [
				{ type: "generators", attribute: "p_max_pu", component: "G1" },
			],
		})),
	);
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Import p_max_pu" }),
		).toBeNull(),
	);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(track).not.toHaveBeenCalled();
});

test("an import that changed only some of the series sent counts the ones changed", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getUpdateNetworkSeriesMockHandler(() => ({
			version_id: "v8",
			version_number: 4,
			title: "A version",
			created_at: "2026-11-27T09:30:00Z",
			created: true,
			changed: [
				{ type: "generators", attribute: "p_max_pu", component: "G1" },
				{ type: "loads", attribute: "p_set", component: "L1" },
			],
			unchanged: [
				{ type: "generators", attribute: "p_max_pu", component: "G2" },
				{ type: "generators", attribute: "p_max_pu", component: "G3" },
			],
		})),
	);
	const { user, dialog } = await choose();

	// Act
	await user.click(dialog.getByRole("button", { name: "Import 3 series" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Import p_max_pu" }),
		).toBeNull(),
	);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(track).toHaveBeenCalledTimes(2);
	expect(track).toHaveBeenCalledWith(
		"version_saved",
		expect.objectContaining({ series_changed: 2, component_types: 2 }),
	);
	expect(track).toHaveBeenCalledWith("series_edited", {
		via: "import_sheet",
		component_type: "generators",
		attribute: "p_max_pu",
		cells: 3,
	});
});
