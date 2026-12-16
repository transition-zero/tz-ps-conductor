import type {
	ComponentBody,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkOutputSeriesMockHandler,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import axe from "axe-core";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { axisFingerprint } from "@/features/drafts/series-draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateDraft,
	updateSeries,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { withCells } from "@/features/series/cell-edits";
import { removeSeriesFromDraft } from "@/features/series/remove-series";
import { arrange, field, NETWORK } from "@/test/components";
import { cellOf, findCellOf } from "@/test/grid-rows";
import {
	holdIndexedDbWrites,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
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

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const GENERATORS = [
	generator("Z1 gas", { bus: "Z1", p_nom: 1600 }),
	generator("Z2 wind", { bus: "Z2", p_nom: 900 }),
];

const LABELS = ["2030-01-01 00:00", "2030-01-01 01:00", "2030-01-01 02:00"];
const KEY = draftKey("gb", "zonal");

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: LABELS,
	});
	server.use(
		getGetNetworkSeriesMockHandler(
			(): NetworkSeries => ({
				version_id: "v7",
				timesteps: LABELS,
				series: { generators: { p_max_pu: { "Z2 wind": [0.2, 0.4, 0.6] } } },
			}),
		),
	);
});

async function open(location = `${NETWORK}/components/generators`) {
	await renderWithRouter({ initialLocation: location });
	await findCellOf("Z1 gas", "name");
}

async function openPanel(location?: string) {
	const user = userEvent.setup();
	await open(location);
	await user.click(
		within(cellOf("Z2 wind", "p_max_pu")).getByRole("button", {
			name: /^Series · [\d,]+ steps$/,
		}),
	);
	const panel = await screen.findByRole("region", { name: "Z2 wind" });
	return { user, panel: within(panel) };
}

