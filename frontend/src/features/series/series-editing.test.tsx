import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { axisFingerprint } from "@/features/drafts/series-draft";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { seriesQueryOptions } from "@/features/series/series-read";
import { arrange, field, NETWORK } from "@/test/components";
import { cellOf, findCellOf, queryCellOf } from "@/test/grid-rows";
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
import { wholeText } from "@/test/text";
import { startUserpilot } from "@/test/usage-events";
import { anotherTab } from "@/test/web-locks";

const KEY = draftKey("gb", "zonal");

const PROBLEMS = /^\d+ cells? (is not a number|are not numbers)$/;

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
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

const LABELS = ["2019-01-07 00:00", "2019-01-07 01:00", "2019-01-07 02:00"];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("Z1 gas", { bus: "Z1" }),
				generator("Z2 wind", { bus: "Z2" }),
			],
		},
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: LABELS,
	});
	server.use(
		getGetNetworkSeriesMockHandler(
			(): NetworkSeries => ({
				version_id: "v7",
				timesteps: LABELS,
				series: { generators: { p_max_pu: { "Z2 wind": [0.2, 0.4, 0.8] } } },
			}),
		),
	);
});

function storeCells(cells: Record<string, string>) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": cells } } },
	});
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { series?: unknown }
		| undefined;
}

const storedCells = async () => (await stored())?.series;

const cellsOf = (cells: Record<string, string>) => ({
	generators: { p_max_pu: { "Z2 wind": cells } },
});

async function openPanel() {
	const { values, panel } = await openPanelWithClient();
	return { values, panel };
}

async function openPanelWithClient() {
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await findCellOf("Z1 gas", "name");
	await userEvent.click(
		within(cellOf("Z2 wind", "p_max_pu")).getByRole("button", {
			name: /^Series · \d+ steps$/,
		}),
	);
	const panel = await screen.findByRole("region", { name: "Z2 wind" });
	const values = await within(panel).findByRole("grid", {
		name: "Values of p_max_pu",
	});
	await act(async () => draftsSettled());
	await within(values).findByTestId(gridTestId.cell("0", "value"));
	return { panel, values, queryClient };
}

function arrangeVersion(version: string, labels: string[]) {
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("Z1 gas", { bus: "Z1" }),
				generator("Z2 wind", { bus: "Z2" }),
			],
		},
		series: { generators: { p_max_pu: { "Z2 wind": labels.length } } },
		timesteps: labels,
		currentVersion: version,
	});
	const rows = [
		generator("Z1 gas", { bus: "Z1" }),
		generator("Z2 wind", { bus: "Z2" }),
	];
	server.use(
		getListComponentsMockHandler(() => ({
			version_id: version,
			items: rows,
			total: rows.length,
			limit: null,
			offset: 0,
		})),
		getGetNetworkSeriesIndexMockHandler(() => ({
			version_id: version,
			series: { generators: { p_max_pu: { "Z2 wind": labels.length } } },
		})),
		getGetNetworkSeriesMockHandler(
			(): NetworkSeries => ({
				version_id: version,
				timesteps: labels,
				series: {
					generators: {
						p_max_pu: { "Z2 wind": labels.map((_, index) => index / 10) },
					},
				},
			}),
		),
	);
}

const valueCell = (values: HTMLElement, step: number) =>
	within(values).getByTestId(gridTestId.cell(String(step), "value"));

const statistic = (panel: HTMLElement, term: string) =>
	within(panel).getByText(term, { selector: "dt" }).nextElementSibling
		?.textContent;

