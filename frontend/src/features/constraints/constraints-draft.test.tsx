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
import { delay, HttpResponse } from "msw";
import { beforeEach, describe, expect, onTestFinished, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { type DraftEntry, editField } from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateConstraints,
	updateDraft,
} from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import {
	holdIndexedDbWrites,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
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
import { anotherTab, holdElsewhere } from "@/test/web-locks";

const KEY = draftKey("gb", "zonal");
const PAGE = `${NETWORK}/components/custom_constraints`;

const WIND = {
	name: "wind_share",
	expression: 'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Load.p_set)',
	description: "At least 40% of demand from wind",
};
// The API answers a constraint with no description with an empty one.
const GAS = {
	name: "gas_cap",
	expression: "sum(Generator.p_nom) <= 2000",
	description: "",
};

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
			// The contract's minLength: 1 on each expression.
			if (body.constraints.some(({ expression }) => expression === ""))
				throw HttpResponse.json(
					{
						type: "/problems/validation",
						title: "Invalid request",
						status: 422,
					},
					{ status: 422 },
				);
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

// A row the draft adds is keyed by its create's id, which the panel makes up.
async function findAdded(name: string, column = "name") {
	return waitFor(() => {
		const found = screen
			.getAllByRole("gridcell")
			.find(
				(each) =>
					each.getAttribute("col-id") === "name" &&
					each.textContent?.includes(name),
			);
		if (found === undefined) throw new Error(`No row named ${name}`);
		return cell(
			found.closest("[row-id]")?.getAttribute("row-id") ?? "",
			column,
		);
	});
}

async function open(path = PAGE) {
	await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
}

async function stored() {
	await act(async () => draftsSettled());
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
	return screen.getByRole("form", { name: /^(Add|Edit|Duplicate) / });
}

async function addInPanel() {
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add custom constraints" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
}

function expressionBox() {
	return within(panel()).getByRole("textbox", { name: "expression" });
}

async function typeExpression(text: string) {
	const box = expressionBox();
	fireEvent.change(box, { target: { value: text } });
}

const update = (name: string, patch: object, before: object) => ({
	op: "update",
	type: "custom_constraints",
	name,
	patch,
	before,
});

test("Changed shows only the constraints the draft changes", async () => {
	// Arrange
	await open();
	await addInPanel();
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	await typeExpression('sum(Generator[carrier="coal"].p) == 0');
	const apply = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);
	await findAdded("coal_out");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Changed · 1" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("wind_share", "name")),
		).toBeNull(),
	);
	expect(screen.queryByTestId(gridTestId.cell("gas_cap", "name"))).toBeNull();
	expect(await findAdded("coal_out")).toBeVisible();
});

test("Add constraint opens the form, and Add to draft adds the constraint to the draft, marked new and counted", async () => {
	// Arrange
	await open();

	// Act
	await addInPanel();
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	await typeExpression('sum(Generator[carrier="coal"].p) == 0');
	await userEvent.type(
		within(panel()).getByLabelText("description"),
		"No coal",
	);
	const apply = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);

	// Assert
	expect(await findAdded("coal_out")).toHaveTextContent("Added in your draft");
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
	await openPanelOn("gas_cap");

	// Act
	await typeExpression("sum(Generator.p_nom) <= 2400");

	// Assert
	await waitFor(() =>
		expect(checks.at(-1)?.constraints).toEqual([
			{ name: "Draft", expression: "sum(Generator.p_nom) <= 2400" },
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
		name: "Name",
	});
	await user.clear(name);
	await user.type(name, "wind_min{Enter}");

	// Assert
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
	expect(cell("wind_share", "name")).toHaveTextContent("wind_min");
	expect(cell("gas_cap", "description")).toHaveTextContent("Cap on gas");
	expect((await stored())?.constraints).toEqual([
		update("gas_cap", { description: "Cap on gas" }, { description: "" }),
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
		name: "Name",
	});
	await user.clear(name);
	await user.type(name, "GAS_CAP{Enter}");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"gas_cap is already in use.",
	);
	expect(await stored()).toBeUndefined();
});

test("Enter after renaming a saved constraint that re-sorts the rows moves to the row that was below it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const header = screen.getByTestId(gridTestId.headerCell("name"));
	await user.click(await within(header).findByText("name"));
	await waitFor(() => expect(header).toHaveAttribute("aria-sort", "ascending"));

	// Act
	await user.dblClick(cell("gas_cap", "name"));
	const name = await screen.findByRole("textbox", { name: "Name" });
	await user.clear(name);
	await user.type(name, "zz_gas{Enter}");

	// Assert
	await waitFor(() =>
		expect(cell("gas_cap", "name")).toHaveTextContent("zz_gas"),
	);
	await waitFor(() => expect(cell("wind_share", "name")).toHaveFocus());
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
		update("gas_cap", { description: "second" }, { description: "" }),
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

test("Delete in the right-click menu strikes the constraint, and Restore row brings it back", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("gas_cap", "name"),
	});
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: "Delete 1 custom constraint",
		}),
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
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("gas_cap", "name"),
	});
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

test("Undo takes back a constraint change, and Discard lists it", async () => {
	// Arrange
	await open();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("gas_cap", "name"),
	});
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: "Delete 1 custom constraint",
		}),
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

test("an earlier version offers no Add, no Edit… and no cell edits", async () => {
	// Act
	await open(`${NETWORK}/versions/v3/components/custom_constraints`);

	// Assert
	expect(
		screen.queryByRole("button", { name: "Add custom constraint" }),
	).not.toBeInTheDocument();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("gas_cap", "name"),
	});
	expect(
		within(await screen.findByRole("menu")).queryByRole("menuitem", {
			name: "Edit…",
		}),
	).toBeNull();
	await userEvent.keyboard("{Escape}");
	fireEvent.doubleClick(cell("gas_cap", "description"));
	expect(
		screen.queryByRole("textbox", { name: "Description of gas_cap" }),
	).not.toBeInTheDocument();
});

