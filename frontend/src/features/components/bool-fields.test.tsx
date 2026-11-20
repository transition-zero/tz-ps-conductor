import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { storeDraft, storedDraft } from "#/test/draft";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
	project,
	projectPage,
	version,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { server } from "#/test/server";

const GENERATORS: ComponentTypeDescription = componentTypeDescription(
	"Generator",
	"generators",
	{
		fields: [
			field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
			field("committable", {
				display_name: "Committable",
				value_type: "bool",
				default: false,
			}),
			field("p_nom_extendable", {
				display_name: "P Nom Extendable",
				value_type: "bool",
				default: false,
			}),
		],
	},
);

const ROWS: ComponentBody[] = [
	component("Generator", "solar", { p_nom: 10, p_nom_extendable: false }),
	component("Generator", "ccgt", { p_nom: 20, committable: true }),
];

const IBERIA = network("Iberia 2035", "iberia-base", {
	version_id: "v-8",
	component_counts: { generators: 2 },
});

function arrange(series: Record<string, Record<string, number>> = {}) {
	const sent: unknown[] = [];
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetNetworkMockHandler(IBERIA),
		getListNetworksMockHandler(networkPage([IBERIA])),
		getListNetworkVersionsMockHandler({
			items: [version(9, "Edit", { version_id: "v-9" })],
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", () =>
			HttpResponse.json(GENERATORS),
		),
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			HttpResponse.json(componentPage(ROWS)),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-8",
			series: { generators: series },
		}),
		http.post(
			"*/projects/:project/networks/:name/components\\:batch",
			async ({ request }) => {
				sent.push(await request.json());
				return HttpResponse.json({
					version_id: "v-9",
					components: [],
					warnings: [],
					removed: [],
				});
			},
		),
	);
	return sent;
}

async function cell(row: string, column: string) {
	return screen.findByTestId(gridTestId.cell(row, column));
}

function box(name: string) {
	return screen.getByRole("checkbox", { name });
}

async function save() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
}

test("a bool cell shows its value as a checkbox, an unset one its default's value marked default", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid();
	await cell("ccgt", "committable");

	// Assert
	expect(box("Committable of ccgt")).toBeChecked();
	expect(box("Committable of solar, default")).not.toBeChecked();
	expect(box("P Nom Extendable of solar")).not.toBeChecked();
	expect(box("P Nom Extendable of ccgt, default")).not.toBeChecked();
	expect(
		within(await cell("solar", "committable")).getByText("default"),
	).toHaveClass("text-muted-foreground");
	expect(
		within(await cell("solar", "p_nom_extendable")).queryByText("default"),
	).toBeNull();
});

test("a bool cell holding a value that is not a bool shows its default", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			HttpResponse.json(
				componentPage([
					component("Generator", "solar", { committable: "true" }),
				]),
			),
		),
	);

	// Act
	await renderComponentGrid();
	await cell("solar", "committable");

	// Assert
	expect(box("Committable of solar, default")).not.toBeChecked();
});

test("one click on a bool cell flips it and marks the draft changed", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await cell("solar", "committable");

	// Act
	await userEvent.click(box("Committable of solar, default"));

	// Assert
	await waitFor(() => expect(box("Committable of solar")).toBeChecked());
	expect(await cell("solar", "committable")).toHaveClass(
		"bg-warning-accent/25",
	);
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(storedDraft().entries).toEqual([
		{
			op: "update",
			type: "generators",
			name: "solar",
			patch: { committable: true },
			before: { committable: null },
		},
	]);
});

test("Space on a focused bool cell flips it", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.click(await cell("ccgt", "committable"));

	// Act
	await userEvent.keyboard(" ");

	// Assert
	await waitFor(() => expect(box("Committable of ccgt")).not.toBeChecked());
	expect(storedDraft().entries[0].patch).toEqual({ committable: false });
});

test("Space with the checkbox itself focused flips it once", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.click(await cell("ccgt", "committable"));
	box("Committable of ccgt").focus();

	// Act
	await userEvent.keyboard(" ");

	// Assert
	await waitFor(() => expect(box("Committable of ccgt")).not.toBeChecked());
	expect(storedDraft().entries[0].patch).toEqual({ committable: false });
});

test("an unticked checkbox in a changed cell has a visible outline", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.click(
		await screen.findByRole("checkbox", { name: "Committable of ccgt" }),
	);

	// Act
	await waitFor(() => expect(box("Committable of ccgt")).not.toBeChecked());

	// Assert
	expect(await cell("ccgt", "committable")).toHaveClass("bg-warning-accent/25");
	expect(box("Committable of ccgt")).toHaveClass("border-foreground/50");
	expect(box("Committable of solar, default")).not.toHaveClass(
		"border-foreground/50",
	);
});