async function typeInto(
	user: ReturnType<typeof userEvent.setup>,
	values: HTMLElement,
	step: number,
	text: string,
) {
	await user.dblClick(valueCell(values, step));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu at ${LABELS[step]}`,
	});
	await user.clear(input);
	await user.type(input, `${text}{Enter}`);
}

async function selectSteps(
	user: ReturnType<typeof userEvent.setup>,
	values: HTMLElement,
	from: number,
	to: number,
) {
	await user.click(valueCell(values, from));
	await user.keyboard("{Shift>}");
	await user.click(valueCell(values, to));
	await user.keyboard("{/Shift}");
}

async function rangeMenu(
	user: ReturnType<typeof userEvent.setup>,
	values: HTMLElement,
	step: number,
) {
	await user.pointer({ keys: "[MouseRight]", target: valueCell(values, step) });
	return screen.findByRole("menu");
}

const undo = (user: ReturnType<typeof userEvent.setup>) =>
	user.click(screen.getByRole("button", { name: "Undo last edit" }));

test("a typed value lands in the draft, marked as an edit over the saved line", async () => {
	// Arrange
	const user = userEvent.setup();
	const { panel, values } = await openPanel();

	// Act
	await typeInto(user, values, 1, "0.5");

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.5" }));
	await waitFor(() => expect(valueCell(values, 1)).toHaveTextContent("0.5"));
	expect(
		within(valueCell(values, 1)).getByText("Edited in your draft"),
	).toBeInTheDocument();
	expect(
		within(valueCell(values, 0)).queryByText("Edited in your draft"),
	).toBeNull();
	expect(statistic(panel, "Mean")).toBe("0.5");
	expect(within(panel).getByText("Edited")).toBeInTheDocument();
	expect(within(panel).getByText("Saved")).toBeInTheDocument();
	expect((await axe.run(panel)).violations).toEqual([]);
});

test("one Undo takes back a typed value", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await typeInto(user, values, 1, "0.5");
	await waitFor(() => expect(valueCell(values, 1)).toHaveTextContent("0.5"));

	// Act
	await undo(user);

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() => expect(valueCell(values, 1)).toHaveTextContent("0.4"));
});

test("a paste writes down from the focused cell as one Undo step", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await typeInto(user, values, 0, "0.9");
	await user.click(valueCell(values, 1));

	// Act
	await user.paste("0.1\n0.2\n0.3");

	// Assert
	expect(await storedCells()).toEqual(
		cellsOf({ "0": "0.9", "1": "0.1", "2": "0.2" }),
	);

	// Act
	await undo(user);

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "0": "0.9" }));
	await waitFor(() => expect(valueCell(values, 2)).toHaveTextContent("0.8"));
});

const seriesEdits = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "series_edited");

test("cells typed one after another send one series_edited once editing stops", async () => {
	// Arrange
	const track = startUserpilot();
	const user = userEvent.setup();
	const { values } = await openPanel();

	// Act
	await typeInto(user, values, 1, "0.5");
	await typeInto(user, values, 2, "0.6");

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.5", "2": "0.6" }));
	await waitFor(() =>
		expect(seriesEdits(track)).toEqual([
			[
				"series_edited",
				{
					via: "cell",
					component_type: "generators",
					attribute: "p_max_pu",
					cells: 2,
				},
			],
		]),
	);
});

test("a paste sends series_edited as a paste, at once when the panel closes", async () => {
	// Arrange
	const track = startUserpilot();
	const user = userEvent.setup();
	const { values } = await openPanel();
	await user.click(valueCell(values, 1));
	await user.paste("0.1\n0.2\n0.3");
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.1", "2": "0.2" }));
	await act(async () => draftsSettled());

	// Act
	await user.click(screen.getByRole("button", { name: "Close" }));

	// Assert
	await waitFor(() =>
		expect(seriesEdits(track)).toEqual([
			[
				"series_edited",
				{
					via: "paste",
					component_type: "generators",
					attribute: "p_max_pu",
					cells: 2,
				},
			],
		]),
	);
});

test("Fill down writes the range's top value into the steps below it", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await selectSteps(user, values, 0, 2);

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.2", "2": "0.2" }));
	await waitFor(() => expect(valueCell(values, 2)).toHaveTextContent("0.2"));
});

test("the range menu offers Set selected cells, Fill down, Clear to the static value and Revert", async () => {
	// Arrange
	const user = userEvent.setup();
	storeCells({ "0": "0.5", "1": "0.6" });
	const { values } = await openPanel();
	await selectSteps(user, values, 0, 2);

	// Act
	const menu = await rangeMenu(user, values, 2);

	// Assert
	expect(
		within(menu)
			.getAllByRole("menuitem")
			.map((item) => item.firstChild?.textContent),
	).toEqual([
		"Copy",
		"Copy with headers",
		"Paste",
		"Set selected cells…",
		"Fill down",
		"Clear to the static value",
		"Revert 2 cells",
	]);
});

test("Set selected cells writes one value into every selected step", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await selectSteps(user, values, 0, 1);
	const menu = await rangeMenu(user, values, 1);

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	await user.type(
		within(dialog).getByRole("textbox", { name: "p_max_pu" }),
		"0.7",
	);
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "0": "0.7", "1": "0.7" }));
});

test("Set selected cells closed by another tab's Take over does not reopen once this tab takes the network back", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await selectSteps(user, values, 0, 1);
	const menu = await rangeMenu(user, values, 1);
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	await screen.findByRole("dialog", { name: "Set selected cells" });
	let release = () => {};
	await act(async () => {
		void anotherTab()
			.locks.request(
				"conductor.draft/gb/zonal",
				{ steal: true },
				() =>
					new Promise<void>((resolve) => {
						release = resolve;
					}),
			)
			.catch(() => undefined);
	});
	await screen.findByText("Editing in another tab");

	// Act
	await act(async () => release());
	await waitFor(() =>
		expect(screen.queryByText("Editing in another tab")).toBeNull(),
	);

	// Assert
	expect(
		screen.queryByRole("dialog", { name: "Set selected cells" }),
	).toBeNull();
});

test("Set selected cells refuses a step value that is not a number, and takes NaN", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await selectSteps(user, values, 0, 1);
	const menu = await rangeMenu(user, values, 1);
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	const box = within(dialog).getByRole("textbox", { name: "p_max_pu" });

	// Act
	await user.type(box, "abc");
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(within(dialog).getByRole("alert")).toHaveTextContent(
		"Enter a number.",
	);
	expect(dialog).toBeVisible();

	// Act
	await user.clear(box);
	await user.type(box, "NaN");
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "0": "NaN", "1": "NaN" }));
});

test("Clear sets the selected steps to the static value", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await selectSteps(user, values, 1, 2);

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "1": "1", "2": "1" }));
	await waitFor(() => expect(valueCell(values, 2)).toHaveTextContent("1"));
});

test("Revert puts back the saved values of the selected steps", async () => {
	// Arrange
	const user = userEvent.setup();
	storeCells({ "0": "0.5", "1": "0.6", "2": "0.7" });
	const { values } = await openPanel();
	await selectSteps(user, values, 0, 1);
	const menu = await rangeMenu(user, values, 1);

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 2 cells" }),
	);

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "2": "0.7" }));
	await waitFor(() => expect(valueCell(values, 0)).toHaveTextContent("0.2"));
	expect(valueCell(values, 1)).toHaveTextContent("0.4");
	expect(
		within(valueCell(values, 1)).queryByText("Edited in your draft"),
	).toBeNull();
});

test("a cell that is not a number turns red, is listed with Go to, and keeps Save off", async () => {
	// Arrange
	const user = userEvent.setup();
	const { panel, values } = await openPanel();

	// Act
	await typeInto(user, values, 2, "0.3o");

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "2": "0.3o" }));
	const bad = valueCell(values, 2);
	await waitFor(() => expect(bad).toHaveTextContent("0.3o"));
	expect(within(bad).getByText("Not a number")).toBeInTheDocument();
	const problem = within(panel).getByRole("status", { name: PROBLEMS });
	expect(problem).toHaveTextContent("1 cell is not a number");
	expect(problem).toHaveTextContent(
		"Z2 wind at 2019-01-07 02:00: “0.3o”. Save stays off until it is fixed.",
	);
	expect(screen.getByRole("button", { name: "Save version" })).toBeDisabled();
	expect(screen.getByRole("button", { name: "Save and solve" })).toBeDisabled();

	// Act
	await user.click(valueCell(values, 0));
	await user.click(within(problem).getByRole("button", { name: "Go to" }));

	// Assert
	await waitFor(() =>
		expect(document.activeElement).toBe(valueCell(values, 2)),
	);

	// Act
	await typeInto(user, values, 2, "0.3");

	// Assert
	await waitFor(() =>
		expect(within(panel).queryByRole("status", { name: PROBLEMS })).toBeNull(),
	);
	expect(screen.getByRole("button", { name: "Save version" })).toBeEnabled();
});

test("a cell that is not a number in another series is counted, and still keeps Save off", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "x" } } } },
	});

	// Act
	const { panel } = await openPanel();

	// Assert
	const problem = within(panel).getByRole("status", { name: PROBLEMS });
	expect(problem).toHaveTextContent("1 cell is not a number");
	expect(problem).toHaveTextContent(
		"1 cell in other series of the draft. Save stays off until it is fixed.",
	);
	expect(within(problem).queryByRole("button", { name: "Go to" })).toBeNull();
	expect(screen.getByRole("button", { name: "Save version" })).toBeDisabled();
});

test("Escape in a cell's editor leaves the panel open and the cell as it was", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await user.dblClick(valueCell(values, 0));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu at ${LABELS[0]}`,
	});
	await user.type(input, "9");

	// Act
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
	expect(screen.getByRole("region", { name: "Z2 wind" })).toBeInTheDocument();
	expect(await stored()).toBeUndefined();
});