test("a reader offers no Add, no Add a row, no Edit… and no cell edits", async () => {
	// Arrange
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	await open();
	await screen.findByText("Editing in another tab");

	// Assert
	expect(
		screen.queryByRole("button", { name: "Add custom constraint" }),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Add a row" }),
	).not.toBeInTheDocument();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("gas_cap", "name"),
	});
	expect(
		within(await screen.findByRole("menu")).queryByRole("menuitem", {
			name: "Edit…",
		}),
	).toBeNull();
	await userEvent.keyboard("{Escape}");
	fireEvent.doubleClick(cell("gas_cap", "description"));
	expect(
		screen.queryByRole("textbox", { name: "Description of gas_cap" }),
	).not.toBeInTheDocument();
});

test("a reader ticks rows, and the selection bar offers neither Duplicate nor Delete", async () => {
	// Arrange
	const user = userEvent.setup();
	holdElsewhere("conductor.draft/gb/zonal");
	await open();
	await screen.findByText("Editing in another tab");

	// Act
	await user.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("gas_cap")),
	);

	// Assert
	const bar = within(screen.getByRole("toolbar", { name: "Selected" }));
	expect(bar.getByText("1 selected")).toBeVisible();
	expect(bar.queryByRole("button", { name: "Duplicate" })).toBeNull();
	expect(bar.queryByRole("button", { name: "Delete" })).toBeNull();
});

test("an earlier version offers no ticks", async () => {
	// Act
	await open(`${NETWORK}/versions/v3/components/custom_constraints`);

	// Assert
	expect(
		screen.queryByTestId(gridTestId.selectionColumnCheckbox("gas_cap")),
	).toBeNull();
});

test("an edit panel open when another tab takes the network over stays a view once this tab takes it back", async () => {
	// Arrange
	await open();
	await openPanelOn("gas_cap");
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
	expect(screen.queryByRole("form", { name: "Edit gas_cap" })).toBeNull();
	expect(screen.getByRole("region", { name: /^gas_cap/ })).toBeVisible();
});

test("an open cell editor closes when another tab takes the network over, and writes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.dblClick(cell("gas_cap", "description"));
	const input = await screen.findByRole("textbox", {
		name: "Description of gas_cap",
	});
	await user.type(input, " more");

	// Act
	await act(async () => {
		void anotherTab()
			.locks.request(
				"conductor.draft/gb/zonal",
				{ steal: true },
				() => new Promise<void>(() => {}),
			)
			.catch(() => undefined);
	});

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "Description of gas_cap" }),
		).toBeNull(),
	);
	expect(await screen.findByText("Editing in another tab")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

const RAISE_Z1 = {
	op: "update",
	type: "generators",
	name: "Z1 gas",
	patch: { p_nom: 1800 },
	before: { p_nom: 1600 },
};

const COAL = {
	op: "create",
	type: "custom_constraints",
	name: "coal_out",
	id: "c1",
	body: { expression: "sum(Generator.p) == 0" },
};

function storeDraft(
	entries: unknown[],
	constraints: unknown[] | undefined,
	baseVersion = "v7",
) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion,
		entries,
		...(constraints === undefined ? {} : { constraints }),
		series: {},
	});
}

async function openPanelOn(row: string, key = row) {
	await userEvent.pointer({ keys: "[MouseRight]", target: cell(key, "name") });
	await userEvent.click(await screen.findByRole("menuitem", { name: "Edit…" }));
	return screen.findByRole("form", { name: `Edit ${row}` });
}

test("an earlier version has no Add a row", async () => {
	// Act
	await open(`${NETWORK}/versions/v3/components/custom_constraints`);

	// Assert
	expect(
		screen.queryByRole("button", { name: "Add a row" }),
	).not.toBeInTheDocument();
});

test("Ctrl+Enter in a Description editor sets the text into the range, in one Undo", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "description"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Enter}");
	const description = await screen.findByRole("textbox", {
		name: "Description of gas_cap",
	});
	await user.clear(description);
	await user.type(description, "Both{Control>}{Enter}{/Control}");

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([
			update(
				"wind_share",
				{ description: "Both" },
				{ description: "At least 40% of demand from wind" },
			),
			update("gas_cap", { description: "Both" }, { description: "" }),
		]),
	);
	expect(cell("gas_cap", "description")).toHaveTextContent("Both");
	await user.keyboard("{Control>}z{/Control}");
	await waitFor(async () => expect(await stored()).toBeUndefined());
	await waitFor(() =>
		expect(cell("gas_cap", "description")).not.toHaveTextContent("Both"),
	);
	expect(cell("wind_share", "description")).toHaveTextContent(
		"At least 40% of demand from wind",
	);
});

test("a constraint-only draft is checked, and Matches previewed, on its base with no operations", async () => {
	// Arrange
	storeDraft(
		[],
		[
			update(
				"wind_share",
				{ description: "x" },
				{ description: "At least 40% of demand from wind" },
			),
		],
		"v6",
	);
	await open();
	await openPanelOn("gas_cap");

	// Act
	await typeExpression("sum(Generator.p_nom) <= 2400");
	await userEvent.click(expressionBox());

	// Assert
	await waitFor(() =>
		expect(checks.at(-1)?.draft).toEqual({ version_id: "v6", operations: [] }),
	);
	await waitFor(() =>
		expect(previews.at(-1)?.draft).toEqual({
			version_id: "v6",
			operations: [],
		}),
	);
});

test("Matches carries the same component draft as the check, and both follow a component edit made while the panel is open", async () => {
	// Arrange
	storeDraft([RAISE_Z1], undefined);
	await open();
	await openPanelOn("gas_cap");
	await typeExpression("sum(Generator.p_nom) <= 2400");
	await userEvent.click(expressionBox());
	const raised = {
		version_id: "v7",
		operations: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				body: { p_nom: 1800 },
			},
		],
	};
	await waitFor(() => expect(checks.at(-1)?.draft).toEqual(raised));
	await waitFor(() => expect(previews.at(-1)?.draft).toEqual(raised));

	// Act
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) =>
			editField(draft, { type: "generators", name: "Z1 gas" }, "p_nom", 1900, {
				component_type: "Generator",
				name: "Z1 gas",
				p_nom: 1600,
			}),
		);
	});

	// Assert
	const again = {
		version_id: "v7",
		operations: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				body: { p_nom: 1900 },
			},
		],
	};
	await waitFor(() => expect(checks.at(-1)?.draft).toEqual(again));
	await waitFor(() => expect(previews.at(-1)?.draft).toEqual(again));
});

