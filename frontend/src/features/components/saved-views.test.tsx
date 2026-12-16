import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useSavedViews } from "@/features/components/use-saved-views";
import { arrange, CALLIOPE, field, NETWORK } from "@/test/components";
import {
	act,
	cleanup,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { startUserpilot } from "@/test/usage-events";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", default: 0, rank: 3 }),
	field("p_nom_extendable", {
		group: "capacity",
		value_type: "bool",
		default: false,
		rank: 4,
	}),
	field("p_nom_max", { group: "capacity" }),
	field("marginal_cost", {
		group: "costs",
		default: 0,
		rank: 5,
		series: "optional",
	}),
	field("efficiency", { group: "operation", default: 1 }),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
];

const generator = (name: string, body: Record<string, unknown> = {}) =>
	({
		component_type: "Generator",
		name,
		bus: "Z1",
		carrier: "gas",
		p_nom: 100,
		...body,
	}) as ComponentBody;

const ROWS = [
	generator("G1", { efficiency: 0.5 }),
	generator("G2", { marginal_cost: 60 }),
	generator("G3"),
];

const STORE = "conductor:column-views";
const CHOICE = "conductor.columns.pypsa/generators";

type Saved = Record<string, { name: string; columns: string[] }[]>;

const setStored = Storage.prototype.setItem;

// Another tab's write, which reaches this one through no storage event.
const otherTab = (views: Saved) =>
	setStored.call(
		localStorage,
		STORE,
		JSON.stringify({ state: { views }, version: 1 }),
	);

const NOT_SOLVED: ComponentOutputs = {
	status: "not_run",
	values: {},
	series: {},
};

afterEach(() => {
	vi.restoreAllMocks();
});

beforeEach(() => {
	localStorage.clear();
	// As another tab's clear, which also lets go of what this tab could not store.
	window.dispatchEvent(
		new StorageEvent("storage", { storageArea: localStorage, key: null }),
	);
	arrange({ fields: { generators: FIELDS }, rows: { generators: ROWS } });
});

function store(views: Saved) {
	localStorage.setItem(STORE, JSON.stringify({ state: { views }, version: 1 }));
	return useSavedViews.persist.rehydrate();
}

const stored = (): Saved =>
	JSON.parse(localStorage.getItem(STORE) ?? "{}").state.views;

async function open() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));
}

function leafColumns() {
	return screen
		.getAllByRole("columnheader")
		.map((header) => header.getAttribute("col-id") ?? "")
		.filter(
			(id) =>
				!id.startsWith("group:") && !id.includes("ag-Grid-SelectionColumn"),
		);
}

const viewButton = () => screen.getByRole("button", { name: /^Columns/ });

async function openColumns() {
	if (screen.queryByRole("dialog", { name: "Columns" }) === null)
		await userEvent.click(viewButton());
	return within(await screen.findByRole("dialog", { name: "Columns" }));
}

async function openMenu() {
	const columns = await openColumns();
	await userEvent.click(columns.getByRole("button", { name: /^View/ }));
	return within(await screen.findByRole("menu"));
}

const entries = (menu: Awaited<ReturnType<typeof openMenu>>) =>
	menu
		.getAllByRole("menuitemcheckbox")
		.map((item) => item.getAttribute("aria-label"));

async function pick(view: RegExp) {
	const menu = await openMenu();
	await userEvent.click(menu.getByRole("menuitemcheckbox", { name: view }));
}

async function saveDialog() {
	const columns = await openColumns();
	const save = columns.queryByRole("button", {
		name: "Save current columns as a view…",
	});
	if (save === null)
		await userEvent.click(
			columns.getByRole("checkbox", { name: "Show P nom max" }),
		);
	await userEvent.click(
		columns.getByRole("button", { name: "Save current columns as a view…" }),
	);
	return within(await screen.findByRole("dialog", { name: "Save view" }));
}

async function saveAs(name: string) {
	const dialog = await saveDialog();
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), name);
	await userEvent.click(dialog.getByRole("button", { name: "Save" }));
	return dialog;
}

async function fromRow(verb: "Rename" | "Delete", view: string) {
	const menu = await openMenu();
	await userEvent.click(
		menu.getByRole("menuitem", { name: `${verb} ${view}` }),
	);
}

async function typeRename(from: string, to: string) {
	await fromRow("Rename", from);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename view" }),
	);
	const input = dialog.getByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, to);
	return dialog;
}

async function renameTo(from: string, to: string) {
	const dialog = await typeRename(from, to);
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));
	return dialog;
}

function notifyOtherTab() {
	act(() => {
		window.dispatchEvent(
			new StorageEvent("storage", {
				storageArea: localStorage,
				key: STORE,
				newValue: localStorage.getItem(STORE),
			}),
		);
	});
}