test("a draft made on another version and axis shows the saved values, with no edits and no editor", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		entries: [],
		series: {
			generators: { p_max_pu: { "Z2 wind": { "0": "x", "1": "0.9" } } },
		},
	});

	// Act
	const { panel, values } = await openPanel();
	await user.dblClick(valueCell(values, 1));

	// Assert
	expect(valueCell(values, 1)).toHaveTextContent("0.4");
	expect(within(values).queryByText("Edited in your draft")).toBeNull();
	expect(within(panel).queryByRole("status", { name: PROBLEMS })).toBeNull();
	expect(screen.queryByRole("textbox", { name: /^p_max_pu at / })).toBeNull();
});

test("an edit begun on one version is written on that version, though a newer one is shown while it is open", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values, queryClient } = await openPanelWithClient();
	await user.dblClick(valueCell(values, 1));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu at ${LABELS[1]}`,
	});
	await user.clear(input);
	await user.type(input, "0.5");

	const newer = [...LABELS, "2019-01-07 03:00"];
	arrangeVersion("v8", newer);
	queryClient.setQueryData(
		seriesQueryOptions({
			project: "gb",
			network: "zonal",
			type: "generators",
			attribute: "p_max_pu",
			component: "Z2 wind",
			version: "v8",
			steps: newer.length,
		}).queryKey,
		{ version_id: "v8", timesteps: newer, values: [0, 0.5, 0.2, 0.3] },
	);
	await act(async () => queryClient.invalidateQueries());
	await screen.findByText(wholeText("p_max_pu · p.u. · 4 hourly steps"));

	// Act
	await user.keyboard("{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		baseVersion: "v7",
		series: cellsOf({ "1": "0.5" }),
	});
});

test("Revert of the only edited cell empties the draft, and one Undo brings it back", async () => {
	// Arrange
	const user = userEvent.setup();
	storeCells({ "1": "0.5" });
	const { values } = await openPanel();
	await user.click(valueCell(values, 1));
	const menu = await rangeMenu(user, values, 1);

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 1 cell" }),
	);
	expect(await stored()).toBeUndefined();
	await undo(user);

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.5" }));
});

test("Revert over a whole series the draft replaces puts back the saved values at the selected steps only", async () => {
	// Arrange
	const user = userEvent.setup();
	storeReplaced([0.5, 0.6, 0.7]);
	const { values } = await openPanel();
	await selectSteps(user, values, 0, 1);
	const menu = await rangeMenu(user, values, 1);

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 2 cells" }),
	);

	// Assert
	await waitFor(() => expect(valueCell(values, 0)).toHaveTextContent("0.2"));
	expect(valueCell(values, 1)).toHaveTextContent("0.4");
	expect(valueCell(values, 2)).toHaveTextContent("0.7");
	expect(within(values).queryByText("Edited in your draft")).toBeNull();
	const draft = (await stored()) as {
		series?: unknown;
		values?: { generators: { p_max_pu: Record<string, Float64Array> } };
	};
	expect(draft.series).toEqual({});
	expect(
		Array.from(draft.values?.generators.p_max_pu["Z2 wind"] ?? []),
	).toEqual([0.2, 0.4, 0.7]);
});

test("Revert of a typed cell over a whole series the draft replaces puts the saved value in the series, with no edit left", async () => {
	// Arrange
	const user = userEvent.setup();
	storeReplaced([0.5, 0.6, 0.7], { "0": "0.9" });
	const { values } = await openPanel();
	await user.click(valueCell(values, 0));
	const menu = await rangeMenu(user, values, 0);

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 1 cell" }),
	);

	// Assert
	await waitFor(() => expect(valueCell(values, 0)).toHaveTextContent("0.2"));
	expect(
		within(valueCell(values, 0)).queryByText("Edited in your draft"),
	).toBeNull();
	const draft = (await stored()) as {
		series?: unknown;
		values?: { generators: { p_max_pu: Record<string, Float64Array> } };
	};
	expect(draft.series).toEqual({});
	expect(
		Array.from(draft.values?.generators.p_max_pu["Z2 wind"] ?? []),
	).toEqual([0.2, 0.6, 0.7]);
});

test("a cell that is not a number on a component the draft deletes is not counted, as Save skips it", async () => {
	// Arrange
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
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "x" } } } },
	});

	// Act
	const { panel } = await openPanel();

	// Assert
	expect(within(panel).queryByRole("status", { name: PROBLEMS })).toBeNull();
	expect(screen.getByRole("button", { name: "Save version" })).toBeEnabled();
});

test("Ctrl+S does not open Save while a cell is not a number", async () => {
	// Arrange
	const user = userEvent.setup();
	storeCells({ "0": "x" });
	await openPanel();

	// Act
	await user.keyboard("{Control>}s{/Control}");

	// Assert
	await act(async () => draftsSettled());
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("Ctrl+S from an editor holding text that is not a number keeps Save closed", async () => {
	// Arrange
	const user = userEvent.setup();
	storeCells({ "0": "0.5" });
	const { values } = await openPanel();
	await user.dblClick(valueCell(values, 1));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu at ${LABELS[1]}`,
	});
	await user.clear(input);
	await user.type(input, "x");

	// Act
	await user.keyboard("{Control>}s{/Control}");

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "0": "0.5", "1": "x" }));
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