// solar's and ccgt's Committable and P Nom Extendable, with the focus on solar's.
async function selectCheckboxes(user: ReturnType<typeof userEvent.setup>) {
	await user.click(await cell("solar", "committable"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");
}

function patches() {
	return Object.fromEntries(
		storedDraft().entries.map(
			(entry: { name: string; patch: Record<string, unknown> }) => [
				entry.name,
				entry.patch,
			],
		),
	);
}

test("Space on a range of checkboxes ticks them all as one change, and again unticks them all", async () => {
	// Arrange
	arrange();
	const user = userEvent.setup();
	await renderComponentGrid();
	await selectCheckboxes(user);

	// Act
	await user.keyboard(" ");

	// Assert
	await waitFor(() =>
		expect(patches()).toEqual({
			solar: { committable: true, p_nom_extendable: true },
			ccgt: { p_nom_extendable: true },
		}),
	);
	expect(
		screen.queryByRole("textbox", { name: /^P Nom|^Committable/ }),
	).toBeNull();

	// Act
	await user.keyboard(" ");

	// Assert
	await waitFor(() =>
		expect(patches()).toEqual({
			solar: { committable: false },
			ccgt: { committable: false, p_nom_extendable: false },
		}),
	);
});

test("Space decides over the checkboxes it can change, not a series cell it skips", async () => {
	// Arrange
	arrange({ committable: { solar: 4 } });
	const user = userEvent.setup();
	await renderComponentGrid();
	await screen.findByRole("button", {
		name: "Open the committable series of solar",
	});
	await user.click(await cell("solar", "committable"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard(" ");

	// Assert
	await waitFor(() =>
		expect(patches()).toEqual({ ccgt: { committable: false } }),
	);
});

test("Undo takes back a ticked range as one step", async () => {
	// Arrange
	arrange();
	const user = userEvent.setup();
	await renderComponentGrid();
	await selectCheckboxes(user);
	await user.keyboard(" ");
	await waitFor(() => expect(storedDraft().entries).toHaveLength(2));

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	await waitFor(() => expect(storedDraft()).toBeNull());
});

test("Tick and Untick in the right-click menu set the selected checkboxes, and list the cells that are not one", async () => {
	// Arrange
	arrange();
	const user = userEvent.setup();
	await renderComponentGrid();
	await user.click(await cell("solar", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

	// Act
	await user.pointer({
		keys: "[MouseRight]",
		target: await cell("ccgt", "committable"),
	});
	await user.click(await screen.findByRole("menuitem", { name: "Tick" }));

	// Assert
	await waitFor(() =>
		expect(patches()).toEqual({
			solar: { committable: true },
		}),
	);
	const skipped = await screen.findByRole("list", { name: "Not written" });
	expect(
		within(skipped)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual(["solarP Nom is not a checkbox", "ccgtP Nom is not a checkbox"]);

	// Act
	await user.pointer({
		keys: "[MouseRight]",
		target: await cell("ccgt", "committable"),
	});
	await user.click(await screen.findByRole("menuitem", { name: "Untick" }));

	// Assert
	await waitFor(() =>
		expect(patches()).toEqual({
			solar: { committable: false },
			ccgt: { committable: false },
		}),
	);
});

test("a deleted row's bool cell is disabled, and Space there selects the row", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "delete",
			type: "generators",
			name: "ccgt",
			cascade: false,
			referrers: [],
		},
	]);
	await renderComponentGrid();
	await userEvent.click(await cell("ccgt", "committable"));

	// Act
	await userEvent.keyboard(" ");

	// Assert
	expect(box("Committable of ccgt")).toHaveAttribute("aria-disabled", "true");
	expect(
		await screen.findByRole("checkbox", {
			name: /toggle row selection \(checked\)/,
		}),
	).toBeInTheDocument();
});

test("a flipped bool cell's Revert takes it out of the draft", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.click(
		await screen.findByRole("checkbox", { name: "Committable of ccgt" }),
	);
	await waitFor(() => expect(box("Committable of ccgt")).not.toBeChecked());

	// Act
	await userEvent.click(
		within(await cell("ccgt", "committable")).getByRole("button", {
			name: "Revert Committable",
		}),
	);

	// Assert
	await waitFor(() => expect(box("Committable of ccgt")).toBeChecked());
	expect(storedDraft()).toBeNull();
});

test("reset returns an explicit bool to unset, and the save sends it cleared", async () => {
	// Arrange
	const sent = arrange();
	await renderComponentGrid();

	// Act
	await userEvent.click(
		within(await cell("solar", "p_nom_extendable")).getByRole("button", {
			name: "Reset P Nom Extendable of solar to default",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(box("P Nom Extendable of solar, default")).not.toBeChecked(),
	);
	expect(
		within(await cell("ccgt", "p_nom_extendable")).queryByRole("button", {
			name: /^Reset/,
		}),
	).toBeNull();

	// Act
	await save();

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect((sent[0] as { operations: unknown }).operations).toEqual([
		{
			op: "update",
			type: "generators",
			name: "solar",
			body: { p_nom_extendable: null },
		},
	]);
});

async function openAdd() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Add generator" }),
	);
	const sheet = within(
		await screen.findByRole("dialog", { name: "Add generator" }),
	);
	const all = sheet.queryByRole("button", { name: /^Show all/ });
	if (all !== null) {
		await userEvent.click(all);
	}
	return sheet;
}

async function addNamed(sheet: ReturnType<typeof within>, name: string) {
	const field = sheet.getByRole("textbox", { name: "Name" });
	await userEvent.clear(field);
	await userEvent.type(field, name);
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

test("the add sheet's bool field is a checkbox showing the default, and left untouched sends nothing", async () => {
	// Arrange
	const sent = arrange();
	await renderComponentGrid();
	const sheet = await openAdd();

	// Assert
	expect(
		sheet.getByRole("checkbox", { name: "Committable, default" }),
	).not.toBeChecked();
	expect(sheet.queryByRole("combobox", { name: /Committable/ })).toBeNull();

	// Act
	await addNamed(sheet, "wind");
	await save();

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect((sent[0] as { operations: unknown }).operations).toEqual([
		{ op: "create", type: "generators", name: "wind", body: {} },
	]);
});

test("a click in the add sheet sets the bool explicitly, and reset clears it again", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();

	// Act
	await userEvent.click(
		sheet.getByRole("checkbox", { name: "Committable, default" }),
	);

	// Assert
	expect(sheet.getByRole("checkbox", { name: "Committable" })).toBeChecked();

	// Act
	await userEvent.click(sheet.getByRole("checkbox", { name: "Committable" }));
	await userEvent.click(
		sheet.getByRole("checkbox", { name: "P Nom Extendable, default" }),
	);
	await userEvent.click(
		sheet.getByRole("button", { name: "Reset P Nom Extendable to default" }),
	);
	await addNamed(sheet, "wind");

	// Assert
	expect(storedDraft().entries).toEqual([
		{
			op: "create",
			type: "generators",
			name: "wind",
			body: { committable: false },
		},
	]);
});

test("a required bool has no reset, in the grid or the sheet", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/frameworks/:framework/component-types/:type", () =>
			HttpResponse.json({
				...GENERATORS,
				fields: GENERATORS.fields.map((each) =>
					each.name === "committable" ? { ...each, required: true } : each,
				),
			}),
		),
	);
	await renderComponentGrid();

	// Act
	const sheet = await openAdd();
	await userEvent.click(
		sheet.getByRole("checkbox", { name: "Committable, default" }),
	);

	// Assert
	expect(
		within(await cell("ccgt", "committable")).queryByRole("button", {
			name: /^Reset/,
		}),
	).toBeNull();
	expect(sheet.getByRole("checkbox", { name: "Committable" })).toBeChecked();
	expect(
		sheet.queryByRole("button", { name: /^Reset Committable/ }),
	).toBeNull();
});

async function openEdit(row: string) {
	await userEvent.click(
		within(await cell(row, "actions")).getByRole("button", {
			name: `Edit ${row}`,
		}),
	);
	return within(await screen.findByRole("dialog", { name: `Edit ${row}` }));
}

test("the edit sheet's checkbox applies a flip, and a flip back writes nothing", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	let sheet = await openEdit("ccgt");
	await userEvent.click(sheet.getByRole("checkbox", { name: "Committable" }));
	await userEvent.click(sheet.getByRole("checkbox", { name: "Committable" }));

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(storedDraft()).toBeNull();

	// Act
	sheet = await openEdit("ccgt");
	await userEvent.click(sheet.getByRole("checkbox", { name: "Committable" }));
	await userEvent.click(sheet.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(storedDraft().entries).toEqual([
		{
			op: "update",
			type: "generators",
			name: "ccgt",
			patch: { committable: false },
			before: { committable: true },
		},
	]);
});
