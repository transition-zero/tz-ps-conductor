import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	draftsSettled,
	forgetLoadedDrafts,
	readSeriesDraft,
	writeDraft,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import { gridTestId } from "#/lib/data-grid/testing";
import { storeInIndexedDb } from "#/test/indexed-db";
import { renderComponentGrid } from "#/test/networks";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import {
	arrangeSeries,
	capturePatches,
	LABELS,
	openSheet,
	serveTypeSeries,
} from "#/test/series";
import { server } from "#/test/server";

const PROJECT = "Iberia 2035";
const NETWORK = "iberia-base";
const GRID =
	"/projects/Iberia%202035/networks/iberia-base/components/generators";
const SERIES_PAGE = `${GRID}/series?attribute=p_max_pu`;

function draftBar() {
	return screen.findByRole("region", { name: "Draft" });
}

async function saveFromBar() {
	await userEvent.click(
		within(await draftBar()).getByRole("button", { name: "Save version…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
}

test("a series draft shows in the one bar on the type grid page with its count", async () => {
	// Arrange
	arrangeSeries();
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});

	// Act
	await renderComponentGrid();

	// Assert
	const bar = within(await draftBar());
	expect(bar.getByText("1 series changed")).toBeInTheDocument();
	expect(bar.getByText(/Generator p_max_pu ×1/)).toBeInTheDocument();
	expect(screen.queryByRole("region", { name: "Series draft" })).toBeNull();
});

test("one bar shows the counts of the components and the series", async () => {
	// Arrange
	arrangeSeries();
	writeDraft(PROJECT, NETWORK, { baseVersion: "v-7", entries: [EDIT_P_NOM] });
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});

	// Act
	await renderComponentGrid();

	// Assert
	const bar = within(await draftBar());
	expect(
		bar.getByText("1 unsaved change · 1 series changed"),
	).toBeInTheDocument();
	expect(
		bar.getByText(/Generator ×1 · Generator p_max_pu ×1/),
	).toBeInTheDocument();
	expect(screen.getAllByRole("region", { name: /draft/i })).toHaveLength(1);
});

test("saving the series draft from the type grid page reads only the edited components", async () => {
	// Arrange
	arrangeSeries();
	const reads = serveTypeSeries({
		"ES1-solar": [0.1, 0.2, 0.3],
		"ES1-ccgt": [1, 1, 1],
	});
	const patches = capturePatches();
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});
	await renderComponentGrid();

	// Act
	await saveFromBar();

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(reads.map((read) => read.components)).toEqual([["ES1-solar"]]);
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.1, 0.5, 0.3] } },
	});
});

test("a series edited in the set view shows on the type grid page and saves as one PATCH", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3], "ES1-ccgt": [1, 1, 1] });
	const patches = capturePatches();
	const { router } = await renderWithRouter({ initialLocation: SERIES_PAGE });
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("1", "ES1-solar")),
	);
	const input = await screen.findByRole("textbox", {
		name: "ES1-solar at 2030-01-01T01:00",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "0.5{Enter}");
	await draftBar();

	// Act
	await router.navigate({ href: GRID });
	await screen.findByTestId(gridTestId.cell("ES1-solar", "p_max_pu"));
	await saveFromBar();

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.1, 0.5, 0.3] } },
	});
});

const UNSAVED = "bg-warning-accent/25";

const ccgtCell = () =>
	screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_max_pu"));

test("a series only the draft holds shows its chip and counts in the header before saving", async () => {
	// Arrange
	arrangeSeries();
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-ccgt": { 1: "0.5" } } } },
	});

	// Act
	await renderComponentGrid();

	// Assert
	const cell = await ccgtCell();
	await waitFor(() =>
		expect(
			within(cell).getByRole("button", {
				name: "Open the p_max_pu series of ES1-ccgt",
			}),
		).toHaveTextContent("Series · 3"),
	);
	expect(
		within(cell).queryByRole("button", {
			name: "Add series for p_max_pu of ES1-ccgt",
		}),
	).not.toBeInTheDocument();
	expect(
		within(
			await screen.findByTestId(gridTestId.headerCell("p_max_pu")),
		).getByText("2 series"),
	).toBeInTheDocument();
	expect(cell).toHaveClass(UNSAVED);
});

