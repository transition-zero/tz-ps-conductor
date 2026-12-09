import type {
	ComponentBody,
	FieldDescription,
	SolveOptionChoice,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { cellOf, findCellOf } from "@/test/grid-rows";
import { storedInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const SENSES: SolveOptionChoice[] = [
	{ value: "<=", label: null },
	{ value: ">=", label: null },
	{ value: "==", label: null },
];

// Not sense's list, and labelled, so a menu that drew sense's comparators by name, or
// showed a value over its label, would fail.
const KINDS: SolveOptionChoice[] = [
	{ value: "primary_energy", label: "Primary energy" },
	{ value: "operational_limit", label: null },
];

// The same values as KINDS under other labels, so a control shared with it would show
// the wrong ones.
const PURPOSES: SolveOptionChoice[] = [
	{ value: "primary_energy", label: "Fuel" },
	{ value: "operational_limit", label: "Cap" },
];

const FIELDS: FieldDescription[] = [
	field("type", {
		value_type: "string",
		default: "primary_energy",
		rank: 1,
		allowed: KINDS,
	}),
	field("sense", {
		value_type: "string",
		default: "==",
		rank: 3,
		allowed: SENSES,
	}),
	field("constant", { default: 0, rank: 4 }),
	field("purpose", {
		value_type: "string",
		default: "primary_energy",
		rank: 2,
		allowed: PURPOSES,
	}),
];

const CONSTRAINTS = [
	{ component_type: "GlobalConstraint", name: "CO2 limit", sense: "<=" },
	{ component_type: "GlobalConstraint", name: "Gas limit", sense: "<=" },
	{ component_type: "GlobalConstraint", name: "Odd limit", sense: "=<" },
	{ component_type: "GlobalConstraint", name: "Odd limit 2", sense: "=<" },
	{ component_type: "GlobalConstraint", name: "Padded limit", sense: " <= " },
	{ component_type: "GlobalConstraint", name: "Spaces limit", sense: "   " },
	{ component_type: "GlobalConstraint", name: "Zinc limit", sense: "==" },
] as ComponentBody[];

const PATH = `${NETWORK}/components/global_constraints`;

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { global_constraints: FIELDS },
		rows: { global_constraints: CONSTRAINTS },
	});
});

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"));
}

async function openGrid() {
	await renderWithRouter({ initialLocation: PATH });
	await findCellOf("CO2 limit", "name");
}

async function openAddPanel() {
	await renderWithRouter({ initialLocation: `${PATH}?add=true` });
	return within(
		await screen.findByRole("form", { name: "Add global constraints" }),
	);
}

const optionTexts = async () =>
	within(await screen.findByRole("listbox"))
		.getAllByRole("option")
		.map((option) => option.textContent);

test("a cell of a field with allowed values lists them in the declared order, each by its label or else its value", async () => {
	// Arrange
	await openGrid();

	// Act
	await userEvent.dblClick(cellOf("CO2 limit", "type"));

	// Assert
	expect(await optionTexts()).toEqual([
		"Primary energy",
		"operational_limit",
		"Reset to default (Primary energy)",
	]);
});

test("a cell of a field with allowed values writes the picked choice's value to the draft", async () => {
	// Arrange
	await openGrid();
	await userEvent.dblClick(cellOf("CO2 limit", "type"));

	// Act
	await userEvent.click(
		await screen.findByRole("option", { name: "Primary energy" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "global_constraints",
				name: "CO2 limit",
				patch: { type: "primary_energy" },
			},
		],
	});
});

test("a sense cell picks a comparator into the draft", async () => {
	// Arrange
	await openGrid();
	await userEvent.dblClick(cellOf("CO2 limit", "sense"));

	// Act
	await userEvent.click(await screen.findByRole("option", { name: ">=" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "global_constraints",
				name: "CO2 limit",
				patch: { sense: ">=" },
			},
		],
	});
	await waitFor(() =>
		expect(cellOf("CO2 limit", "sense")).toHaveTextContent(">="),
	);
});

test("a cell holding a value its field does not allow shows it in the picker and keeps it when dismissed", async () => {
	// Arrange
	await openGrid();
	await userEvent.dblClick(cellOf("Odd limit", "sense"));
	const picker = await screen.findByRole("combobox", {
		name: "Sense of Odd limit",
	});

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(picker).toHaveAttribute("placeholder", "=<");
	expect(await stored()).toBeUndefined();
	expect(cellOf("Odd limit", "sense")).toHaveTextContent("=<");
});

test("Ctrl+Enter from an untouched picker over values its field does not allow writes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	await openGrid();
	await user.click(cellOf("Odd limit", "sense"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Enter}");
	await screen.findByRole("combobox", { name: "Sense of Odd limit 2" });

	// Act
	await user.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
	expect(screen.queryByText(/takes only its listed values/)).toBeNull();
	expect(cellOf("Odd limit", "sense")).toHaveTextContent("=<");
	expect(cellOf("Odd limit 2", "sense")).toHaveTextContent("=<");
});

test("Ctrl+Enter over a range that spans a field with allowed values writes only where the value is allowed, and lists the rest", async () => {
	// Arrange
	const user = userEvent.setup();
	await openGrid();
	await user.click(cellOf("CO2 limit", "sense"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}{Enter}");
	const input = await screen.findByRole("textbox", {
		name: "Constant of CO2 limit",
	});
	await user.clear(input);
	await user.type(input, "1000");

	// Act
	await user.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	const draft = (await stored()) as { entries: { patch: object }[] };
	expect(draft).toMatchObject({
		entries: [{ name: "CO2 limit", patch: { constant: 1000 } }],
	});
	expect(draft.entries[0]?.patch).not.toHaveProperty("sense");
	expect(
		await screen.findByText(/sense takes only its listed values/),
	).toBeVisible();
	expect(cellOf("CO2 limit", "sense")).toHaveTextContent("<=");
});

test("Fill down from a value its field does not allow writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await openGrid();
	await user.click(cellOf("Padded limit", "sense"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText(/sense takes only its listed values/)).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cellOf("Zinc limit", "sense")).toHaveTextContent("==");
});