async function removeSeries() {
	const opened = await openPanel();
	await opened.panel.findByRole("grid");
	await opened.user.click(
		opened.panel.getByRole("button", { name: "Remove series" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Remove the p_max_pu series of Z2 wind?",
	});
	return { ...opened, dialog: within(dialog), element: dialog };
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| {
				seriesRemoved?: object;
				values?: Record<string, Record<string, Record<string, Float64Array>>>;
		  }
		| undefined;
}

const csv = (text: string, name = "wind.csv") =>
	new File([text], name, { type: "text/csv" });

function dragOver(files: File[]) {
	const dataTransfer = { files, types: ["Files"], dropEffect: "none" };
	fireEvent(
		document.body,
		createEvent.dragEnter(document.body, { dataTransfer }),
	);
	fireEvent(
		document.body,
		createEvent.dragOver(document.body, { dataTransfer }),
	);
	return dataTransfer;
}

function dropOnWindow(files: File[]) {
	const dataTransfer = dragOver(files);
	fireEvent(document.body, createEvent.drop(document.body, { dataTransfer }));
}

const FILE =
	"time,value\n2030-01-01 00:00,0\n2030-01-01 01:00,1\n2030-01-01 02:00,2";

test("Remove asks first, says the attribute is left unset, and Keep it changes nothing", async () => {
	// Arrange
	const { user, dialog } = await removeSeries();

	// Assert
	expect(
		dialog.getByText(
			"Goes into your draft. p_max_pu is left unset; Undo brings the series back.",
		),
	).toBeVisible();

	// Act
	await user.click(dialog.getByRole("button", { name: "Keep it" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect((await stored())?.seriesRemoved).toBeUndefined();
});

test("a .csv dropped over the open panel opens Load CSV with it, and the overlay names the series", async () => {
	// Arrange
	const { panel } = await openPanel();
	await panel.findByRole("grid");

	// Act
	const over = dragOver([csv(FILE)]);

	// Assert
	expect(
		await screen.findByText("Drop to load into Z2 wind · p_max_pu"),
	).toBeVisible();

	// Act
	fireEvent(
		document.body,
		createEvent.drop(document.body, { dataTransfer: over }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Load p_max_pu for Z2 wind",
	});
	expect(await within(dialog).findByText("wind.csv")).toBeVisible();
	expect(
		within(dialog).getByRole("button", { name: "Load into draft" }),
	).toBeEnabled();
	expect(screen.queryByRole("dialog", { name: /^Import/ })).toBeNull();
});

test("with the panel closed a dropped .csv still goes to the component import", async () => {
	// Arrange
	await open();

	// Act
	dropOnWindow([csv(FILE)]);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import generators" }),
	).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
});

test("an earlier version's panel registers no drop, so no overlay names a series", async () => {
	// Arrange
	const { panel } = await openPanel(
		`${NETWORK}/versions/v5/components/generators`,
	);
	await panel.findByRole("grid");

	// Act
	dragOver([csv(FILE)]);

	// Assert
	expect(screen.queryByText(/^Drop to load into/)).toBeNull();
});

test("several files dropped over the open panel go to the network drop, as before the panel took .csv", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	const { panel } = await openPanel();
	await panel.findByRole("grid");

	// Act
	dropOnWindow([new File(["x"], "a.nc"), new File(["x"], "b.nc")]);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(
		await dialog.findByRole("button", { name: "Import 2 networks" }),
	).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
});

const removals = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "series_removed");

test("a confirmed Remove sends series_removed", async () => {
	// Arrange
	const track = startUserpilot();
	const { user, dialog } = await removeSeries();

	// Act
	await user.click(dialog.getByRole("button", { name: "Remove series" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await waitFor(() =>
		expect(removals(track)).toEqual([["series_removed", { count: 1 }]]),
	);
});

test("a refused Remove says so in a toast", async () => {
	// Arrange
	const track = startUserpilot();
	const { user, dialog } = await removeSeries();
	refuseIndexedDbWrites();

	// Act
	await user.click(dialog.getByRole("button", { name: "Remove series" }));

	// Assert
	expect(
		await screen.findByText(
			"The series was not removed: it was not saved to your draft.",
		),
	).toBeVisible();
	expect(removals(track)).toEqual([]);
});

test("an output's panel offers no Remove and takes no drop", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p", {
					group: "operation",
					unit: "MW",
					rank: 2,
					pairedInput: null,
				}),
			],
		},
		rows: { generators: GENERATORS },
		outputs: {
			generators: {
				status: "succeeded",
				values: {},
				series: { "Z2 wind": { p: 3 } },
			},
		},
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
		columns: { generators: [...FIELDS.map((each) => each.name), "p"] },
	});
	server.use(
		getGetNetworkOutputSeriesMockHandler(
			(): NetworkSeries => ({
				version_id: "v7",
				timesteps: LABELS,
				series: { generators: { p: { "Z2 wind": [1, 2, 3] } } },
			}),
		),
	);
	const user = userEvent.setup();
	await open();
	await user.click(
		within(cellOf("Z2 wind", "p")).getByRole("button", { name: /^Series ·/ }),
	);
	const panel = within(await screen.findByRole("region", { name: "Z2 wind" }));
	await panel.findByRole("grid");

	// Act
	dragOver([csv(FILE)]);

	// Assert
	expect(panel.queryByRole("button", { name: "Remove series" })).toBeNull();
	expect(screen.queryByText(/^Drop to load into/)).toBeNull();
});

const OTHER = {
	type: "generators",
	attribute: "p_max_pu",
	component: "Z1 gas",
};
const editOther = (index: string) =>
	updateSeries("gb", "zonal", "v7", OTHER, (part, at) =>
		withCells(part, at, { [index]: "0.5" }, axisFingerprint(LABELS)),
	);

test("a refused Remove is dropped though another edit came after it", async () => {
	// Arrange
	const { user, dialog } = await removeSeries();
	const release = holdIndexedDbWrites();
	const recover = refuseIndexedDbWrites();
	await user.click(dialog.getByRole("button", { name: "Remove series" }));
	editOther("0");

	// Act
	release();
	await screen.findByText(
		"The series was not removed: it was not saved to your draft.",
	);
	recover();
	editOther("1");

	// Assert
	const record = await stored();
	expect(record?.seriesRemoved).toBeUndefined();
});

