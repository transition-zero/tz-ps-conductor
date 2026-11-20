import { act } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { readDraftRecord } from "#/features/components/draft/store";
import { gridTestId } from "#/lib/data-grid/testing";
import { stubChartBox } from "#/test/canvas";
import { storeInIndexedDb } from "#/test/indexed-db";
import { renderComponentGrid } from "#/test/networks";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import {
	arrangeSeries,
	captureBatches,
	LABELS,
	openSheet,
	serveSeries,
	serveSeriesCsv,
	serveTypeSeries,
} from "#/test/series";
import { server } from "#/test/server";

const PROJECT = "Iberia 2035";
const NETWORK = "iberia-base";
const SERIES_PAGE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series?attribute=p_max_pu";

let restoreBox = () => {};
afterEach(() => {
	restoreBox();
	server.events.removeAllListeners("request:start");
});

function storeRecord(record: Record<string, unknown>) {
	storeInIndexedDb("conductor", "drafts", `${PROJECT}/${NETWORK}`, {
		baseVersion: "v-7",
		entries: [],
		series: {},
		...record,
	});
}

function storeCreated({
	body = { bus: "ES1" },
	series = {},
	values,
}: {
	body?: Record<string, unknown>;
	series?: unknown;
	values?: unknown;
} = {}) {
	storeRecord({
		entries: [{ op: "create", type: "generators", name: "ES1-new", body }],
		series,
		...(values === undefined ? {} : { values }),
	});
}

const NEW_VALUES = () => ({
	generators: { p_max_pu: { "ES1-new": new Float64Array([0.2, 0.4, 0.6]) } },
});

function writesSent() {
	const writes: string[] = [];
	server.events.on("request:start", ({ request }) => {
		if (request.method !== "GET") {
			writes.push(`${request.method} ${new URL(request.url).pathname}`);
		}
	});
	return writes;
}

function heldValues(component: string): number[] | undefined {
	const values = readDraftRecord(PROJECT, NETWORK)?.values?.generators
		?.p_max_pu?.[component];
	return values === undefined ? undefined : Array.from(values);
}

const draftBar = () => screen.findByRole("region", { name: "Draft" });

// Waits for the save to settle, so that its last write cannot land in the next test.
async function saveFromBar() {
	await userEvent.click(
		within(await draftBar()).getByRole("button", { name: "Save version…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Draft" })).toBeNull(),
	);
}

async function chooseCsv(dialog: ReturnType<typeof within>, text: string) {
	await userEvent.upload(
		dialog.getByLabelText("File", { selector: "input" }),
		new File([text], "profile.csv", { type: "text/csv" }),
	);
	await act(async () => {});
}

test("Add series on a component the draft creates opens its series sheet", async () => {
	// Arrange
	arrangeSeries();
	storeCreated();

	// Act
	const sheet = await openSheet("Add series for p_max_pu of ES1-new");

	// Assert
	expect(
		screen.getByRole("dialog", { name: "ES1-new · p_max_pu" }),
	).toBeInTheDocument();
	expect(sheet.getByText("No series held.")).toBeInTheDocument();
	expect(sheet.getByRole("button", { name: "Load from CSV" })).toBeEnabled();
});

test("Load from CSV on a component the draft creates puts the whole series in the draft and writes nothing", async () => {
	// Arrange
	restoreBox = stubChartBox(600, 160);
	arrangeSeries();
	storeCreated();
	const writes = writesSent();
	const sheet = await openSheet("Add series for p_max_pu of ES1-new");
	await userEvent.click(sheet.getByRole("button", { name: "Load from CSV" }));
	const load = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for ES1-new" }),
	);
	await chooseCsv(load, "p_max_pu\n0.2\n0.4\n0.6\n");

	// Act
	await userEvent.click(
		await load.findByRole("button", { name: "Load 3 values" }),
	);

	// Assert
	await waitFor(() => expect(heldValues("ES1-new")).toEqual([0.2, 0.4, 0.6]));
	expect(writes).toEqual([]);
	expect(
		await screen.findByTestId(gridTestId.cell("1", "ES1-new")),
	).toHaveTextContent("0.4");
	await userEvent.click(sheet.getByRole("button", { name: "Done" }));
	expect(await draftBar()).toHaveTextContent("1 series changed");
});

test("Copy from another series on a component the draft creates puts the copy in the draft and writes nothing", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	storeCreated();
	const writes = writesSent();
	const sheet = await openSheet("Add series for p_max_pu of ES1-new");
	await userEvent.click(
		sheet.getByRole("button", { name: "Copy from another series" }),
	);
	const copy = within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);
	expect(copy.queryByLabelText("Version title")).toBeNull();
	const into = copy.getByRole("button", { name: "Copy into the draft" });
	await waitFor(() => expect(into).toBeEnabled());

	// Act
	await userEvent.click(into);

	// Assert
	await waitFor(() => expect(heldValues("ES1-new")).toEqual([0.5, 0.6, 0.7]));
	expect(writes).toEqual([]);
});

test("a created component's series is saved with it in one multipart batch", async () => {
	// Arrange
	arrangeSeries();
	storeCreated({ values: NEW_VALUES() });
	const batches = captureBatches();
	await renderComponentGrid();

	// Act
	await saveFromBar();

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]).toMatchObject({
		ifMatch: '"v-7"',
		form: true,
		series: { generators: { p_max_pu: { "ES1-new": [0.2, 0.4, 0.6] } } },
	});
});