test("Fill down from a stored value of spaces alone writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await openGrid();
	await user.click(cellOf("Spaces limit", "sense"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText(/sense takes only its listed values/)).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cellOf("Zinc limit", "sense")).toHaveTextContent("==");
});

test("the Edit panel shows a value its field does not allow", async () => {
	// Arrange
	await openGrid();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cellOf("Odd limit", "sense"),
	});

	// Act
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);

	// Assert
	const panel = within(await screen.findByRole("form", { name: "Odd limit" }));
	expect(panel.getByRole("combobox", { name: "sense" })).toHaveTextContent(
		"=<",
	);
});

test("the Add panel's dropdown lists a field's allowed values in the declared order", async () => {
	// Arrange
	const panel = await openAddPanel();

	// Act
	await userEvent.click(panel.getByRole("combobox", { name: "type" }));

	// Assert
	expect(await optionTexts()).toEqual(["Primary energy", "operational_limit"]);
});

test("the Add panel adds the comparator picked from the dropdown", async () => {
	// Arrange
	const panel = await openAddPanel();
	const name = panel.getByRole("textbox", { name: "Name" });
	await userEvent.clear(name);
	await userEvent.type(name, "Cap");
	await userEvent.click(panel.getByRole("combobox", { name: "sense" }));

	// Act
	await userEvent.click(await screen.findByRole("option", { name: ">=" }));
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "create",
				type: "global_constraints",
				name: "Cap",
				body: { sense: ">=" },
			},
		],
	});
});

test("the Edit panel's dropdown resets a set comparator to its default", async () => {
	// Arrange
	await openGrid();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cellOf("CO2 limit", "sense"),
	});
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(await screen.findByRole("form", { name: "CO2 limit" }));
	await userEvent.click(panel.getByRole("combobox", { name: "sense" }));

	// Act
	await userEvent.click(
		await screen.findByRole("option", { name: "Reset to default (==)" }),
	);
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "global_constraints",
				name: "CO2 limit",
				patch: { sense: null },
				before: { sense: "<=" },
			},
		],
	});
});

test("Set selected cells over a field with allowed values offers them and writes the one picked", async () => {
	// Arrange
	const user = userEvent.setup();
	await openGrid();
	await user.click(cellOf("CO2 limit", "sense"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.pointer({
		keys: "[MouseRight]",
		target: cellOf("Gas limit", "sense"),
	});
	await user.click(
		await screen.findByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);
	await user.click(dialog.getByRole("combobox", { name: "Sense" }));

	// Act
	await user.click(await screen.findByRole("option", { name: ">=" }));
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{ name: "CO2 limit", patch: { sense: ">=" } },
			{ name: "Gas limit", patch: { sense: ">=" } },
		],
	});
});

test("Set selected cells over a labelled list shows and finds a choice by its label and writes its value", async () => {
	// Arrange
	const user = userEvent.setup();
	await openGrid();
	await user.click(cellOf("CO2 limit", "type"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.pointer({
		keys: "[MouseRight]",
		target: cellOf("Gas limit", "type"),
	});
	await user.click(
		await screen.findByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);
	const box = dialog.getByRole("combobox", { name: "Type" });

	// Act
	await user.type(box, "Prim");
	await user.click(
		await screen.findByRole("option", { name: "Primary energy" }),
	);
	const shown = (box as HTMLInputElement).value;
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(shown).toBe("Primary energy");
	expect(await stored()).toMatchObject({
		entries: [
			{ name: "CO2 limit", patch: { type: "primary_energy" } },
			{ name: "Gas limit", patch: { type: "primary_energy" } },
		],
	});
});

test("Set selected cells keeps a typed value as typed when it is also the start of a label", async () => {
	// Arrange
	const user = userEvent.setup();
	await openGrid();
	await user.click(cellOf("CO2 limit", "type"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.pointer({
		keys: "[MouseRight]",
		target: cellOf("Gas limit", "type"),
	});
	await user.click(
		await screen.findByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);
	const box = dialog.getByRole("combobox", { name: "Type" });

	// Act
	await user.type(box, "primary_energy");

	// Assert
	expect((box as HTMLInputElement).value).toBe("primary_energy");
});

test("Set selected cells is off over two columns with the same values under other labels", async () => {
	// Arrange
	const user = userEvent.setup();
	await openGrid();
	await user.click(cellOf("CO2 limit", "type"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Act
	await user.pointer({
		keys: "[MouseRight]",
		target: cellOf("CO2 limit", "purpose"),
	});

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Set selected cells…" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("Set selected cells refuses a value a field does not allow", async () => {
	// Arrange
	const user = userEvent.setup();
	await openGrid();
	await user.click(cellOf("CO2 limit", "sense"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.pointer({
		keys: "[MouseRight]",
		target: cellOf("Gas limit", "sense"),
	});
	await user.click(
		await screen.findByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Act
	await user.type(dialog.getByRole("combobox", { name: "Sense" }), "=<");
	await user.keyboard("{Escape}");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"No value matches.",
	);
	expect(await stored()).toBeUndefined();
});