test("two quick clicks on Remove series ask once", async () => {
	// Arrange
	const { dialog } = await removeSeries();
	const release = holdIndexedDbWrites();
	const recover = refuseIndexedDbWrites();
	const remove = dialog.getByRole("button", { name: "Remove series" });

	// Act
	fireEvent.click(remove);
	fireEvent.click(remove);
	release();

	// Assert
	expect(
		await screen.findAllByText(
			"The series was not removed: it was not saved to your draft.",
		),
	).toHaveLength(1);
	recover();
});

test("an input field's panel closes when the draft deletes its saved component", async () => {
	// Arrange
	const { panel } = await openPanel();
	await panel.findByRole("grid");

	// Act
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				...draft.entries,
				{
					op: "delete",
					type: "generators",
					name: "Z2 wind",
					cascade: false,
					referrers: [],
				},
			],
		}));
	});

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull(),
	);
});

test("an input field's panel closes when an Undo takes its component's create back", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	act(() => {
		useDraftUndo.getState().undoable("gb", "zonal", () => {
			updateDraft("gb", "zonal", "v7", (draft) => ({
				...draft,
				entries: [
					...draft.entries,
					{
						op: "create",
						type: "generators",
						name: "Z9 new",
						id: "c1",
						body: { bus: "Z9", p_nom: 10 },
					},
				],
			}));
			return undefined;
		});
	});
	await findCellOf("Z9 new", "name");
	await user.click(
		within(cellOf("Z9 new", "p_max_pu")).getByRole("button", {
			name: "Add series for p_max_pu of Z9 new",
		}),
	);
	await screen.findByRole("region", { name: "Z9 new" });

	// Act
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z9 new" })).toBeNull(),
	);
});

test("a Remove bound to a create the draft no longer holds stores nothing and settles changed", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z9 new",
				id: "replacement",
				body: { bus: "Z9", p_nom: 10 },
			},
		],
		series: {},
	});
	await open();

	// Act
	const outcome = await removeSeriesFromDraft(
		"gb",
		"zonal",
		"v7",
		{ type: "generators", attribute: "p_max_pu", component: "Z9 new" },
		true,
		"original",
	);

	// Assert
	expect(outcome).toBe("changed");
	expect((await stored())?.seriesRemoved).toBeUndefined();
});

test("a deleted row's chip opens nothing, and its cells that are not numbers leave Save on", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "Z2 wind",
				cascade: false,
				referrers: [],
			},
		],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "x" } } } },
	});

	// Act
	await open();

	// Assert
	expect(
		within(cellOf("Z2 wind", "p_max_pu")).queryByRole("button", {
			name: /^Series ·/,
		}),
	).toBeNull();
	expect(screen.getByRole("button", { name: "Save version" })).toBeEnabled();
});

test("Remove is off for a draft on another time axis", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } } },
		seriesBaseVersion: "v7",
		seriesBaseAxis: axisFingerprint(["a", "b"]),
	});

	// Act
	const { panel } = await openPanel();
	await panel.findByRole("grid");

	// Assert
	expect(panel.getByRole("button", { name: "Remove series" })).toBeDisabled();
	expect(
		panel.getByText(
			"Changes are off: the draft rests on another version or time axis. Save or discard the draft first.",
		),
	).toBeVisible();
});

test("two .csv files dropped over the panel are told to come one at a time", async () => {
	// Arrange
	const { panel } = await openPanel();
	await panel.findByRole("grid");

	// Act
	dropOnWindow([csv(FILE, "a.csv"), csv(FILE, "b.csv")]);

	// Assert
	expect(
		await screen.findByText("Drop one .csv file at a time."),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Load p_max_pu for Z2 wind" }),
	).toBeNull();
});

test("an open Remove confirmation closes, with a note, when another tab moves the draft to another time axis", async () => {
	// Arrange
	const { dialog } = await removeSeries();
	expect(dialog.getByRole("button", { name: "Remove series" })).toBeEnabled();

	// Act
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "Z1 gas" },
			(part, at) =>
				withCells(part, at, { "0": "0.5" }, axisFingerprint(["a", "b"])),
		);
	});

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Remove the p_max_pu series of Z2 wind?",
			}),
		).toBeNull(),
	);
	expect(
		await screen.findByText(
			"The draft changed while the confirmation was open, so it was closed.",
		),
	).toBeVisible();
});