test("Save view keeps the columns shown under a name, which the menu lists checked and the trigger names", async () => {
	// Arrange
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "p_nom", "efficiency"]));
	await open();

	// Act
	await saveAs("Mine");

	// Assert
	await waitFor(() =>
		expect(viewButton()).toHaveAccessibleName("Columns: Mine"),
	);
	await waitFor(() => expect(viewButton()).toHaveFocus());
	const menu = await openMenu();
	expect(
		menu.getByRole("menuitemcheckbox", { name: "Mine, 4 columns" }),
	).toHaveAttribute("aria-checked", "true");
	expect(menu.getByRole("group", { name: "Saved views" })).toBeVisible();
});

test("Save current columns as a view is offered only while the columns read Custom", async () => {
	// Arrange
	await open();
	const columns = await openColumns();
	const save = () =>
		columns.queryByRole("button", { name: "Save current columns as a view…" });
	expect(save()).toBeNull();

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show Carrier" }),
	);

	// Assert
	expect(save()).toBeVisible();
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show Carrier" }),
	);
	expect(save()).toBeNull();
});

test("Save view saves on Enter, and cannot save a blank name", async () => {
	// Arrange
	await open();
	const dialog = await saveDialog();
	const input = dialog.getByRole("textbox", { name: "Name" });

	// Act
	await userEvent.type(input, "   ");

	// Assert
	expect(input).toHaveFocus();
	expect(input).toHaveAttribute("maxlength", "80");
	expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
	await userEvent.type(input, " Mine {Enter}");
	await waitFor(() =>
		expect(stored()["pypsa:generators"]?.map(({ name }) => name)).toEqual([
			"Mine",
		]),
	);
});

test("the views saved here are read back from storage, as after a reload", async () => {
	// Arrange
	await open();
	await saveAs("Mine");
	await waitFor(() => expect(stored()["pypsa:generators"]).toHaveLength(1));
	cleanup();
	const kept = localStorage.getItem(STORE) ?? "";
	localStorage.removeItem(STORE);
	await useSavedViews.persist.rehydrate();
	localStorage.setItem(STORE, kept);
	localStorage.removeItem(CHOICE);

	// Act
	await useSavedViews.persist.rehydrate();
	await open();

	// Assert
	const menu = await openMenu();
	expect(
		menu.getByRole("menuitemcheckbox", { name: "Mine, 8 columns" }),
	).toBeVisible();
});

test("picking a saved view shows exactly its columns, and stores exactly them over a choice holding an output", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_opt", { group: "capacity", pairedInput: "p_nom" }),
			],
		},
		rows: { generators: ROWS },
		outputs: { generators: NOT_SOLVED },
	});
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "p_nom_opt"]));
	await store({
		"pypsa:generators": [
			{ name: "Costs", columns: ["bus", "marginal_cost", "efficiency"] },
		],
	});
	await open();

	// Act
	await pick(/^Costs/);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual([
			"name",
			"bus",
			"marginal_cost",
			"efficiency",
		]),
	);
	expect(viewButton()).toHaveAccessibleName("Columns: Costs");
	expect(JSON.parse(localStorage.getItem(CHOICE) ?? "[]").sort()).toEqual([
		"bus",
		"efficiency",
		"marginal_cost",
	]);
});

test("the menu lists saved views after the built-in views only those of the framework and type", async () => {
	// Arrange
	await store({
		"pypsa:buses": [{ name: "Of buses", columns: ["bus"] }],
		"calliope:generators": [{ name: "Of Calliope", columns: ["bus"] }],
		"pypsa:generators": [
			{ name: "Mine", columns: ["bus", "carrier"] },
			{ name: "Theirs", columns: ["bus", "p_nom"] },
		],
	});
	await open();

	// Act
	const menu = await openMenu();

	// Assert
	expect(entries(menu)).toEqual([
		"Default, 7 columns",
		"Essential, 6 columns",
		"Modified, 6 columns",
		"Mine, 3 columns",
		"Theirs, 3 columns",
	]);
});

test("a saved view with a built-in view's columns is checked beside it, and the trigger names the built-in view", async () => {
	// Arrange
	await store({
		"pypsa:generators": [
			{
				name: "Mine",
				columns: [
					"bus",
					"carrier",
					"p_nom",
					"p_nom_extendable",
					"marginal_cost",
				],
			},
		],
	});
	await open();

	// Act
	await pick(/^Mine/);

	// Assert
	await waitFor(() =>
		expect(viewButton()).toHaveAccessibleName("Columns: Essential"),
	);
	const menu = await openMenu();
	for (const name of ["Essential, 6 columns", "Mine, 6 columns"])
		expect(menu.getByRole("menuitemcheckbox", { name })).toHaveAttribute(
			"aria-checked",
			"true",
		);
});

test("a saved column the type no longer has is ignored", async () => {
	// Arrange
	await store({
		"pypsa:generators": [
			{ name: "Old", columns: ["bus", "carrier", "retired_field"] },
		],
	});
	await open();

	// Act
	await pick(/^Old, 3 columns$/);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual(["name", "bus", "carrier"]),
	);
	expect(viewButton()).toHaveAccessibleName("Columns: Old");
	expect(JSON.parse(localStorage.getItem(CHOICE) ?? "[]")).not.toContain(
		"retired_field",
	);
});