test("Ctrl+S from an editor fixing the last cell that is not a number opens Save", async () => {
	// Arrange
	const user = userEvent.setup();
	storeCells({ "1": "x" });
	const { values } = await openPanel();
	await user.dblClick(valueCell(values, 1));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu at ${LABELS[1]}`,
	});
	await user.clear(input);
	await user.type(input, "0.5");

	// Act
	await user.keyboard("{Control>}s{/Control}");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	).toBeInTheDocument();
});

test("a paste past the last step writes what fits, and says how many were left out", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await user.click(valueCell(values, 1));

	// Act
	await user.paste("0.1\n0.2\n0.3");

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.1", "2": "0.2" }));
	expect(
		await screen.findByText("1 pasted cell past the grid's edge left out."),
	).toBeVisible();
});

test("with no static value, Clear to the static value is off and Delete writes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: {
			generators: [
				FIELDS[0] as FieldDescription,
				{ ...(FIELDS[1] as FieldDescription), default: null },
			],
		},
		rows: {
			generators: [
				generator("Z1 gas", { bus: "Z1" }),
				generator("Z2 wind", { bus: "Z2" }),
			],
		},
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: LABELS,
	});
	const { values } = await openPanel();
	await user.click(valueCell(values, 1));

	// Act
	await user.keyboard("{Delete}");
	const menu = await rangeMenu(user, values, 1);

	// Assert
	expect(
		within(menu).getByRole("menuitem", { name: /^Clear to the static value/ }),
	).toHaveAttribute("aria-disabled", "true");
	expect(await stored()).toBeUndefined();
});

async function showNewerVersion(
	queryClient: Awaited<ReturnType<typeof openPanelWithClient>>["queryClient"],
	values: number[],
) {
	const newer = [...LABELS, "2019-01-07 03:00"];
	arrangeVersion("v8", newer);
	queryClient.setQueryData(
		seriesQueryOptions({
			project: "gb",
			network: "zonal",
			type: "generators",
			attribute: "p_max_pu",
			component: "Z2 wind",
			version: "v8",
			steps: newer.length,
		}).queryKey,
		{ version_id: "v8", timesteps: newer, values },
	);
	await act(async () => queryClient.invalidateQueries());
	await screen.findByText(wholeText("p_max_pu · p.u. · 4 hourly steps"));
}

test("an edit begun on one version writes nothing once the draft rests on a newer one", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values, queryClient } = await openPanelWithClient();
	await user.dblClick(valueCell(values, 1));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu at ${LABELS[1]}`,
	});
	await user.clear(input);
	await user.type(input, "0.5");
	await showNewerVersion(queryClient, [0, 0.1, 0.2, 0.3]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v8",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z9" },
				before: { bus: "Z1" },
			},
		],
		series: {},
		stamp: "another-tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await screen.findByRole("button", { name: "Discard" });

	// Act
	await user.keyboard("{Enter}");

	// Assert
	const draft = (await stored()) as { baseVersion?: string; series?: unknown };
	expect(draft.baseVersion).toBe("v8");
	expect(draft.series).toEqual({});
});