test("a Remove made on one axis, replayed over a draft recorded on another, stores nothing and settles changed", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } } },
		seriesBaseVersion: "v7",
		seriesBaseAxis: { count: 7, first: "a", last: "b" },
	});
	await open();

	// Act
	const outcome = await removeSeriesFromDraft(
		"gb",
		"zonal",
		"v7",
		{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
		true,
		null,
		axisFingerprint(LABELS),
	);

	// Assert
	expect(outcome).toBe("changed");
	expect((await stored())?.seriesRemoved).toBeUndefined();
});

test("Remove on a saved series goes into the draft and closes the panel, and Undo brings the series back", async () => {
	// Arrange
	const { user, dialog } = await removeSeries();

	// Act
	await user.click(dialog.getByRole("button", { name: "Remove series" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull(),
	);
	expect((await stored())?.seriesRemoved).toEqual({
		generators: { p_max_pu: { "Z2 wind": true } },
	});

	// Act
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);

	// Assert
	expect(
		await within(cellOf("Z2 wind", "p_max_pu")).findByRole("button", {
			name: /^Series ·/,
		}),
	).toBeVisible();
});

test("Remove on a series only the draft holds leaves no marker, since the saved version has none to unset", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { "Z1 gas": new Float64Array([0.5, 0.5, 0.5]) } },
		},
	});
	const user = userEvent.setup();
	await open();
	await user.click(
		within(cellOf("Z1 gas", "p_max_pu")).getByRole("button", {
			name: /^Series ·/,
		}),
	);
	const panel = within(await screen.findByRole("region", { name: "Z1 gas" }));
	await panel.findByRole("grid");

	// Act
	await user.click(panel.getByRole("button", { name: "Remove series" }));
	await user.click(
		await screen.findByRole("button", { name: "Remove series" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull(),
	);
	expect((await stored())?.seriesRemoved).toBeUndefined();
});

test("removing a series only the draft holds over a saved value says the attribute goes back to it", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("Z1 gas", { bus: "Z1", p_nom: 1600 }),
				generator("Z3 solar", { bus: "Z3", p_nom: 300, p_max_pu: 0.8 }),
			],
		},
		timesteps: LABELS,
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: {
				p_max_pu: { "Z3 solar": new Float64Array([0.5, 0.5, 0.5]) },
			},
		},
	});
	const user = userEvent.setup();
	await open();
	await user.click(
		within(cellOf("Z3 solar", "p_max_pu")).getByRole("button", {
			name: /^Series ·/,
		}),
	);
	const panel = within(await screen.findByRole("region", { name: "Z3 solar" }));
	await panel.findByRole("grid");

	// Act
	await user.click(panel.getByRole("button", { name: "Remove series" }));

	// Assert
	expect(
		await screen.findByText(
			"Goes into your draft. p_max_pu goes back to 0.8; Undo brings the series back.",
		),
	).toBeVisible();
});

test("after Remove the grid cell shows the static value, not a series chip", async () => {
	// Arrange
	const { user, dialog } = await removeSeries();
	const cell = () => cellOf("Z2 wind", "p_max_pu");

	// Act
	await user.click(dialog.getByRole("button", { name: "Remove series" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(
		within(cell()).queryByRole("button", { name: /^Series ·/, hidden: true }),
	).toBeNull();
	expect(cell()).toHaveTextContent("1");
	expect(cell()).not.toHaveTextContent("Series");
});

test("the Remove confirmation has no accessibility violations", async () => {
	// Arrange
	const { element } = await removeSeries();

	// Act
	const asking = await axe.run(element);

	// Assert
	expect(asking.violations).toEqual([]);
});

test("opening the series panel reads no carriers", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				{
					...field("carrier", { value_type: "string", rank: 4 }),
					references: { component_types: ["Carrier"], required: false },
				} as unknown as FieldDescription,
			],
		},
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: LABELS,
	});
	const reads: string[] = [];
	const listen = ({ request }: { request: Request }) => {
		reads.push(request.url);
	};
	server.events.on("request:start", listen);
	onTestFinished(() => server.events.removeListener("request:start", listen));
	const { panel } = await openPanel();
	await panel.findByRole("grid");

	// Assert
	expect(reads.filter((url) => /carriers/.test(url))).toEqual([]);
});