test("a component edit after a constraint change keeps the constraint change and both counts", async () => {
	// Arrange
	storeDraft(
		[],
		[update("gas_cap", { description: "Cap" }, { description: "" })],
	);
	await open();

	// Act
	await act(async () => {
		updateDraft("gb", "zonal", "v7", (draft) =>
			editField(draft, { type: "generators", name: "Z1 gas" }, "p_nom", 1800, {
				component_type: "Generator",
				name: "Z1 gas",
				p_nom: 1600,
			}),
		);
		await draftsSettled();
	});

	// Assert
	expect(await stored()).toMatchObject({
		entries: [RAISE_Z1],
		constraints: [
			update("gas_cap", { description: "Cap" }, { description: "" }),
		],
	});
	expect(typeListCount()).toBe("1 edited in your draft");
	expect(
		await screen.findByRole("button", { name: /Draft · 2 changes/ }),
	).toBeVisible();
});

test("Discard on a draft of component and constraint changes lists both", async () => {
	// Arrange
	storeDraft(
		[RAISE_Z1],
		[update("gas_cap", { description: "Cap" }, { description: "" })],
	);
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));

	// Assert
	const list = within(
		await screen.findByRole("list", { name: "Changes to discard" }),
	);
	expect(list.getByText("Z1 gas")).toBeVisible();
	expect(list.getByText("gas_cap")).toBeVisible();
	await userEvent.click(
		screen.getByRole("button", { name: "Discard changes" }),
	);
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

test("Discard on a constraint-only draft reads no component type for Custom constraints", async () => {
	// Arrange
	const asked: string[] = [];
	server.events.on("request:start", ({ request }) => {
		asked.push(new URL(request.url).pathname);
	});
	onTestFinished(() => server.events.removeAllListeners());
	storeDraft(
		[],
		[update("gas_cap", { description: "Cap" }, { description: "" })],
	);
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));

	// Assert
	const list = within(
		await screen.findByRole("list", { name: "Changes to discard" }),
	);
	expect(list.getByText("gas_cap")).toBeVisible();
	expect(asked.filter((path) => path.endsWith("/custom_constraints"))).toEqual(
		[],
	);
});

test("Undo brings back a draft emptied by deleting the one constraint it added", async () => {
	// Arrange
	storeDraft([], [COAL]);
	await open();
	await screen.findByTestId(gridTestId.cell("c:c1", "name"));
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("c:c1", "name"),
	});
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: "Delete 1 custom constraint",
		}),
	);
	await waitFor(async () => expect(await stored()).toBeUndefined());

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([COAL]),
	);
});

test("a draft-only constraint deleted while its form is open keeps the form and its input, and Apply says it is gone", async () => {
	// Arrange
	storeDraft([], [COAL]);
	await open();
	await screen.findByTestId(gridTestId.cell("c:c1", "expression"));
	const form = await openPanelOn("coal_out", "c:c1");
	await userEvent.type(within(form).getByLabelText("description"), "No coal");
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("c:c1", "name"),
	});

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: "Delete 1 custom constraint",
		}),
	);

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
	expect(screen.getByRole("form", { name: "Edit coal_out" })).toBe(form);
	expect(within(form).getByLabelText("description")).toHaveValue("No coal");
	const apply = within(form).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);
	expect(
		await within(form).findByText(
			"coal_out is no longer in the draft, so nothing was applied.",
		),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a tick on an added row follows it through a rename", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft([], [COAL]);
	await open();
	await screen.findByTestId(gridTestId.cell("c:c1", "name"));
	await user.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("c:c1")),
	);

	// Act
	await user.dblClick(cell("c:c1", "name"));
	const name = await screen.findByRole("textbox", { name: "Name" });
	await user.clear(name);
	await user.type(name, "coal_zero{Enter}");

	// Assert
	await waitFor(() =>
		expect(cell("c:c1", "name")).toHaveTextContent("coal_zero"),
	);
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.selectionColumnCheckbox("c:c1")),
		).toBeChecked(),
	);
	expect(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByText(
			"1 selected",
		),
	).toBeVisible();
});

test("Delete in the selection bar takes only the ticked rows the filter shows", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("wind_share")),
	);
	await user.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("gas_cap")),
	);
	await user.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"gas",
	);
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("wind_share", "name")),
		).toBeNull(),
	);

	// Act
	await user.click(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Delete" },
		),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([
			{
				op: "delete",
				type: "custom_constraints",
				name: "gas_cap",
				cascade: false,
				referrers: [],
			},
		]),
	);
});

test("an Apply that changes only the expression records only the expression, the empty description left as the API holds it", async () => {
	// Arrange
	await open();
	await openPanelOn("gas_cap");

	// Act
	await typeExpression("sum(Generator.p_nom) <= 2500");
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([
			update(
				"gas_cap",
				{ expression: "sum(Generator.p_nom) <= 2500" },
				{ expression: "sum(Generator.p_nom) <= 2000" },
			),
		]),
	);
});

test("a name the API takes, such as gas/peak, is taken", async () => {
	// Arrange
	await open();
	await openPanelOn("gas_cap");
	const name = within(panel()).getByLabelText("Name");

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "gas/peak");
	await userEvent.tab();

	// Assert
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	expect(name).not.toHaveAttribute("aria-invalid", "true");
});

test("a changed expression's cell carries no native title over its hover card", async () => {
	// Arrange
	storeDraft(
		[],
		[
			update(
				"gas_cap",
				{ expression: "sum(Generator.p_nom) <= 2500" },
				{ expression: "sum(Generator.p_nom) <= 2000" },
			),
		],
	);

	// Act
	await open();

	// Assert
	expect(cell("gas_cap", "expression")).toHaveTextContent(
		"Edited in your draft",
	);
	expect(cell("gas_cap", "expression").querySelector("[title]")).toBeNull();
});