test("a saved member of a family the type has is kept though no row holds it, and one of a family it has not is dropped", async () => {
	// Arrange
	const family = (name: string) => ({
		name,
		base: name,
		input: true,
		pattern: `^${name}\\[[^\\[\\]]+\\](?![\\s\\S])`,
		members: "",
		references: null,
	});
	arrange({
		framework: "calliope",
		types: CALLIOPE,
		counts: { techs: 1 },
		fields: {
			techs: [
				field("base_tech", { value_type: "string", required: true, rank: 1 }),
				field("cost_flow_cap", { group: "costs", rank: 2 }),
			],
		},
		families: { techs: [family("cost_flow_cap")] },
		rows: {
			techs: [{ component_type: "Tech", name: "T1", base_tech: "supply" }],
		},
	});
	await store({
		"calliope:techs": [
			{
				name: "Costs",
				columns: [
					"base_tech",
					"cost_flow_cap[costs=monetary]",
					"cost_flow_out[costs=monetary]",
				],
			},
		],
	});
	await renderWithRouter({ initialLocation: `${NETWORK}/components/techs` });
	await screen.findByTestId(gridTestId.cell("T1", "name"));

	// Act
	await pick(/^Costs/);

	// Assert
	await waitFor(() =>
		expect(
			JSON.parse(
				localStorage.getItem("conductor.columns.calliope/techs") ?? "[]",
			),
		).toContain("cost_flow_cap[costs=monetary]"),
	);
	expect(
		JSON.parse(
			localStorage.getItem("conductor.columns.calliope/techs") ?? "[]",
		),
	).not.toContain("cost_flow_out[costs=monetary]");
});

test("a saved view none of whose columns the type has cannot be picked, and says why", async () => {
	// Arrange
	await store({
		"pypsa:generators": [{ name: "Gone view", columns: ["retired_field"] }],
	});
	await open();

	// Act
	const menu = await openMenu();

	// Assert
	const item = menu.getByRole("menuitemcheckbox", { name: "Gone view" });
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item).toHaveAccessibleDescription(
		"This type no longer has any of its columns.",
	);
});

test("on a version no solve wrote, a saved view of outputs cannot be picked, and says a solve shows them", async () => {
	// Arrange
	const notSolved: ComponentOutputs = {
		status: "not_run",
		values: {},
		series: {},
	};
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_opt", { group: "capacity", pairedInput: "p_nom" }),
			],
		},
		rows: { generators: ROWS },
		outputs: { generators: notSolved },
	});
	await store({
		"pypsa:generators": [{ name: "Built", columns: ["bus", "p_nom_opt"] }],
	});
	await open();

	// Act
	const menu = await openMenu();

	// Assert
	const item = menu.getByRole("menuitemcheckbox", { name: "Built" });
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item).toHaveAccessibleDescription("Solve the network to see results.");
});

test("a saved entry edited by hand into another shape, a blank name, or a name used before in any case, is left out", async () => {
	// Arrange
	await store({
		"pypsa:generators": [
			{ name: "Mine", columns: ["bus"] },
			{ name: 3 },
			{ name: "Bad", columns: "bus" },
			{ name: "  ", columns: ["bus"] },
			{ name: "MINE", columns: ["bus", "carrier"] },
		],
	} as unknown as Saved);
	await open();

	// Act
	const menu = await openMenu();

	// Assert
	expect(entries(menu)).toEqual([
		"Default, 7 columns",
		"Essential, 6 columns",
		"Modified, 6 columns",
		"Mine, 2 columns",
	]);
});

test("a name already used, in any case, asks before it replaces that view", async () => {
	// Arrange
	await store({
		"pypsa:generators": [
			{ name: "Mine", columns: ["bus"] },
			{ name: "Other", columns: ["bus", "carrier"] },
		],
	});
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "p_nom"]));
	await open();
	const dialog = await saveAs("MINE");
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"A view named Mine already exists.",
	);
	expect(stored()["pypsa:generators"]?.[0]?.columns).toEqual(["bus"]);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Replace" }));

	// Assert
	await waitFor(() =>
		expect(viewButton()).toHaveAccessibleName("Columns: MINE"),
	);
	expect(
		stored()["pypsa:generators"]?.map(({ name, columns }) => [
			name,
			[...columns].sort(),
		]),
	).toEqual([
		["MINE", ["bus", "p_nom"]],
		["Other", ["bus", "carrier"]],
	]);
});

test("Cancel on the question to replace a view keeps it as it was", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	const dialog = await saveAs("Mine");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save view" })).toBeNull(),
	);
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Mine", columns: ["bus"] },
	]);
});