test("Set selected cells writes the steps it opened on, on the version it opened on", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values, queryClient } = await openPanelWithClient();
	await selectSteps(user, values, 0, 1);
	const menu = await rangeMenu(user, values, 1);
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	await showNewerVersion(queryClient, [0, 0.1, 0.2, 0.3]);

	// Act
	await user.type(
		within(dialog).getByRole("textbox", { name: "p_max_pu" }),
		"0.7",
	);
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		baseVersion: "v7",
		series: cellsOf({ "0": "0.7", "1": "0.7" }),
	});
});

test("a draft made on an earlier version with the same axis shows the saved values, with no editor", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		seriesBaseAxis: axisFingerprint(LABELS),
		entries: [],
		series: cellsOf({ "1": "0.9" }),
	});

	// Act
	const { values } = await openPanel();
	await user.dblClick(valueCell(values, 1));

	// Assert
	expect(valueCell(values, 1)).toHaveTextContent("0.4");
	expect(within(values).queryByText("Edited in your draft")).toBeNull();
	expect(screen.queryByRole("textbox", { name: /^p_max_pu at / })).toBeNull();
});

test("a draft on this version but another axis shows the saved values, with no editor", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		seriesBaseAxis: axisFingerprint(["a", "b", "c"]),
		entries: [],
		series: cellsOf({ "1": "0.9" }),
	});

	// Act
	const { values } = await openPanel();
	await user.dblClick(valueCell(values, 1));

	// Assert
	expect(valueCell(values, 1)).toHaveTextContent("0.4");
	expect(within(values).queryByText("Edited in your draft")).toBeNull();
	expect(screen.queryByRole("textbox", { name: /^p_max_pu at / })).toBeNull();
});