test("Apply to draft stays off while the check of the edited expression has not answered", async () => {
	// Arrange
	const asked: string[] = [];
	server.use(
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as ConstraintCheckRequest;
			const expressions = body.constraints.map((each) => each.expression);
			asked.push(...expressions);
			if (expressions.includes("sum(Generator.p_nom) <= 2500"))
				await delay("infinite");
			return {
				constraints: body.constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			};
		}),
	);
	await open();
	await openPanelOn("gas_cap");

	// Act
	await typeExpression("sum(Generator.p_nom) <= 2500");

	// Assert
	await waitFor(() => expect(asked).toContain("sum(Generator.p_nom) <= 2500"));
	expect(
		within(panel()).getByRole("button", { name: "Apply to draft" }),
	).toBeDisabled();
});

test("a record written back without its constraints field reads as a draft of components", async () => {
	// Arrange
	storeDraft([RAISE_Z1], undefined);

	// Act
	await open();

	// Assert
	expect(typeListCount()).toBeUndefined();
	expect(
		await screen.findByRole("button", { name: /Draft · 1 change/ }),
	).toBeVisible();
});

// Another tab's draft, written where this tab has not read it yet.
function anotherTabAdds(name: string) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		constraints: [{ ...COAL, name, id: "other" }],
		series: {},
	});
}

test("Enter on an expression over several lines opens the editable form with the expression focused, and Escape puts focus back in the grid", async () => {
	// Arrange
	arrange({
		supportsConstraints: true,
		constraints: [
			WIND,
			{ ...GAS, expression: "sum(Generator.p_nom)\n<= 2000" },
		],
	});
	await open();
	cell("gas_cap", "expression").focus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	const opened = await screen.findByRole("form", { name: "Edit gas_cap" });
	await waitFor(() =>
		expect(
			within(opened).getByRole("textbox", { name: "expression" }),
		).toHaveFocus(),
	);
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("form", { name: "Edit gas_cap" }),
		).not.toBeInTheDocument(),
	);
	await waitFor(() =>
		expect(
			document.activeElement?.closest("[role=grid], [role=treegrid]"),
		).not.toBeNull(),
	);
});

test("Add opens the panel with the name focused", async () => {
	// Arrange
	await open();

	// Act
	await addInPanel();

	// Assert
	await waitFor(() =>
		expect(within(panel()).getByLabelText("Name")).toHaveFocus(),
	);
});

test("Duplicate opens with the expression focused, and Add focuses the new row, not the one it copied", async () => {
	// Arrange
	await open();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("gas_cap", "name"),
	});
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Duplicate…" }),
	);
	await waitFor(() => expect(expressionBox()).toHaveFocus());

	// Act
	const apply = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);

	// Assert
	const added = await findAdded("gas_cap 2");
	await waitFor(() => expect(added).toHaveFocus());
});

test("a rename Apply over another tab's write it has not heard of is refused and says so", async () => {
	// Arrange
	await open();
	await openPanelOn("gas_cap");
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "gas_max");
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	anotherTabAdds("GAS_MAX");

	// Act
	await userEvent.click(apply);

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect((await stored())?.constraints).toEqual([
		{ ...COAL, name: "GAS_MAX", id: "other" },
	]);
});

test("an add over another tab's write it has not heard of is refused and says so", async () => {
	// Arrange
	await open();
	await addInPanel();
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "cap");
	await typeExpression("sum(Generator.p) <= 1");
	const apply = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	anotherTabAdds("CAP");

	// Act
	await userEvent.click(apply);

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect((await stored())?.constraints).toEqual([
		{ ...COAL, name: "CAP", id: "other" },
	]);
});

test("a cell rename over another tab's write it has not heard of is refused and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.dblClick(cell("wind_share", "name"));
	const name = await screen.findByRole("textbox", { name: "Name" });
	await user.clear(name);
	await user.type(name, "wind_min");
	anotherTabAdds("WIND_MIN");

	// Act
	await user.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect((await stored())?.constraints).toEqual([
		{ ...COAL, name: "WIND_MIN", id: "other" },
	]);
});

async function editDescriptionInCell(
	user: ReturnType<typeof userEvent.setup>,
	row: string,
	text: string,
) {
	await user.dblClick(cell(row, "description"));
	const box = await screen.findByRole("textbox", {
		name: `Description of ${row}`,
	});
	await user.clear(box);
	await user.type(box, `${text}{Enter}`);
}

test("an Apply this browser would not store is refused with a later write over another tab's write it has not heard of, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await openPanelOn("gas_cap");
	const name = within(panel()).getByLabelText("Name");
	await user.clear(name);
	await user.type(name, "cap");
	await typeExpression("sum(Generator.p_nom) <= 2500");
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	const allow = refuseIndexedDbWrites();
	onTestFinished(allow);
	await user.click(apply);
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Edit gas_cap" })).toBeNull(),
	);
	await act(async () => draftsSettled().catch(() => {}));
	allow();
	anotherTabAdds("CAP");

	// Act
	await editDescriptionInCell(user, "wind_share", "Wind");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
});

test("a cell rename this browser would not store is refused with a later write over another tab's write it has not heard of, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.dblClick(cell("wind_share", "name"));
	const name = await screen.findByRole("textbox", { name: "Name" });
	await user.clear(name);
	await user.type(name, "wind_min");
	const allow = refuseIndexedDbWrites();
	onTestFinished(allow);
	await user.keyboard("{Enter}");
	await act(async () => draftsSettled().catch(() => {}));
	allow();
	anotherTabAdds("WIND_MIN");

	// Act
	await editDescriptionInCell(user, "gas_cap", "Gas");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
});