test("Rename view renames a saved view in its place", async () => {
	// Arrange
	await store({
		"pypsa:generators": [
			{ name: "Mine", columns: ["bus"] },
			{ name: "Other", columns: ["bus", "carrier"] },
		],
	});
	await open();

	// Act
	await renameTo("Mine", "Capacity");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Rename view" })).toBeNull(),
	);
	await waitFor(() => expect(viewButton()).toHaveFocus());
	const menu = await openMenu();
	expect(entries(menu)).toEqual([
		"Default, 7 columns",
		"Essential, 6 columns",
		"Modified, 6 columns",
		"Capacity, 2 columns",
		"Other, 3 columns",
	]);
	expect(stored()["pypsa:generators"]?.map(({ name }) => name)).toEqual([
		"Capacity",
		"Other",
	]);
});

test("renaming onto another view's name asks before it replaces that view", async () => {
	// Arrange
	await store({
		"pypsa:generators": [
			{ name: "Mine", columns: ["bus"] },
			{ name: "Other", columns: ["bus", "carrier"] },
		],
	});
	await open();
	const dialog = await renameTo("Mine", "Other");
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"A view named Other already exists.",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Replace" }));

	// Assert
	await waitFor(() =>
		expect(stored()["pypsa:generators"]).toEqual([
			{ name: "Other", columns: ["bus"] },
		]),
	);
});

test("Delete view deletes a saved view, and Undo brings it back in its place", async () => {
	// Arrange
	await store({
		"pypsa:generators": [
			{ name: "A", columns: ["bus"] },
			{ name: "B", columns: ["bus", "carrier"] },
			{ name: "C", columns: ["bus", "p_nom"] },
		],
	});
	await open();
	await fromRow("Delete", "B");
	await screen.findByText("Deleted view B");
	expect(stored()["pypsa:generators"]?.map(({ name }) => name)).toEqual([
		"A",
		"C",
	]);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(stored()["pypsa:generators"]?.map(({ name }) => name)).toEqual([
		"A",
		"B",
		"C",
	]);
});

test("Undo of a delete after a view took its name says so, and keeps that view", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	await fromRow("Delete", "Mine");
	await screen.findByText("Deleted view Mine");
	await saveAs("Mine");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save view" })).toBeNull(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(
		await screen.findByText(
			"A view named Mine exists now, so Undo was not applied.",
		),
	).toBeVisible();
	expect(
		stored()["pypsa:generators"]?.map(({ columns }) => columns.length),
	).toEqual([7]);
});

test("a view saved in another tab is listed", async () => {
	// Arrange
	await open();
	localStorage.setItem(
		STORE,
		JSON.stringify({
			state: {
				views: { "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] },
			},
			version: 1,
		}),
	);

	// Act
	window.dispatchEvent(
		new StorageEvent("storage", {
			storageArea: localStorage,
			key: STORE,
			newValue: localStorage.getItem(STORE),
		}),
	);

	// Assert
	const menu = await openMenu();
	expect(
		menu.getByRole("menuitemcheckbox", { name: "Mine, 2 columns" }),
	).toBeVisible();
});

test("where the browser refuses the save, the view is kept for this visit and a warning says so", async () => {
	// Arrange
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "p_nom"]));
	await open();
	const setItem = Storage.prototype.setItem;
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
		this: Storage,
		key,
		value,
	) {
		if (key === STORE) throw new DOMException("Full", "QuotaExceededError");
		setItem.call(this, key, value);
	});

	// Act
	await saveAs("Mine");

	// Assert
	expect(
		await screen.findByText("This browser did not save the view."),
	).toBeVisible();
	await waitFor(() =>
		expect(viewButton()).toHaveAccessibleName("Columns: Mine"),
	);
});

test("where the browser refuses to read the views, a save is refused too and a warning says so", async () => {
	// Arrange
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "p_nom"]));
	await open();
	const getItem = Storage.prototype.getItem;
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
		this: Storage,
		key,
	) {
		if (key === STORE) throw new DOMException("Blocked", "SecurityError");
		return getItem.call(this, key);
	});
	const write = vi.spyOn(Storage.prototype, "setItem");

	// Act
	await saveAs("Mine");

	// Assert
	expect(
		await screen.findByText("This browser did not save the view."),
	).toBeVisible();
	expect(write.mock.calls.filter(([key]) => key === STORE)).toEqual([]);
});

test("in Full view Save view opens over it and saves, and Rename view opens over it", async () => {
	// Arrange
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "p_nom"]));
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const full = screen.getByRole("dialog", { name: "Generators, full view" });
	const openFullColumns = async () => {
		await userEvent.click(
			within(full).getByRole("button", { name: /^Columns/ }),
		);
		return within(await within(full).findByRole("dialog", { name: "Columns" }));
	};
	await userEvent.click(
		(await openFullColumns()).getByRole("button", {
			name: "Save current columns as a view…",
		}),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save view" }),
	);
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Mine");
	await userEvent.click(dialog.getByRole("button", { name: "Save" }));
	await waitFor(() =>
		expect(
			within(full).getByRole("button", { name: /^Columns/ }),
		).toHaveAccessibleName("Columns: Mine"),
	);
	await userEvent.click(
		(await openFullColumns()).getByRole("button", { name: /^View/ }),
	);

	// Act
	await userEvent.click(
		within(await within(full).findByRole("menu")).getByRole("menuitem", {
			name: "Rename Mine",
		}),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Rename view" }),
	).toBeVisible();
});