test("an edited series' chip is marked unsaved, and the mark clears once the draft is saved", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	capturePatches();
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});
	await renderComponentGrid();
	const cell = await screen.findByTestId(
		gridTestId.cell("ES1-solar", "p_max_pu"),
	);
	await waitFor(() => expect(cell).toHaveClass(UNSAVED));

	// Act
	await saveFromBar();

	// Assert
	await waitFor(() => expect(cell).not.toHaveClass(UNSAVED));
});

test("the mark clears when the draft is discarded", async () => {
	// Arrange
	arrangeSeries();
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});
	await renderComponentGrid();
	const cell = await screen.findByTestId(
		gridTestId.cell("ES1-solar", "p_max_pu"),
	);
	await waitFor(() => expect(cell).toHaveClass(UNSAVED));

	// Act
	await userEvent.click(
		within(await draftBar()).getByRole("button", { name: "Discard" }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() => expect(cell).not.toHaveClass(UNSAVED));
});

test("drawing the chips reads no series values", async () => {
	// Arrange
	arrangeSeries();
	const reads = serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-ccgt": { 1: "0.5" } } } },
	});

	// Act
	await renderComponentGrid();
	await waitFor(async () => expect(await ccgtCell()).toHaveClass(UNSAVED));

	// Assert
	expect(reads).toEqual([]);
});

function draftOnlyCcgt() {
	arrangeSeries();
	const reads: string[] = [];
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-ccgt",
			({ request }) => {
				reads.push(request.url);
				return problemResponse(404, "series-not-found", "No such series.");
			},
		),
	);
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-ccgt": { 1: "0.5" } } } },
	});
	return reads;
}

test("a series only the draft holds opens its draft cells in the sheet without reading a saved series", async () => {
	// Arrange
	const reads = draftOnlyCcgt();

	// Act
	const sheet = await openSheet("Open the p_max_pu series of ES1-ccgt");

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("1", "ES1-ccgt")),
	).toHaveTextContent("0.5");
	expect(sheet.queryByText("Could not read the series.")).toBeNull();
	expect(reads).toEqual([]);
});

test("Remove series on a series only the draft holds drops it from the draft without a DELETE", async () => {
	// Arrange
	draftOnlyCcgt();
	const deletes: string[] = [];
	server.use(
		http.delete(
			"*/projects/:project/networks/:name/series/*",
			({ request }) => {
				deletes.push(request.url);
				return HttpResponse.json({}, { status: 500 });
			},
		),
	);
	const sheet = await openSheet("Open the p_max_pu series of ES1-ccgt");
	await screen.findByTestId(gridTestId.cell("1", "ES1-ccgt"));

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Remove series" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
	expect(
		await within(await ccgtCell()).findByRole("button", {
			name: "Add series for p_max_pu of ES1-ccgt",
		}),
	).toBeInTheDocument();
	expect(deletes).toEqual([]);
});

const EDIT_P_NOM = {
	op: "update",
	type: "generators",
	name: "ES1-ccgt",
	patch: { p_nom: 450 },
	before: { p_nom: 400 },
} as const;

const componentBar = () => screen.findByRole("region", { name: "Draft" });

test("a draft with component and series edits survives a reload", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3], "ES1-ccgt": [1, 1, 1] });
	writeDraft(PROJECT, NETWORK, { baseVersion: "v-7", entries: [EDIT_P_NOM] });
	const { router, unmount } = await renderWithRouter({
		initialLocation: SERIES_PAGE,
	});
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("1", "ES1-solar")),
	);
	const input = await screen.findByRole("textbox", {
		name: "ES1-solar at 2030-01-01T01:00",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "0.5{Enter}");
	await draftBar();
	await router.navigate({ href: GRID });
	await screen.findByTestId(gridTestId.cell("ES1-solar", "p_max_pu"));

	// Act
	await draftsSettled();
	unmount();
	forgetLoadedDrafts();
	await renderComponentGrid();

	// Assert
	expect(await componentBar()).toHaveTextContent(
		"1 unsaved change · 1 series changed",
	);
});