test("a paste this browser would not store is refused with a later write over another tab's write it has not heard of, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "expression"));
	const allow = refuseIndexedDbWrites();
	onTestFinished(allow);
	await user.paste("sum(Generator.p) >= 2");
	await act(async () => draftsSettled().catch(() => {}));
	allow();
	storeDraft(
		[],
		[
			update(
				"wind_share",
				{ expression: "sum(Generator.p)\n>= 1" },
				{ expression: WIND.expression },
			),
		],
	);

	// Act
	await editDescriptionInCell(user, "gas_cap", "Gas");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
});

test("an add this browser would not store is refused with a later write over another tab's write it has not heard of, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await addInPanel();
	const name = within(panel()).getByLabelText("Name");
	await user.clear(name);
	await user.type(name, "cap");
	await typeExpression("sum(Generator.p) <= 1");
	const apply = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	const allow = refuseIndexedDbWrites();
	onTestFinished(allow);
	await user.click(apply);
	await waitFor(() =>
		expect(
			screen.queryByRole("form", { name: "Add custom constraints" }),
		).toBeNull(),
	);
	await act(async () => draftsSettled().catch(() => {}));
	allow();
	anotherTabAdds("CAP");

	// Act
	await editDescriptionInCell(user, "gas_cap", "Gas");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
});

test("an Apply writes only what the panel changed, keeping a description changed since it opened", async () => {
	// Arrange
	await open();
	await openPanelOn("gas_cap");
	await typeExpression("sum(Generator.p_nom) <= 2500");
	await act(async () => {
		updateConstraints("gb", "zonal", "v7", (part) => ({
			...part,
			entries: [
				update(
					"gas_cap",
					{ description: "Other" },
					{ description: "" },
				) as DraftEntry,
			],
		}));
		await draftsSettled();
	});
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());

	// Act
	await userEvent.click(apply);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([
			update(
				"gas_cap",
				{ description: "Other", expression: "sum(Generator.p_nom) <= 2500" },
				{ description: "", expression: "sum(Generator.p_nom) <= 2000" },
			),
		]),
	);
});

test("a stale draft's add whose name the current version now holds is its own row, and the check sends no name twice", async () => {
	// Arrange
	storeDraft([], [{ ...COAL, name: "gas_cap", id: "c9" }], "v6");
	await open();

	// Act
	await openPanelOn("wind_share");
	await typeExpression("sum(Generator.p) >= 1");

	// Assert
	expect(cell("c:c9", "name")).toHaveTextContent("gas_cap");
	expect(cell("gas_cap", "name")).toHaveTextContent("gas_cap");
	const sent = await waitFor(() => {
		const found = checks.find((each) =>
			each.constraints.some(
				(constraint) => constraint.expression === "sum(Generator.p) >= 1",
			),
		);
		if (found === undefined) throw new Error("No check of the edit");
		return found;
	});
	const names = sent.constraints.map((each) => each.name.toLowerCase());
	expect(new Set(names).size).toBe(names.length);
});

test("a description holding NUL is refused in the form and over a range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await openPanelOn("gas_cap");

	// Act
	fireEvent.change(within(panel()).getByLabelText("description"), {
		target: { value: "bad\u0000" },
	});

	// Assert
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await user.click(apply);
	expect(
		await within(panel()).findByText(
			"A description cannot hold the NUL character",
		),
	).toBeVisible();
	await user.click(within(panel()).getByRole("button", { name: "Cancel" }));
	await user.click(cell("wind_share", "description"));
	await user.paste("bad\u0000");
	expect(
		within(await screen.findByRole("list", { name: "Not written" })).getByText(
			"A description cannot hold the NUL character",
		),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a name typed into its cell is stripped of the whitespace the API strips, NEL among it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.dblClick(cell("wind_share", "name"));
	const name = await screen.findByRole("textbox", { name: "Name" });

	// Act
	fireEvent.change(name, { target: { value: "wind_min\u0085" } });
	await user.keyboard("{Enter}");

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([
			update("wind_share", { name: "wind_min" }, { name: "wind_share" }),
		]),
	);
});

test("a clear says nothing when every cell is written", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "description"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toHaveLength(1),
	);
	expect(screen.queryByText(/^Cleared/)).not.toBeInTheDocument();
	await act(async () => draftsSettled());
	expect(screen.queryByText(/not written/)).not.toBeInTheDocument();
});

const STALE_ADD = { ...COAL, name: "gas_cap", id: "c9" };

test("a saved row whose name a stale draft also adds offers no cell edit, and its panel says why it is read only", async () => {
	// Arrange
	storeDraft([], [STALE_ADD], "v6");
	await open();

	// Act
	await userEvent.dblClick(cell("gas_cap", "description"));

	// Assert
	expect(
		screen.queryByRole("textbox", { name: "Description of gas_cap" }),
	).not.toBeInTheDocument();
	fireEvent.doubleClick(cell("gas_cap", "expression"));
	const opened = await screen.findByRole("region", { name: /^gas_cap/ });
	expect(opened).toHaveTextContent(
		"Your draft adds another constraint of this name. Rename or delete the one it adds, or move your changes to the latest version.",
	);
	expect(
		within(opened).getByRole("textbox", { name: "expression" }),
	).toHaveAttribute("readonly");
	expect(
		within(opened).queryByRole("button", { name: "Apply to draft" }),
	).not.toBeInTheDocument();
});

test("a saved row whose name a stale draft also adds is not deleted in its place", async () => {
	// Arrange
	storeDraft([], [STALE_ADD], "v6");
	await open();

	// Act
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("gas_cap", "name"),
	});
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: "Delete 1 custom constraint",
		}),
	);

	// Assert
	expect(
		await screen.findByText(
			"gas_cap was not deleted: Your draft adds another constraint of this name. Rename or delete the one it adds, or move your changes to the latest version.",
		),
	).toBeVisible();
	expect((await stored())?.constraints).toEqual([STALE_ADD]);
});

test("a paste over another tab's delete it has not heard of writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "description"));
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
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

	// Act
	await user.paste("first");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(screen.queryByText("Pasted into 1 cell")).not.toBeInTheDocument();
	expect((await stored())?.constraints).toEqual([
		expect.objectContaining({ op: "delete", name: "wind_share" }),
	]);
});