test("a view saved with Name only can be picked, and shows the required fields", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Bare", columns: [] }] });
	await open();

	// Act
	await pick(/^Bare, 2 columns$/);

	// Assert
	await waitFor(() => expect(leafColumns()).toEqual(["name", "bus"]));
	expect(viewButton()).toHaveAccessibleName("Columns: Bare");
});

test("Save view says the view is saved, politely", async () => {
	// Arrange
	await open();

	// Act
	await saveAs("Mine");

	// Assert
	const toast = await screen.findByRole("dialog", { name: "Saved view Mine" });
	expect(toast).toBeVisible();
	expect(toast.closest('[aria-live="polite"]')).not.toBeNull();
	expect(viewButton()).toHaveAccessibleName("Columns: Mine");
});

test("Save onto a name another tab took while the dialog was open asks before it replaces that view", async () => {
	// Arrange
	await open();
	const dialog = await saveDialog();
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Mine");
	otherTab({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save" }));

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"A view named Mine already exists.",
	);
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Mine", columns: ["bus"] },
	]);
});

test("Replace asks again where another tab changed that view after the question", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	const dialog = await saveAs("Mine");
	expect(dialog.getByRole("alert")).toBeVisible();
	otherTab({
		"pypsa:generators": [{ name: "Mine", columns: ["bus", "carrier"] }],
	});

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Replace" }));

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"A view named Mine already exists.",
	);
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Mine", columns: ["bus", "carrier"] },
	]);
	await userEvent.click(dialog.getByRole("button", { name: "Replace" }));
	await waitFor(() =>
		expect(stored()["pypsa:generators"]?.[0]?.columns).toHaveLength(7),
	);
});

test("Rename of a view another tab deleted renames nothing, keeps the view it named, and says so", async () => {
	// Arrange
	await store({
		"pypsa:generators": [
			{ name: "Mine", columns: ["bus"] },
			{ name: "Other", columns: ["bus", "carrier"] },
		],
	});
	await open();
	const dialog = await typeRename("Mine", "Other");
	otherTab({
		"pypsa:generators": [{ name: "Other", columns: ["bus", "carrier"] }],
	});

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));

	// Assert
	expect(
		await screen.findByText("Mine no longer exists, so it was not renamed."),
	).toBeVisible();
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Other", columns: ["bus", "carrier"] },
	]);
});

test("Rename of a view another tab renamed in case only renames nothing", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	const dialog = await typeRename("Mine", "Capacity");
	otherTab({ "pypsa:generators": [{ name: "mine", columns: ["bus"] }] });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));

	// Assert
	expect(
		await screen.findByText("Mine no longer exists, so it was not renamed."),
	).toBeVisible();
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "mine", columns: ["bus"] },
	]);
});

test("a save keeps the views another tab saved for another type", async () => {
	// Arrange
	await open();
	otherTab({ "pypsa:buses": [{ name: "Of buses", columns: ["x"] }] });

	// Act
	await saveAs("Mine");

	// Assert
	await waitFor(() =>
		expect(Object.keys(stored()).sort()).toEqual([
			"pypsa:buses",
			"pypsa:generators",
		]),
	);
});

test("after a refused save, a later save keeps another tab's views and the view the browser refused", async () => {
	// Arrange
	await open();
	const refuse = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation(function (this: Storage, key, value) {
			if (key === STORE) throw new DOMException("Full", "QuotaExceededError");
			setStored.call(this, key, value);
		});
	await saveAs("Refused");
	await screen.findByText("This browser did not save the view.");
	refuse.mockRestore();
	otherTab({ "pypsa:buses": [{ name: "Of buses", columns: ["x"] }] });
	await userEvent.click(
		(await openColumns()).getByRole("checkbox", { name: "Show Carrier" }),
	);

	// Act
	await saveAs("Mine");

	// Assert
	await waitFor(() =>
		expect(stored()["pypsa:generators"]?.map(({ name }) => name)).toEqual([
			"Refused",
			"Mine",
		]),
	);
	expect(stored()["pypsa:buses"]).toEqual([
		{ name: "Of buses", columns: ["x"] },
	]);
});

test("Undo of a delete after another tab took its name says so, and keeps that tab's view", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	await fromRow("Delete", "Mine");
	await screen.findByText("Deleted view Mine");
	otherTab({ "pypsa:generators": [{ name: "MINE", columns: ["carrier"] }] });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(
		await screen.findByText(
			"A view named Mine exists now, so Undo was not applied.",
		),
	).toBeVisible();
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "MINE", columns: ["carrier"] },
	]);
});

