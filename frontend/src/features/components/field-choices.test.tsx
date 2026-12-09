import type {
	ComponentBody,
	FieldDescription,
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

const FIELDS: FieldDescription[] = [
	field("type", { value_type: "string", default: "primary_energy", rank: 1 }),
	{
		...field("sense", { value_type: "string", default: "==", rank: 2 }),
		allowed_values: ["<=", ">=", "=="],
	},
	field("constant", { default: 0, rank: 3 }),
];

const CONSTRAINTS = [
	{ component_type: "GlobalConstraint", name: "CO2 limit", sense: "<=" },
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

test("a cell of a field with allowed values picks one of them into the draft", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PATH });
	await findCellOf("CO2 limit", "name");
	await userEvent.dblClick(cellOf("CO2 limit", "sense"));
	await screen.findByRole("combobox", { name: "Sense of CO2 limit" });
	expect(
		screen.getAllByRole("option").map((option) => option.textContent),
	).toEqual(["<=", ">=", "==", "Reset to default (==)"]);

	// Act
	await userEvent.click(screen.getByRole("option", { name: ">=" }));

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

test("the Add panel offers a field's allowed values in a dropdown and adds the one picked", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${PATH}?add=true` });
	const panel = within(
		await screen.findByRole("form", { name: "Add global constraints" }),
	);
	await userEvent.clear(panel.getByRole("textbox", { name: "Name" }));
	await userEvent.type(panel.getByRole("textbox", { name: "Name" }), "Cap");

	// Act
	await userEvent.click(panel.getByRole("combobox", { name: "sense" }));
	expect(
		within(await screen.findByRole("listbox"))
			.getAllByRole("option")
			.map((option) => option.textContent),
	).toEqual(["<=", ">=", "=="]);
	await userEvent.click(screen.getByRole("option", { name: ">=" }));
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