test("a cell typed on a created component is saved over the create's static value", async () => {
	// Arrange
	arrangeSeries();
	storeCreated({
		body: { bus: "ES1", p_max_pu: 0.4 },
		series: { generators: { p_max_pu: { "ES1-new": { 1: "0.9" } } } },
	});
	const batches = captureBatches();
	await renderComponentGrid();

	// Act
	await saveFromBar();

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.series).toEqual({
		generators: { p_max_pu: { "ES1-new": [0.4, 0.9, 0.4] } },
	});
});

test("a rename in the draft carries a created component's series to the new name", async () => {
	// Arrange
	arrangeSeries();
	storeCreated({ values: NEW_VALUES() });
	const batches = captureBatches();
	await renderComponentGrid();
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("ES1-new", "name")),
	);
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "ES1-big{Enter}");

	// Act
	await saveFromBar();

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]).toMatchObject({
		batch: {
			operations: [{ op: "create", type: "generators", name: "ES1-big" }],
		},
		series: { generators: { p_max_pu: { "ES1-big": [0.2, 0.4, 0.6] } } },
	});
});

const CCGT_SERIES = {
	generators: { p_max_pu: { "ES1-ccgt": { 1: "0.5" } } },
};

const DELETED_CCGT = {
	entries: [
		{
			op: "delete",
			type: "generators",
			name: "ES1-ccgt",
			cascade: false,
			referrers: [],
		},
	],
	series: CCGT_SERIES,
};

test("a deleted component's series edit is left out of the bar and the save", async () => {
	// Arrange
	arrangeSeries();
	storeRecord(DELETED_CCGT);
	const batches = captureBatches();

	// Act
	await renderComponentGrid();

	// Assert
	expect(await draftBar()).toHaveTextContent("1 unsaved change");
	expect(await draftBar()).not.toHaveTextContent("series changed");

	// Act
	await saveFromBar();

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]).toMatchObject({
		form: false,
		batch: { operations: [{ op: "delete", name: "ES1-ccgt" }] },
	});
});

test("Restore of a deleted component brings its series edit back", async () => {
	// Arrange
	arrangeSeries();
	storeRecord(DELETED_CCGT);
	await renderComponentGrid();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore ES1-ccgt" }),
	);

	// Assert
	await waitFor(async () =>
		expect(await draftBar()).toHaveTextContent("DRAFT1 series changed"),
	);
	expect(readDraftRecord(PROJECT, NETWORK)?.series).toEqual(CCGT_SERIES);
});

test("the series page lists a component the draft creates, and its Add series loads into the draft", async () => {
	// Arrange
	restoreBox = stubChartBox(600, 160);
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	storeCreated();
	const writes = writesSent();
	await renderWithRouter({ initialLocation: SERIES_PAGE });
	expect(
		await screen.findByRole("columnheader", { name: /ES1-new.*1, no series/ }),
	).toBeInTheDocument();
	await userEvent.click(
		screen.getByRole("button", { name: "Add series for p_max_pu of ES1-new" }),
	);
	const load = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for ES1-new" }),
	);
	await chooseCsv(load, "p_max_pu\n0.2\n0.4\n0.6\n");

	// Act
	await userEvent.click(
		await load.findByRole("button", { name: "Load 3 values" }),
	);

	// Assert
	await waitFor(() => expect(heldValues("ES1-new")).toEqual([0.2, 0.4, 0.6]));
	expect(writes).toEqual([]);
	expect(
		await screen.findByTestId(gridTestId.cell("1", "ES1-new")),
	).toHaveTextContent("0.4");
});

test("Import a sheet says a column naming a component the draft creates has nothing saved to write to", async () => {
	// Arrange
	restoreBox = stubChartBox(600, 40);
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	storeCreated();
	await renderWithRouter({ initialLocation: SERIES_PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Import a sheet" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);

	// Act
	await chooseCsv(
		dialog,
		[
			"timestep,ES1-solar,ES1-new",
			"2030-01-01T00:00,0.1,0.5",
			"2030-01-01T01:00,0.2,0.6",
			"2030-01-01T02:00,0.3,0.7",
		].join("\n"),
	);

	// Assert
	const columns = within(await dialog.findByRole("list", { name: "Columns" }));
	expect(
		within(columns.getByRole("listitem", { name: "ES1-new" })).getByText(
			"ES1-new is not saved yet",
		),
	).toBeInTheDocument();
});

test("With a series lists a component the draft creates that holds one", async () => {
	// Arrange
	restoreBox = stubChartBox(600, 160);
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	storeCreated({ values: NEW_VALUES() });

	// Act
	await renderWithRouter({ initialLocation: `${SERIES_PAGE}&series=with` });

	// Assert
	expect(
		await screen.findByRole("columnheader", { name: /ES1-new/ }),
	).toBeInTheDocument();
	expect(screen.getByRole("columnheader", { name: /ES1-solar/ })).toBeVisible();
	expect(
		screen.queryByRole("columnheader", { name: /ES1-ccgt/ }),
	).not.toBeInTheDocument();
});

test("Download CSV of a matched component the draft creates saves the draft, then asks for it under the name the save gave it", async () => {
	// Arrange
	restoreBox = stubChartBox(600, 160);
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	storeCreated({ values: NEW_VALUES() });
	captureBatches();
	const requests = serveSeriesCsv(() => "csv");
	await renderWithRouter({
		initialLocation: `${SERIES_PAGE}&name=ES1-new`,
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Download CSV of the 1 matched",
		}),
	);
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Save the draft before downloading",
		}),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() => expect(requests).toHaveLength(1));
	expect(requests[0]?.body).toMatchObject({
		components: ["ES1-new"],
		version: "v-9",
	});
});