test("removing the saved views in another tab empties them here, and the next save brings none back", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Old", columns: ["bus"] }] });
	await open();

	// Act
	localStorage.removeItem(STORE);
	window.dispatchEvent(
		new StorageEvent("storage", { storageArea: localStorage, key: STORE }),
	);

	// Assert
	expect(
		(await openMenu()).queryByRole("menuitemcheckbox", { name: /^Old/ }),
	).toBeNull();
	await userEvent.keyboard("{Escape}");
	await saveAs("New");
	await waitFor(() =>
		expect(stored()["pypsa:generators"]?.map(({ name }) => name)).toEqual([
			"New",
		]),
	);
});

test("clearing storage in another tab empties the saved views here", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Old", columns: ["bus"] }] });
	await open();

	// Act
	localStorage.clear();
	window.dispatchEvent(
		new StorageEvent("storage", { storageArea: localStorage, key: null }),
	);

	// Assert
	expect(
		(await openMenu()).queryByRole("menuitemcheckbox", { name: /^Old/ }),
	).toBeNull();
});

test("in Full view the Undo of a delete sits inside it, and brings the view back", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const full = screen.getByRole("dialog", { name: "Generators, full view" });
	await userEvent.click(within(full).getByRole("button", { name: /^Columns/ }));
	const columns = within(
		await within(full).findByRole("dialog", { name: "Columns" }),
	);
	await userEvent.click(columns.getByRole("button", { name: /^View/ }));
	const menu = within(await within(full).findByRole("menu"));
	await userEvent.click(menu.getByRole("menuitem", { name: "Delete Mine" }));

	// Act
	await userEvent.click(
		await within(full).findByRole("button", { name: "Undo" }),
	);

	// Assert
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Mine", columns: ["bus"] },
	]);
});

test("Rename of a view another tab replaced with one of the same name renames nothing", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	const dialog = await typeRename("Mine", "Capacity");
	otherTab({
		"pypsa:generators": [{ name: "Mine", columns: ["bus", "carrier"] }],
	});

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));

	// Assert
	expect(
		await screen.findByText("Mine no longer exists, so it was not renamed."),
	).toBeVisible();
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Mine", columns: ["bus", "carrier"] },
	]);
});

test("picking a saved view stores its columns alone, though a required field shows beside them", async () => {
	// Arrange
	await store({
		"pypsa:generators": [{ name: "Carriers", columns: ["carrier"] }],
	});
	await open();

	// Act
	await pick(/^Carriers/);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual(["name", "bus", "carrier"]),
	);
	expect(JSON.parse(localStorage.getItem(CHOICE) ?? "[]")).toEqual(["carrier"]);
});

test("Undo puts a view back before the view that followed it, where another tab deleted the one before it", async () => {
	// Arrange
	await store({
		"pypsa:generators": [
			{ name: "A", columns: ["bus"] },
			{ name: "B", columns: ["bus", "carrier"] },
			{ name: "C", columns: ["bus", "p_nom"] },
		],
	});
	await open();
	await fromRow("Delete", "B");
	await screen.findByText("Deleted view B");
	otherTab({
		"pypsa:generators": [{ name: "C", columns: ["bus", "p_nom"] }],
	});

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(stored()["pypsa:generators"]?.map(({ name }) => name)).toEqual([
		"B",
		"C",
	]);
});

test("views stored by a newer version of the app are not shown, and a save neither overwrites them nor says it saved", async () => {
	// Arrange
	const newer = JSON.stringify({
		state: {
			views: { "pypsa:generators": [{ name: "Newer", columns: ["bus"] }] },
		},
		version: 2,
	});
	localStorage.setItem(STORE, newer);
	const errors = vi.spyOn(console, "error");
	await useSavedViews.persist.rehydrate();
	await open();
	expect(
		(await openMenu()).queryByRole("menuitemcheckbox", { name: /^Newer/ }),
	).toBeNull();
	await userEvent.keyboard("{Escape}");

	// Act
	await saveAs("Mine");

	// Assert
	expect(
		await screen.findByText("This browser did not save the view."),
	).toBeVisible();
	expect(screen.queryByText("Saved view Mine")).toBeNull();
	expect(localStorage.getItem(STORE)).toBe(newer);
	expect(errors).not.toHaveBeenCalled();
});

test("a name the View menu already uses, in any case, is refused", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await saveAs("essential");

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"essential is a name the View menu already uses.",
	);
	await userEvent.clear(dialog.getByRole("textbox", { name: "Name" }));
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Custom");
	await userEvent.click(dialog.getByRole("button", { name: "Save" }));
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"Custom is a name the View menu already uses.",
	);
	expect(localStorage.getItem(STORE)).toBeNull();
});