test("an old pair of drafts on different bases shows the one draft stale", async () => {
	// Arrange
	arrangeSeries();
	localStorage.setItem(
		`composer.draft.${PROJECT}/${NETWORK}`,
		JSON.stringify({ baseVersion: "v-7", entries: [EDIT_P_NOM] }),
	);
	storeInIndexedDb("conductor", "series-drafts", `${PROJECT}/${NETWORK}`, {
		baseVersion: "v-6",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});

	// Act
	await renderComponentGrid();

	// Assert
	const bar = await componentBar();
	expect(within(bar).getByText("STALE")).toBeInTheDocument();
	expect(bar).toHaveTextContent(
		"Your 2 changes were drafted on an earlier version.",
	);
});

test("Undo of the first component edit keeps the series edits", async () => {
	// Arrange
	arrangeSeries();
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});
	await renderComponentGrid();
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_nom")),
	);
	const input = await screen.findByRole("textbox", { name: "P Nom" });
	await userEvent.clear(input);
	await userEvent.type(input, "450{Enter}");
	const bar = await componentBar();
	await waitFor(() =>
		expect(bar).toHaveTextContent("1 unsaved change · 1 series changed"),
	);

	// Act
	await userEvent.click(within(bar).getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(within(bar).getByText("1 series changed")).toBeInTheDocument(),
	);
});

async function editComponentCell(
	row: string,
	column: string,
	label: string,
	text: string,
) {
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell(row, column)),
	);
	const input = await screen.findByRole("textbox", { name: label });
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

async function editSeriesCell(row: string, component: string, text: string) {
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell(row, component)),
	);
	const input = await screen.findByRole("textbox", {
		name: `${component} at ${LABELS[Number(row)]}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

test("one Undo steps back through component and series edits in the order they were made", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3], "ES1-ccgt": [1, 1, 1] });
	const { router } = await renderWithRouter({ initialLocation: GRID });
	await editComponentCell("ES1-ccgt", "p_nom", "P Nom", "3450");
	await router.navigate({ href: SERIES_PAGE });
	await editSeriesCell("1", "ES1-solar", "0.5");
	const bar = within(await draftBar());
	await waitFor(() =>
		expect(
			bar.getByText("1 unsaved change · 1 series changed"),
		).toBeInTheDocument(),
	);

	// Act
	await userEvent.click(bar.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(bar.getByText("1 unsaved change")).toBeInTheDocument(),
	);
	expect(readSeriesDraft(PROJECT, NETWORK)?.draft).toBeUndefined();

	// Act
	await userEvent.click(bar.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Draft" })).toBeNull(),
	);
});

test("the series grid's Undo takes back a component edit made before it", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3], "ES1-ccgt": [1, 1, 1] });
	const { router } = await renderWithRouter({ initialLocation: GRID });
	await editComponentCell("ES1-ccgt", "p_nom", "P Nom", "3450");
	await router.navigate({ href: SERIES_PAGE });
	await screen.findByTestId(gridTestId.cell("1", "ES1-solar"));
	const tools = within(screen.getByRole("toolbar", { name: "Range tools" }));

	// Act
	await userEvent.click(tools.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Draft" })).toBeNull(),
	);
});

test("Undo of a reverted create brings back the series it dropped", async () => {
	// Arrange
	arrangeSeries();
	storeInIndexedDb("conductor", "drafts", `${PROJECT}/${NETWORK}`, {
		baseVersion: "v-7",
		entries: [
			EDIT_P_NOM,
			{
				op: "create",
				type: "generators",
				name: "ES2-wind",
				body: { bus: "ES1" },
			},
		],
		series: { generators: { p_max_pu: { "ES2-wind": { 0: "0.5" } } } },
	});
	await renderComponentGrid();
	await userEvent.click(
		await screen.findByRole("button", { name: "Delete ES2-wind" }),
	);
	await waitFor(() =>
		expect(readSeriesDraft(PROJECT, NETWORK)?.draft).toBeUndefined(),
	);

	// Act
	await userEvent.click(
		within(await draftBar()).getByRole("button", { name: "Undo" }),
	);

	// Assert
	await waitFor(() =>
		expect(readSeriesDraft(PROJECT, NETWORK)?.draft?.changes).toEqual({
			generators: { p_max_pu: { "ES2-wind": { 0: "0.5" } } },
		}),
	);
});
