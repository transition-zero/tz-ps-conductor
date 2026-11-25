import type {
	ConstraintCheckProblem,
	ConstraintCheckRequest,
	ExpressionPreviewRequest,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkConstraintsMockHandler,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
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

const KEY = draftKey("gb", "zonal");
const PAGE = `${NETWORK}/components/custom_constraints`;

const WIND = {
	name: "wind_share",
	expression: 'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Load.p_set)',
	description: "At least 40% of demand from wind",
};
const GAS = { name: "gas_cap", expression: "sum(Generator.p_nom) <= 2000" };

let checks: ConstraintCheckRequest[];
let previews: ExpressionPreviewRequest[];
let problemsOf: (expression: string) => ConstraintCheckProblem[];

beforeEach(() => {
	checks = [];
	previews = [];
	problemsOf = () => [];
	arrange({
		supportsConstraints: true,
		constraints: [WIND, GAS],
		fields: { generators: [field("p_nom")] },
		rows: {
			generators: [
				{ component_type: "Generator", name: "Z1 gas", p_nom: 1600 },
			],
		},
	});
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: [],
		}),
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as ConstraintCheckRequest;
			checks.push(body);
			return {
				constraints: body.constraints.map(({ name, expression }) => ({
					name,
					problems: problemsOf(expression),
					quantities: [],
				})),
			};
		}),
		getPreviewNetworkExpressionMockHandler(async ({ request }) => {
			previews.push((await request.json()) as ExpressionPreviewRequest);
			return {
				version_id: "v7",
				timesteps: [],
				matched: 0,
				components: [],
				value: null,
				problem: null,
			};
		}),
	);
});

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function open(path = PAGE) {
	await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { entries: unknown[]; constraints?: unknown[] }
		| undefined;
}

function typeListCount() {
	const link = within(
		screen.getByRole("navigation", { name: "Component types" }),
	).getByRole("link", { name: /^Custom constraints/ });
	return within(link).queryByText(/edited in your draft/)?.textContent;
}

function panel() {
	return screen.getByRole("region", {
		name: /^(Edit |New custom constraint)/,
	});
}

async function typeExpression(text: string) {
	const box = within(panel()).getByLabelText("Expression");
	fireEvent.change(box, { target: { value: text } });
}

const update = (name: string, patch: object, before: object) => ({
	op: "update",
	type: "custom_constraints",
	name,
	patch,
	before,
});

test("Add constraint opens the panel, and Apply to draft adds the constraint to the draft, marked new and counted", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add constraint" }));
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	await typeExpression('sum(Generator[carrier="coal"].p) == 0');
	await userEvent.type(
		within(panel()).getByLabelText("Description"),
		"No coal",
	);
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);

	// Assert
	await screen.findByTestId(gridTestId.cell("coal_out", "name"));
	expect(cell("coal_out", "name")).toHaveTextContent("Added in your draft");
	expect(typeListCount()).toBe("1 edited in your draft");
	expect(await stored()).toMatchObject({
		entries: [],
		constraints: [
			{
				op: "create",
				type: "custom_constraints",
				name: "coal_out",
				body: {
					expression: 'sum(Generator[carrier="coal"].p) == 0',
					description: "No coal",
				},
			},
		],
	});
});

test("an expression opened from its cell is editable, and Apply to draft records the change on the constraint's saved name", async () => {
	// Arrange
	await open();
	fireEvent.doubleClick(cell("gas_cap", "expression"));
	await screen.findByRole("region", { name: "Edit gas_cap" });

	// Act
	await typeExpression("sum(Generator.p_nom) <= 2500");
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);

	// Assert
	await waitFor(() =>
		expect(cell("gas_cap", "expression")).toHaveTextContent(
			"sum(Generator.p_nom) <= 2500",
		),
	);
	expect(cell("gas_cap", "expression")).toHaveTextContent(
		"Edited in your draft",
	);
	expect((await stored())?.constraints).toEqual([
		update(
			"gas_cap",
			{ expression: "sum(Generator.p_nom) <= 2500" },
			{ expression: "sum(Generator.p_nom) <= 2000" },
		),
	]);
});