test("a paste counts only the cells it changed, not one whose value another tab already stored", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "description"));
	const theirs = update(
		"gas_cap",
		{ description: "second" },
		{ description: "" },
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		constraints: [theirs],
		series: {},
		stamp: "another-tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await waitFor(() =>
		expect(cell("gas_cap", "description")).toHaveTextContent("second"),
	);

	// Act
	await user.paste("first\nsecond");

	// Assert
	expect(await screen.findByText("Pasted into 1 cell")).toBeVisible();
	expect((await stored())?.constraints).toEqual([
		theirs,
		update(
			"wind_share",
			{ description: "first" },
			{ description: "At least 40% of demand from wind" },
		),
	]);
});

test("a paste over another tab's draft it has not heard of writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "description"));
	const theirs = update(
		"gas_cap",
		{ description: "second" },
		{ description: "" },
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		constraints: [theirs],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await user.paste("first\nsecond");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect((await stored())?.constraints).toEqual([theirs]);
});

test("a paste on an added row another tab renamed, before this tab hears of it, writes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft([], [COAL]);
	await open();
	await user.click(
		await screen.findByTestId(gridTestId.cell("c:c1", "description")),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		constraints: [{ ...COAL, name: "coal_zero" }],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await user.paste("No coal");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect((await stored())?.constraints).toEqual([
		{ ...COAL, name: "coal_zero" },
	]);
});

test("a paste on an added row that another tab replaced with an add of its name changes neither", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft([], [COAL]);
	await open();
	await user.click(
		await screen.findByTestId(gridTestId.cell("c:c1", "description")),
	);
	const theirs = {
		...COAL,
		id: "c2",
		body: { expression: "sum(Generator.p) <= 5" },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		constraints: [theirs],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await user.paste("No coal");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect((await stored())?.constraints).toEqual([theirs]);
});

test("a name the API keeps apart, a leading U+FEFF, is taken beside its plain spelling", async () => {
	// Arrange
	await open();
	await addInPanel();

	// Act
	fireEvent.change(within(panel()).getByLabelText("Name"), {
		target: { value: "﻿gas_cap" },
	});
	await typeExpression("sum(Generator.p) <= 1");

	const add = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	await userEvent.click(add);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toMatchObject([
			{ op: "create", name: "\ufeffgas_cap" },
		]),
	);
});

test("Cancel on a Duplicate of an added row puts focus back in the grid", async () => {
	// Arrange
	storeDraft([], [COAL]);
	await open();
	await screen.findByTestId(gridTestId.cell("c:c1", "name"));
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("c:c1", "name"),
	});
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Duplicate…" }),
	);

	// Act
	await userEvent.click(
		within(panel()).getByRole("button", { name: "Cancel" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			document.activeElement?.closest("[role=grid], [role=treegrid]"),
		).not.toBeNull(),
	);
});

test("Shift+F10 on a name opens its menu, and Edit… from the keyboard focuses the panel's expression", async () => {
	// Arrange
	await open();
	act(() => cell("gas_cap", "name").focus());

	// Act
	await userEvent.keyboard("{Shift>}{F10}{/Shift}");
	const menu = await screen.findByRole("menu");
	await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
	const edit = await screen.findByRole("menuitem", { name: "Edit…" });
	act(() => edit.focus());
	await userEvent.keyboard("{Enter}");

	// Assert
	const opened = await screen.findByRole("form", { name: "Edit gas_cap" });
	await waitFor(() =>
		expect(
			within(opened).getByRole("textbox", { name: "expression" }),
		).toHaveFocus(),
	);
});

test("a name of U+FEFF alone, which the API takes, is taken", async () => {
	// Arrange
	await open();
	await addInPanel();

	// Act
	fireEvent.change(within(panel()).getByLabelText("Name"), {
		target: { value: "\ufeff" },
	});
	await typeExpression("sum(Generator.p) <= 1");

	const add = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	await userEvent.click(add);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toMatchObject([
			{ op: "create", name: "\ufeff" },
		]),
	);
});

test("a rename Apply over another tab's write it has not heard of leaves the filter as it was", async () => {
	// Arrange
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"gas",
	);
	await openPanelOn("gas_cap");
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "gas_max");
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	anotherTabAdds("GAS_MAX");

	// Act
	await userEvent.click(apply);

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(screen.getByRole("searchbox", { name: "Filter rows" })).toHaveValue(
		"gas",
	);
});

test("Cancel on Add in a panel from an empty grid puts focus on the Add button", async () => {
	// Arrange
	arrange({ supportsConstraints: true, constraints: [] });
	await renderWithRouter({ initialLocation: PAGE });
	const add = await screen.findByRole("button", {
		name: "Add custom constraint",
	});
	await addInPanel();

	// Act
	await userEvent.click(
		within(panel()).getByRole("button", { name: "Cancel" }),
	);

	// Assert
	await waitFor(() => expect(add).toHaveFocus());
});

test("an Apply stored after the filter changed keeps the filter as typed, and focus in it", async () => {
	// Arrange
	await open();
	await openPanelOn("gas_cap");
	await typeExpression("sum(Generator.p_nom) <= 2500");
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	const release = holdIndexedDbWrites();

	// Act
	await userEvent.click(apply);
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"wind",
	);
	act(() => release());

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toHaveLength(1),
	);
	await act(async () => draftsSettled());
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	expect(filter).toHaveValue("wind");
	expect(filter).toHaveFocus();
});

const bar = () => within(screen.getByRole("toolbar", { name: "Selected" }));

async function tick(row: string) {
	await userEvent.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox(row)),
	);
}

test("Add a row adds New custom constraint 1 to the draft, its empty Expression marked as required", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add custom constraints" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add a row" }),
	);

	// Assert
	const name = await findAdded("New custom constraint 1");
	expect(name).toHaveTextContent("Added in your draft");
	expect(
		await findAdded("New custom constraint 1", "expression"),
	).toHaveTextContent("Expression is required.");
	expect((await stored())?.constraints).toEqual([
		{
			op: "create",
			type: "custom_constraints",
			name: "New custom constraint 1",
			id: expect.any(String),
			body: { expression: "" },
		},
	]);
});