test("after Revert over a whole series the draft replaces, no Revert is left", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: {
				p_max_pu: { "Z2 wind": new Float64Array([0.5, 0.6, 0.7]) },
			},
		},
	});
	const { values } = await openPanel();
	await selectSteps(user, values, 0, 1);
	await user.click(
		within(await rangeMenu(user, values, 1)).getByRole("menuitem", {
			name: "Revert 2 cells",
		}),
	);
	await waitFor(() => expect(valueCell(values, 1)).toHaveTextContent("0.4"));
	await selectSteps(user, values, 0, 1);

	// Act
	const menu = await rangeMenu(user, values, 1);

	// Assert
	expect(within(menu).queryByRole("menuitem", { name: /^Revert/ })).toBeNull();
});

test("Ctrl+S on a draft that cannot be saved keeps the browser's Save page away", async () => {
	// Arrange
	storeCells({ "0": "x" });
	await openPanel();

	// Act
	const passed = fireEvent.keyDown(window, { key: "s", ctrlKey: true });

	// Assert
	expect(passed).toBe(false);
	expect(
		screen.queryByRole("dialog", { name: "Save a new version" }),
	).toBeNull();
});

function storeReplaced(values: number[], cells: Record<string, string> = {}) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: Object.keys(cells).length === 0 ? {} : cellsOf(cells),
		values: {
			generators: { p_max_pu: { "Z2 wind": new Float64Array(values) } },
		},
	});
}

test("typing the saved value over a whole series the draft replaces is an edit", async () => {
	// Arrange
	const user = userEvent.setup();
	storeReplaced([0.5, 0.6, 0.7]);
	const { values } = await openPanel();

	// Act
	await typeInto(user, values, 0, "0.2");

	// Assert
	await waitFor(() => expect(valueCell(values, 0)).toHaveTextContent("0.2"));
	expect(
		within(valueCell(values, 0)).getByText("Edited in your draft"),
	).toBeInTheDocument();
});

test("Revert takes out a typed cell where the draft's whole series already holds the saved value", async () => {
	// Arrange
	const user = userEvent.setup();
	storeReplaced([0.2, 0.6, 0.7], { "0": "0.9" });
	const { values } = await openPanel();
	await user.click(valueCell(values, 0));
	const menu = await rangeMenu(user, values, 0);

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 1 cell" }),
	);

	// Assert
	await waitFor(() => expect(valueCell(values, 0)).toHaveTextContent("0.2"));
	expect((await stored())?.series).toEqual({});
});

test("Revert is offered for a typed cell on a series only the draft holds", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "1": "0.9" } } } },
		values: {
			generators: {
				p_max_pu: { "Z1 gas": new Float64Array([0.5, 0.25, 0.75]) },
			},
		},
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await findCellOf("Z1 gas", "name");
	await userEvent.click(
		within(cellOf("Z1 gas", "p_max_pu")).getByRole("button", {
			name: /^Series · \d+ steps$/,
		}),
	);
	const panel = await screen.findByRole("region", { name: "Z1 gas" });
	const values = await within(panel).findByRole("grid", {
		name: "Values of p_max_pu",
	});
	await act(async () => draftsSettled());
	await within(values).findByTestId(gridTestId.cell("1", "value"));
	await user.click(valueCell(values, 1));

	// Act
	const menu = await rangeMenu(user, values, 1);
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 1 cell" }),
	);

	// Assert
	await waitFor(() => expect(valueCell(values, 1)).toHaveTextContent("0.25"));
});