test("an error from the check keeps Apply to draft off, and a warning does not", async () => {
	// Arrange
	problemsOf = (expression) =>
		expression.includes("p_nmo")
			? [
					{
						severity: "error",
						message: "No attribute p_nmo.",
						position: 0,
						end: 1,
					},
				]
			: expression.includes("Z9")
				? [
						{
							severity: "warning",
							message: "Matches nothing.",
							position: 0,
							end: 1,
						},
					]
				: [];
	await open();
	fireEvent.doubleClick(cell("gas_cap", "expression"));
	await screen.findByRole("region", { name: "Edit gas_cap" });
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });

	// Act
	await typeExpression("sum(Generator.p_nmo) <= 2000");

	// Assert
	expect(await within(panel()).findByText("No attribute p_nmo.")).toBeVisible();
	expect(apply).toBeDisabled();
	await typeExpression('sum(Generator[bus="Z9"].p_nom) <= 2000');
	expect(await within(panel()).findByText("Matches nothing.")).toBeVisible();
	await waitFor(() => expect(apply).toBeEnabled());
});

test("the check sends the list the draft leaves, with the draft's component operations on its base", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 1800 },
				before: { p_nom: 1600 },
			},
		],
		constraints: [
			{
				op: "delete",
				type: "custom_constraints",
				name: "wind_share",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});
	await open();
	fireEvent.doubleClick(cell("gas_cap", "expression"));
	await screen.findByRole("region", { name: "Edit gas_cap" });

	// Act
	await typeExpression("sum(Generator.p_nom) <= 2400");

	// Assert
	await waitFor(() =>
		expect(checks.at(-1)?.constraints).toEqual([
			{ name: "gas_cap", expression: "sum(Generator.p_nom) <= 2400" },
		]),
	);
	expect(checks.at(-1)?.draft).toEqual({
		version_id: "v7",
		operations: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				body: { p_nom: 1800 },
			},
		],
	});
});

test("Name and Description are edited in their cells, and a changed cell's Revert takes the change back", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();

	// Act
	await user.dblClick(cell("gas_cap", "description"));
	const description = await screen.findByRole("textbox", {
		name: "Description of gas_cap",
	});
	await user.type(description, "Cap on gas{Enter}");
	await user.dblClick(cell("wind_share", "name"));
	const name = await screen.findByRole("textbox", {
		name: "Name of wind_share",
	});
	await user.clear(name);
	await user.type(name, "wind_min{Enter}");

	// Assert
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
	expect(cell("wind_share", "name")).toHaveTextContent("wind_min");
	expect(cell("gas_cap", "description")).toHaveTextContent("Cap on gas");
	expect((await stored())?.constraints).toEqual([
		update("gas_cap", { description: "Cap on gas" }, { description: null }),
		update("wind_share", { name: "wind_min" }, { name: "wind_share" }),
	]);
	await user.click(
		within(cell("gas_cap", "description")).getByRole("button", {
			name: "Revert Description of gas_cap",
		}),
	);
	await waitFor(() =>
		expect(cell("gas_cap", "description")).not.toHaveTextContent("Cap on gas"),
	);
	expect((await stored())?.constraints).toEqual([
		update("wind_share", { name: "wind_min" }, { name: "wind_share" }),
	]);
});

test("a name another constraint holds, in any case, is refused in its cell", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();

	// Act
	await user.dblClick(cell("wind_share", "name"));
	const name = await screen.findByRole("textbox", {
		name: "Name of wind_share",
	});
	await user.clear(name);
	await user.type(name, "GAS_CAP{Enter}");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"gas_cap is already in use.",
	);
	expect(await stored()).toBeUndefined();
});