test("a delete the browser refuses to store offers no Undo", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
		this: Storage,
		key,
		value,
	) {
		if (key === STORE) throw new DOMException("Full", "QuotaExceededError");
		setStored.call(this, key, value);
	});

	// Act
	await fromRow("Delete", "Mine");

	// Assert
	expect(
		await screen.findByText("This browser did not save the view."),
	).toBeVisible();
	expect(screen.queryByText("Deleted view Mine")).toBeNull();
	expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("Delete of a view another tab replaced with other columns deletes nothing, and says so", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Costs", columns: ["bus"] }] });
	await open();
	otherTab({
		"pypsa:generators": [{ name: "Costs", columns: ["bus", "carrier"] }],
	});

	// Act
	await fromRow("Delete", "Costs");

	// Assert
	expect(
		await screen.findByText("Costs no longer exists, so it was not deleted."),
	).toBeVisible();
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Costs", columns: ["bus", "carrier"] },
	]);
	expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("Delete of a view another tab renamed in case only deletes nothing, and says so", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "mine", columns: ["bus"] }] });
	await open();
	otherTab({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });

	// Act
	await fromRow("Delete", "mine");

	// Assert
	expect(
		await screen.findByText("mine no longer exists, so it was not deleted."),
	).toBeVisible();
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Mine", columns: ["bus"] },
	]);
});

test("Save keeps an output a version with no solve does not list", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p", { group: "operation", pairedInput: null }),
			],
		},
		rows: { generators: ROWS },
		outputs: { generators: NOT_SOLVED },
	});
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "p_nom", "p"]));
	await open();

	// Act
	await saveAs("Mine");

	// Assert
	await waitFor(() =>
		expect(stored()["pypsa:generators"]?.[0]?.columns).toContain("p"),
	);
});

test("a long saved name can be read in full where the menu cuts it short", async () => {
	// Arrange
	const name = "Every capacity and cost column for the offshore wind review";
	await store({ "pypsa:generators": [{ name, columns: ["bus"] }] });
	await open();
	const menu = await openMenu();

	// Assert
	expect(
		within(
			menu.getByRole("menuitemcheckbox", { name: `${name}, 2 columns` }),
		).getByTitle(name),
	).toBeVisible();
	expect(
		menu.getByRole("menuitem", { name: `Rename ${name}` }),
	).toHaveAttribute("title", `Rename ${name}`);
});

test("Delete from a menu opened before another tab replaced that view deletes nothing, and says so", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Costs", columns: ["bus"] }] });
	await open();
	const menu = await openMenu();
	otherTab({
		"pypsa:generators": [{ name: "Costs", columns: ["bus", "carrier"] }],
	});
	notifyOtherTab();

	// Act
	await userEvent.click(menu.getByRole("menuitem", { name: "Delete Costs" }));

	// Assert
	expect(
		await screen.findByText("Costs no longer exists, so it was not deleted."),
	).toBeVisible();
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Costs", columns: ["bus", "carrier"] },
	]);
});

test("Save on a version no solve wrote keeps the outputs of a Results choice the grid sets aside", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_opt", { group: "capacity", pairedInput: "p_nom" }),
			],
		},
		rows: { generators: ROWS },
		outputs: { generators: NOT_SOLVED },
	});
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "p_nom_opt"]));
	await open();

	// Act
	await saveAs("Mine");

	// Assert
	await waitFor(() =>
		expect(stored()["pypsa:generators"]?.[0]?.columns).toContain("p_nom_opt"),
	);
});

test("a saved view that cannot be picked can still be deleted", async () => {
	// Arrange
	await store({
		"pypsa:generators": [{ name: "Gone view", columns: ["retired_field"] }],
	});
	await open();
	const menu = await openMenu();

	// Act
	await userEvent.click(
		menu.getByRole("menuitem", { name: "Delete Gone view" }),
	);

	// Assert
	await waitFor(() => expect(stored()["pypsa:generators"]).toEqual([]));
});

test("a long name of a saved view that cannot be picked can still be read in full", async () => {
	// Arrange
	const name = "Every retired column from the offshore wind review last year";
	await store({ "pypsa:generators": [{ name, columns: ["retired_field"] }] });
	await open();

	// Act
	const menu = await openMenu();

	// Assert
	const label = within(menu.getByRole("menuitemcheckbox", { name })).getByTitle(
		name,
	);
	expect(label).toHaveClass("pointer-events-auto");
});