test("an open range menu clears the steps of the version it opened on", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values, queryClient } = await openPanelWithClient();
	await selectSteps(user, values, 0, 1);
	const menu = await rangeMenu(user, values, 1);
	await showNewerVersion(queryClient, [0, 0.1, 0.2, 0.3]);

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: /^Clear to the static value/ }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		baseVersion: "v7",
		series: cellsOf({ "0": "1", "1": "1" }),
	});
});

test("an editor on a component the draft creates writes nothing once another tab takes the create away", async () => {
	// Arrange
	const user = userEvent.setup();
	const create = {
		op: "create",
		type: "generators",
		name: "Z3 new",
		id: "c1",
		body: { bus: "Z1" },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [create],
		series: { generators: { p_max_pu: { "Z3 new": { "0": "0.5" } } } },
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await findCellOf("Z3 new", "name");
	await userEvent.click(
		within(cellOf("Z3 new", "p_max_pu")).getByRole("button", {
			name: /^Series · \d+ steps$/,
		}),
	);
	const panel = await screen.findByRole("region", { name: "Z3 new" });
	const values = await within(panel).findByRole("grid", {
		name: "Values of p_max_pu",
	});
	await act(async () => draftsSettled());
	await user.dblClick(
		await within(values).findByTestId(gridTestId.cell("1", "value")),
	);
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu at ${LABELS[1]}`,
	});
	await user.type(input, "7");

	// Act
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z9" },
				before: { bus: "Z1" },
			},
		],
		series: {},
		stamp: "another-tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await waitFor(() => expect(queryCellOf("Z3 new", "name")).toBeNull());
	await user.keyboard("{Enter}");

	// Assert
	expect((await stored())?.series).toEqual({});
});

test("the problem list names the step as the app writes a timestep", async () => {
	// Arrange
	const user = userEvent.setup();
	const seconds = LABELS.map((label) => `${label}:00`);
	arrangeVersion("v7", seconds);
	const { values } = await openPanel();

	// Act
	await user.dblClick(valueCell(values, 2));
	const input = await screen.findByRole("textbox", { name: /^p_max_pu at / });
	await user.clear(input);
	await user.type(input, "x{Enter}");

	// Assert
	expect(
		await within(screen.getByRole("region", { name: "Z2 wind" })).findByRole(
			"status",
			{ name: PROBLEMS },
		),
	).toHaveTextContent("Z2 wind at 2019-01-07 02:00: “x”.");
});

test("a range of timesteps only offers no Paste, Fill down or Clear, which would write nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	const timestep = (step: number) =>
		within(values).getByTestId(gridTestId.cell(String(step), "timestep"));
	await user.click(timestep(0));
	await user.keyboard("{Shift>}");
	await user.click(timestep(1));
	await user.keyboard("{/Shift}");

	// Act
	await user.pointer({ keys: "[MouseRight]", target: timestep(1) });
	const menu = await screen.findByRole("menu");

	// Assert
	expect(
		within(menu).getByRole("menuitem", { name: /^Paste/ }),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		within(menu).getByRole("menuitem", { name: /^Fill down/ }),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		within(menu).getByRole("menuitem", { name: /^Clear to the static value/ }),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		within(menu).getByRole("menuitem", { name: /^Copy(?! with)/ }),
	).not.toHaveAttribute("aria-disabled", "true");
});

test("an editor open on a component another tab's draft deletes writes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	storeCells({ "0": "0.5" });
	const { values } = await openPanel();
	await user.dblClick(valueCell(values, 1));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu at ${LABELS[1]}`,
	});
	await user.type(input, "7");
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
		series: cellsOf({ "0": "0.5" }),
		stamp: "another-tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await screen.findByRole("button", { name: /^Discard/ });
	await act(async () => draftsSettled());

	// Act
	await user.keyboard("{Enter}");

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "0": "0.5" }));
});

test("Copy of a cell that is not a number takes the text it shows", async () => {
	// Arrange
	const user = userEvent.setup();
	storeCells({ "1": "0.3o" });
	const { values } = await openPanel();
	await selectSteps(user, values, 1, 2);
	const data: Record<string, string> = {};

	// Act
	fireEvent.copy(valueCell(values, 2), {
		clipboardData: {
			setData: (type: string, text: string) => {
				data[type] = text;
			},
		},
	});

	// Assert
	expect(data["text/plain"]).toBe("0.3o\n0.8");
});