test("Add a row under the grid numbers each new constraint past the names in use, ignoring case", async () => {
	// Arrange
	storeDraft(
		[],
		[
			{
				op: "update",
				type: "custom_constraints",
				name: "gas_cap",
				patch: { name: "NEW CUSTOM CONSTRAINT 1" },
				before: { name: "gas_cap" },
			},
		],
	);
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add a row" }));

	// Assert
	expect(await findAdded("New custom constraint 2")).toBeVisible();
});

test.each([
	["a blank name", "  ", "Enter a name"],
	[
		"a name holding NUL",
		"gas\u0000cap",
		"A name cannot hold the NUL character",
	],
])("%s is refused in its cell", async (_, typed, why) => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.dblClick(cell("wind_share", "name"));
	const name = await screen.findByRole("textbox", { name: "Name" });

	// Act
	fireEvent.change(name, { target: { value: typed } });
	await user.keyboard("{Enter}");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(why);
	expect(await stored()).toBeUndefined();
});

test("Edit and Duplicate in the selection bar open the constraint panel on the one ticked row", async () => {
	// Arrange
	await open();
	await tick("gas_cap");

	// Act
	await userEvent.click(bar().getByRole("button", { name: "Edit" }));

	// Assert
	expect(
		await screen.findByRole("form", { name: "Edit gas_cap" }),
	).toBeVisible();
	await userEvent.click(bar().getByRole("button", { name: "Duplicate" }));
	expect(within(panel()).getByLabelText("Name")).toHaveValue("gas_cap 2");
});

describe("Export selected", () => {
	const downloads = captureDownloads();

	test("writes the ticked constraints as CSV", async () => {
		// Arrange
		await open();
		await tick("gas_cap");

		// Act
		await userEvent.click(bar().getByRole("button", { name: "Export" }));

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe("custom_constraints-selected.csv");
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"name","expression","value","slack","dual","binding","description"',
			'"gas_cap","sum(Generator.p_nom) <= 2000","","","","",""',
		]);
	});
});

test("a paste, a clear or a fill down into Name renames nothing, and a paste lists each cell as not written", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "name"));

	// Act
	await user.paste("wind_min\ngas_min");

	// Assert
	expect(await screen.findByText("2 cells not written")).toBeVisible();
	expect(
		within(screen.getByRole("list", { name: "Not written" })).getAllByText(
			"name can't be written",
		),
	).toHaveLength(2);
	await user.click(cell("wind_share", "name"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Delete}");
	await user.keyboard("{Control>}d{/Control}");
	expect(await stored()).toBeUndefined();
	expect(cell("wind_share", "name")).toHaveTextContent("wind_share");
	expect(cell("gas_cap", "name")).toHaveTextContent("gas_cap");
});

test("a name typed into its cell keeps a leading U+FEFF, which the API keeps", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.dblClick(cell("wind_share", "name"));
	const name = await screen.findByRole("textbox", { name: "Name" });

	// Act
	fireEvent.change(name, { target: { value: "\uFEFFwind" } });
	await user.keyboard("{Enter}");

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([
			update("wind_share", { name: "\uFEFFwind" }, { name: "wind_share" }),
		]),
	);
});

test("a row added with no expression is left out of the check, so another constraint's Apply goes through", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add a row" }));
	await findAdded("New custom constraint 1");
	await openPanelOn("gas_cap");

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
	expect(checks.at(-1)?.constraints.map(({ name }) => name)).not.toContain(
		"New custom constraint 1",
	);
});

test("an Add in a panel that lands has the main Add open the panel next", async () => {
	// Arrange
	await open();
	await addInPanel();
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	await typeExpression('sum(Generator[carrier="coal"].p) == 0');
	const apply = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);
	await findAdded("coal_out");
	await act(async () => draftsSettled());

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Add custom constraint" }),
	);

	// Assert
	expect(
		await screen.findByRole("form", { name: "Add custom constraints" }),
	).toBeVisible();
});

test("an Add in a panel not yet stored leaves the main Add adding a row", async () => {
	// Arrange
	await open();
	await addInPanel();
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	await typeExpression('sum(Generator[carrier="coal"].p) == 0');
	const apply = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	const release = holdIndexedDbWrites();
	onTestFinished(release);
	await userEvent.click(apply);
	await findAdded("coal_out");
	const held = panel();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Add custom constraint" }),
	);

	// Assert
	expect(await findAdded("New custom constraint 1")).toBeVisible();
	expect(screen.getAllByRole("form")).toEqual([held]);
	expect(held).toHaveAttribute("aria-busy", "true");
});

test("a paste onto rows the draft deletes says so in one toast, not one a cell", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft(
		[],
		["wind_share", "gas_cap"].map((name) => ({
			op: "delete",
			type: "custom_constraints",
			name,
			cascade: false,
			referrers: [],
		})),
	);
	await open();
	await user.click(cell("wind_share", "description"));

	// Act
	await user.paste("first\nsecond");

	// Assert
	expect(await screen.findByText("2 cells not written")).toBeVisible();
	expect(screen.queryByText(/was not changed/)).not.toBeInTheDocument();
	expect(
		within(screen.getByRole("list", { name: "Not written" })).getAllByText(
			"Deleted",
		),
	).toHaveLength(2);
});

test("a paste this browser would not store still says what it wrote, with its Undo", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "description"));
	const allow = refuseIndexedDbWrites();
	onTestFinished(allow);

	// Act
	await user.paste("first");

	// Assert
	const toast = (await screen.findByText("Pasted into 1 cell")).closest(
		"[data-slot=toast]",
	) as HTMLElement;
	expect(within(toast).getByRole("button", { name: "Undo" })).toBeVisible();
});

test("a paste that changes nothing, a blank over an empty description, says nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("gas_cap", "description"));

	// Act
	await user.paste(" ");
	await act(async () => draftsSettled());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(screen.queryByText(/Pasted into/)).not.toBeInTheDocument();
	expect(await stored()).toBeUndefined();
});