test("Save keeps the members of a port family the type has, though no row holds them", async () => {
	// Arrange
	const family = (name: string, base: string) => ({
		name,
		base,
		input: true,
		pattern: `^${name}(?:[2-9]|[1-9]\\d+)$`,
		members: "",
		references: null,
	});
	arrange({
		fields: {
			links: [
				field("bus0", { value_type: "string", required: true, rank: 1 }),
				field("bus1", { value_type: "string", required: true, rank: 2 }),
				field("efficiency", { default: 1, rank: 3 }),
				field("p_min_pu", { default: 0 }),
			],
		},
		families: {
			links: [family("bus", "bus1"), family("efficiency", "efficiency")],
		},
		rows: {
			links: [
				{
					component_type: "Link",
					name: "L1",
					bus0: "Z1",
					bus1: "Z2",
				} as ComponentBody,
			],
		},
	});
	localStorage.setItem(
		"conductor.columns.pypsa/links",
		JSON.stringify(["bus0", "bus1", "bus2", "efficiency2", "p_min_pu"]),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/links` });
	await screen.findByTestId(gridTestId.cell("L1", "name"));

	// Act
	await saveAs("Ports");

	// Assert
	await waitFor(() =>
		expect(stored()["pypsa:links"]?.[0]?.columns).toEqual(
			expect.arrayContaining(["bus2", "efficiency2"]),
		),
	);
});

test("Save while a choice holding an output is set aside before a solve stores it whole, and the view is checked once solved", async () => {
	// Arrange
	const fields = [
		...FIELDS,
		field("p_nom_opt", { group: "capacity", pairedInput: "p_nom" }),
	];
	arrange({
		fields: { generators: fields },
		rows: { generators: ROWS },
		outputs: { generators: NOT_SOLVED },
	});
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "carrier", "p_nom_opt"]));
	await open();

	// Act
	await saveAs("Built");

	// Assert
	await waitFor(() =>
		expect(
			[...(stored()["pypsa:generators"]?.[0]?.columns ?? [])].sort(),
		).toEqual(["bus", "carrier", "p_nom_opt"]),
	);
	cleanup();
	arrange({
		fields: { generators: fields },
		rows: { generators: ROWS },
		outputs: {
			generators: {
				status: "succeeded",
				values: { G1: { p_nom_opt: 120 } },
				series: {},
			},
		},
	});
	await open();
	const menu = await openMenu();
	expect(
		menu.getByRole("menuitemcheckbox", { name: /^Built, / }),
	).toHaveAttribute("aria-checked", "true");
});

test("a view another tab saves while the menu is open can be deleted from it", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	const menu = await openMenu();
	otherTab({
		"pypsa:generators": [
			{ name: "Mine", columns: ["bus"] },
			{ name: "Theirs", columns: ["carrier"] },
		],
	});
	notifyOtherTab();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Delete Theirs" }),
	);

	// Assert
	await waitFor(() =>
		expect(stored()["pypsa:generators"]).toEqual([
			{ name: "Mine", columns: ["bus"] },
		]),
	);
});

test("Delete of a view another tab saved and then replaced while the menu is open deletes nothing", async () => {
	// Arrange
	await store({ "pypsa:generators": [] });
	await open();
	const menu = await openMenu();
	otherTab({ "pypsa:generators": [{ name: "Costs", columns: ["bus"] }] });
	notifyOtherTab();
	await menu.findByRole("menuitem", { name: "Delete Costs" });
	otherTab({
		"pypsa:generators": [{ name: "Costs", columns: ["bus", "carrier"] }],
	});
	notifyOtherTab();

	// Act
	await userEvent.click(menu.getByRole("menuitem", { name: "Delete Costs" }));

	// Assert
	expect(
		await screen.findByText("Costs no longer exists, so it was not deleted."),
	).toBeVisible();
	expect(stored()["pypsa:generators"]).toEqual([
		{ name: "Costs", columns: ["bus", "carrier"] },
	]);
});

test("a saved view another tab deletes while the menu is open drops out of the open menu", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	await open();
	const menu = await openMenu();
	otherTab({ "pypsa:generators": [] });

	// Act
	notifyOtherTab();

	// Assert
	expect(
		menu.queryByRole("menuitem", { name: "Delete Mine" }),
	).not.toBeInTheDocument();
});

const viewChanges = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "saved_view_changed");

test("saving, renaming, picking and deleting a view, and undoing the delete, are each sent", async () => {
	// Arrange
	const track = startUserpilot();
	await open();

	// Act
	await saveAs("Mine");
	await waitFor(() => expect(stored()["pypsa:generators"]).toHaveLength(1));
	await renameTo("Mine", "Ours");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Rename view" })).toBeNull(),
	);
	await pick(/^Ours/);
	await fromRow("Delete", "Ours");
	await userEvent.click(await screen.findByRole("button", { name: "Undo" }));

	// Assert
	expect(viewChanges(track)).toEqual([
		["saved_view_changed", { grid: "components", action: "saved" }],
		["saved_view_changed", { grid: "components", action: "renamed" }],
		["saved_view_changed", { grid: "components", action: "deleted" }],
		["saved_view_changed", { grid: "components", action: "delete_undone" }],
	]);
	expect(track).toHaveBeenCalledWith("column_view_picked", {
		grid: "components",
		view: "saved",
	});
});

test("a delete the browser refuses to store is not sent", async () => {
	// Arrange
	await store({ "pypsa:generators": [{ name: "Mine", columns: ["bus"] }] });
	const track = startUserpilot();
	await open();
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
		this: Storage,
		key,
		value,
	) {
		if (key === STORE) throw new DOMException("Full", "QuotaExceededError");
		setStored.call(this, key, value);
	});

	// Act
	await fromRow("Delete", "Mine");

	// Assert
	await screen.findByText("This browser did not save the view.");
	expect(viewChanges(track)).toEqual([]);
});