test("an open Save dialog turns Save off once another tab writes a cell that is not a number", async () => {
	// Arrange
	const user = userEvent.setup();
	storeCells({ "0": "0.5" });
	await openPanel();
	await user.click(screen.getByRole("button", { name: "Save version" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	const save = dialog.getByRole("button", { name: /^Save/ });
	await user.type(dialog.getByRole("textbox", { name: /title/i }), "A title");
	expect(save).toBeEnabled();

	// Act
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: cellsOf({ "0": "x" }),
		stamp: "another-tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();

	// Assert
	await waitFor(() => expect(save).toBeDisabled());
});

test("Set selected cells writes a value the opening showed, once another tab changed it", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await user.click(valueCell(values, 1));
	const menu = await rangeMenu(user, values, 1);
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: cellsOf({ "1": "0.9" }),
		stamp: "another-tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await waitFor(() => expect(valueCell(values, 1)).toHaveTextContent("0.9"));

	// Act
	await user.type(
		within(dialog).getByRole("textbox", { name: "p_max_pu" }),
		"0.4",
	);
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.4" }));
});

function writeFromAnotherTab(record: object, announce = true) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		stamp: "another-tab",
		...record,
	});
	if (!announce) return;
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
}

async function openSetCells(
	user: ReturnType<typeof userEvent.setup>,
	values: HTMLElement,
	step: number,
) {
	await user.click(valueCell(values, step));
	const menu = await rangeMenu(user, values, step);
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	return screen.findByRole("dialog", { name: "Set selected cells" });
}

test("Set selected cells over another tab's change this tab has not yet heard of writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	const dialog = await openSetCells(user, values, 1);
	writeFromAnotherTab({ series: cellsOf({ "1": "0.9" }) }, false);

	// Act
	await user.type(
		within(dialog).getByRole("textbox", { name: "p_max_pu" }),
		"0.4",
	);
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.9" }));
});

test("Set selected cells writes a value the opening showed, once another tab changed the draft's whole series there", async () => {
	// Arrange
	const user = userEvent.setup();
	storeReplaced([0.5, 0.4, 0.7]);
	const { values } = await openPanel();
	const dialog = await openSetCells(user, values, 1);
	writeFromAnotherTab({
		series: {},
		values: {
			generators: {
				p_max_pu: { "Z2 wind": new Float64Array([0.5, 0.9, 0.7]) },
			},
		},
	});
	await waitFor(() => expect(valueCell(values, 1)).toHaveTextContent("0.9"));

	// Act
	await user.type(
		within(dialog).getByRole("textbox", { name: "p_max_pu" }),
		"0.4",
	);
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.4" }));
});

test("Revert opened before another tab changes the draft's whole series still puts back the saved value", async () => {
	// Arrange
	const user = userEvent.setup();
	storeReplaced([0.2, 0.6, 0.7], { "0": "0.9" });
	const { values } = await openPanel();
	await user.click(valueCell(values, 0));
	const menu = await rangeMenu(user, values, 0);
	writeFromAnotherTab({
		series: cellsOf({ "0": "0.9" }),
		values: {
			generators: {
				p_max_pu: { "Z2 wind": new Float64Array([0.5, 0.6, 0.7]) },
			},
		},
	});
	await act(async () => draftsSettled());

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 1 cell" }),
	);

	// Assert
	await waitFor(() => expect(valueCell(values, 0)).toHaveTextContent("0.2"));
	const draft = (await stored()) as {
		series?: unknown;
		values?: { generators: { p_max_pu: Record<string, Float64Array> } };
	};
	expect(draft.series).toEqual({});
	expect(
		Array.from(draft.values?.generators.p_max_pu["Z2 wind"] ?? []),
	).toEqual([0.2, 0.6, 0.7]);
});

test("a menu Paste that writes over another tab's change selects what it pasted", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await user.click(valueCell(values, 1));
	const menu = await rangeMenu(user, values, 1);
	writeFromAnotherTab({ series: cellsOf({ "1": "0.9" }) });
	await waitFor(() => expect(valueCell(values, 1)).toHaveTextContent("0.9"));
	await navigator.clipboard.writeText("0.4");

	// Act
	await user.click(within(menu).getByRole("menuitem", { name: /^Paste/ }));

	// Assert
	await waitFor(async () =>
		expect(await storedCells()).toEqual(cellsOf({ "1": "0.4" })),
	);
	await waitFor(() =>
		expect(valueCell(values, 1).classList.contains("data-grid-range")).toBe(
			true,
		),
	);
});

test("a Paste over another tab's unannounced change writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	const { values } = await openPanel();
	await user.click(valueCell(values, 1));
	writeFromAnotherTab({ series: cellsOf({ "1": "0.9" }) }, false);

	// Act
	await user.paste("0.4");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await storedCells()).toEqual(cellsOf({ "1": "0.9" }));
});