test("a paste, a clear and a fill down write Description over a range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "description"));

	// Act
	await user.paste("first\nsecond");

	// Assert
	expect(await screen.findByText("Pasted into 2 cells")).toBeVisible();
	expect((await stored())?.constraints).toEqual([
		update(
			"wind_share",
			{ description: "first" },
			{ description: "At least 40% of demand from wind" },
		),
		update("gas_cap", { description: "second" }, { description: null }),
	]);
	await user.click(cell("wind_share", "description"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.keyboard("{Control>}d{/Control}");
	await waitFor(() =>
		expect(cell("gas_cap", "description")).toHaveTextContent("first"),
	);
	await user.keyboard("{Delete}");
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([
			update(
				"wind_share",
				{ description: null },
				{ description: "At least 40% of demand from wind" },
			),
		]),
	);
});

test("Delete in the row menu strikes the constraint, and Restore row brings it back", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		within(cell("gas_cap", "name")).getByRole("button", {
			name: "gas_cap row actions",
		}),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete" }),
	);

	// Assert
	await waitFor(() =>
		expect(cell("gas_cap", "name").closest("[role=row]")).toHaveClass(
			"opacity-50",
		),
	);
	expect((await stored())?.constraints).toEqual([
		{
			op: "delete",
			type: "custom_constraints",
			name: "gas_cap",
			cascade: false,
			referrers: [],
		},
	]);
	await userEvent.click(
		within(cell("gas_cap", "name")).getByRole("button", {
			name: "gas_cap row actions",
		}),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Restore row" }),
	);
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

test("ticked rows are deleted from the selection bar", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	for (const row of ["wind_share", "gas_cap"]) {
		await user.click(
			screen.getByTestId(gridTestId.selectionColumnCheckbox(row)),
		);
	}

	// Act
	await user.click(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Delete" },
		),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toHaveLength(2),
	);
	expect(typeListCount()).toBe("2 edited in your draft");
});

test("Duplicate in the row menu opens the panel with a copy under a free name", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		within(cell("gas_cap", "name")).getByRole("button", {
			name: "gas_cap row actions",
		}),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Duplicate…" }),
	);

	// Assert
	const opened = panel();
	expect(within(opened).getByLabelText("Name")).toHaveValue("gas_cap 2");
	expect(within(opened).getByLabelText("Expression")).toHaveValue(
		GAS.expression,
	);
	const apply = within(opened).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);
	await screen.findByTestId(gridTestId.cell("gas_cap 2", "name"));
});

test("Undo takes back a constraint change, and Discard lists it", async () => {
	// Arrange
	await open();
	await userEvent.click(
		within(cell("gas_cap", "name")).getByRole("button", {
			name: "gas_cap row actions",
		}),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete" }),
	);
	await waitFor(async () =>
		expect((await stored())?.constraints).toHaveLength(1),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));

	// Assert
	const dialog = await screen.findByRole("dialog");
	expect(
		within(dialog).getByRole("list", { name: "Changes to discard" }),
	).toHaveTextContent("gas_cap");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Keep editing" }),
	);
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await waitFor(async () => expect(await stored()).toBeUndefined());
	expect(typeListCount()).toBeUndefined();
});

test("an earlier version offers no Add, no row menu and no cell edits", async () => {
	// Act
	await open(`${NETWORK}/versions/v3/components/custom_constraints`);

	// Assert
	expect(
		screen.queryByRole("button", { name: "Add constraint" }),
	).not.toBeInTheDocument();
	expect(
		within(cell("gas_cap", "name")).queryByRole("button", {
			name: "gas_cap row actions",
		}),
	).not.toBeInTheDocument();
	fireEvent.doubleClick(cell("gas_cap", "description"));
	expect(
		screen.queryByRole("textbox", { name: "Description of gas_cap" }),
	).not.toBeInTheDocument();
});