test("a rename Apply this browser would not store leaves the filter as it was", async () => {
	// Arrange
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"gas",
	);
	await openPanelOn("gas_cap");
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "thermal_cap");
	const apply = within(panel()).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	const allow = refuseIndexedDbWrites();
	onTestFinished(allow);

	// Act
	await userEvent.click(apply);
	await act(async () => draftsSettled().catch(() => {}));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(screen.getByRole("searchbox", { name: "Filter rows" })).toHaveValue(
		"gas",
	);
});

test("a paste every cell of which is refused leaves no cells selected", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft(
		[],
		["wind_share", "gas_cap"].map((name) => ({
			op: "delete",
			type: "custom_constraints",
			name,
			cascade: false,
			referrers: [],
		})),
	);
	await open();
	await user.click(cell("wind_share", "description"));

	// Act
	await user.paste("first\nsecond");

	// Assert
	expect(await screen.findByText("2 cells not written")).toBeVisible();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
	expect(
		["wind_share", "gas_cap"].map((row) =>
			cell(row, "description").classList.contains("data-grid-range"),
		),
	).toEqual([false, false]);
});

test("of two pastes made while the first waits to be stored, only the last offers Undo", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const release = holdIndexedDbWrites();
	await user.click(cell("wind_share", "description"));
	await user.paste("first\nsecond");
	await user.click(cell("wind_share", "description"));
	await user.paste("third");

	// Act
	release();
	await act(async () => draftsSettled());

	// Assert
	const offersUndo = async (title: string) =>
		within(
			(await screen.findByText(title)).closest(
				"[data-slot=toast]",
			) as HTMLElement,
		).queryByRole("button", { name: "Undo" }) !== null;
	expect(await offersUndo("Pasted into 2 cells")).toBe(false);
	expect(await offersUndo("Pasted into 1 cell")).toBe(true);
});

test("Ctrl+Enter over Expression and Description writes the description and lists the expression the instant check refuses", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("gas_cap", "expression"));
	await user.keyboard(
		"{Shift>}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{/Shift}{Enter}",
	);
	const description = await screen.findByRole("textbox", {
		name: "Description of gas_cap",
	});

	// Act
	await user.type(description, "Cap{Control>}{Enter}{/Control}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(
		within(screen.getByRole("list", { name: "Not written" })).getByText(
			"Expected `==`, `<=` or `>=`, but found the end.",
		),
	).toBeVisible();
	expect((await stored())?.constraints).toEqual([
		update("gas_cap", { description: "Cap" }, { description: "" }),
	]);
});

test("a paste stored after the page is left says nothing there", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const release = holdIndexedDbWrites();
	await user.click(cell("wind_share", "description"));
	await user.paste("first");
	await user.click(
		within(
			screen.getByRole("navigation", { name: "Component types" }),
		).getByRole("link", { name: /^Generators/ }),
	);
	await screen.findByRole("heading", { level: 1, name: /^Generators/ });

	// Act
	release();
	await act(async () => draftsSettled());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(screen.queryByText(/Pasted into/)).not.toBeInTheDocument();
});

test("a paste refused in part selects only the cells it wrote", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft(
		[],
		[
			{
				op: "delete",
				type: "custom_constraints",
				name: "gas_cap",
				cascade: false,
				referrers: [],
			},
		],
	);
	await open();
	await user.click(cell("wind_share", "description"));

	// Act
	await user.paste("first\nsecond");

	// Assert
	expect(await screen.findByText("Pasted into 1 cell")).toBeVisible();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
	expect(
		["wind_share", "gas_cap"].map((row) =>
			cell(row, "description").classList.contains("data-grid-range"),
		),
	).toEqual([true, false]);
	expect(cell("gas_cap", "description")).not.toHaveFocus();
});

test("a paste stored after focus moved to Filter rows leaves focus there", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const release = holdIndexedDbWrites();
	onTestFinished(release);
	await user.click(cell("wind_share", "description"));
	await user.paste("first");
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	await user.click(filter);

	// Act
	release();
	await act(async () => draftsSettled());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

	// Assert
	expect(filter).toHaveFocus();
});

test("a paste stored after the page is left still lists the cells it did not write", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("wind_share", "expression"));
	const release = holdIndexedDbWrites();
	onTestFinished(release);
	await user.paste("sum(Generator.p <= 1\t\t\t\t\tfirst");
	await user.click(
		within(
			screen.getByRole("navigation", { name: "Component types" }),
		).getByRole("link", { name: /^Generators/ }),
	);
	await screen.findByRole("heading", { level: 1, name: /^Generators/ });

	// Act
	release();

	// Assert
	expect(await screen.findByText("5 cells not written")).toBeVisible();
	expect(screen.queryByText(/Pasted into/)).not.toBeInTheDocument();
});

test("Revert over renamed names puts each name back, in one change", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft(
		[],
		[
			update("wind_share", { name: "wind_min" }, { name: "wind_share" }),
			update("gas_cap", { name: "gas_max" }, { name: "gas_cap" }),
		],
	);
	await open();
	await user.click(cell("wind_share", "name"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.pointer({ keys: "[MouseRight]", target: cell("gas_cap", "name") });
	await user.click(
		await screen.findByRole("menuitem", { name: "Revert 2 cells" }),
	);

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
	expect(cell("wind_share", "name")).toHaveTextContent("wind_share");
	expect(cell("gas_cap", "name")).toHaveTextContent("gas_cap");
});

test("an Add in a panel on a list narrowed to some constraints shows and focuses the new one", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}?only=wind_share`,
	});
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
	await addInPanel();
	const name = within(panel()).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	await typeExpression('sum(Generator[carrier="coal"].p) == 0');
	const apply = within(panel()).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(apply).toBeEnabled());

	// Act
	await userEvent.click(apply);

	// Assert
	await waitFor(async () => expect(await findAdded("coal_out")).toHaveFocus());
	expect(router.history.location.search).not.toContain("only");
});
