import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getListFrameworkComponentTypesMockHandler,
	getListFrameworkStandardTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { storeDraft, storedDraft } from "#/test/draft";
import { tree } from "#/test/explorer";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	fieldReference,
	network,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import { holdIndexedDbWrites, refuseIndexedDbWrites } from "#/test/indexed-db";
import { renderComponentGrid } from "#/test/networks";
import { fireEvent, screen, userEvent, waitFor, within } from "#/test/render";
import { server } from "#/test/server";
import { draftKey, draftsSettled } from "./draft/store";

const DESCRIPTIONS: Record<string, ComponentTypeDescription> = {
	generators: componentTypeDescription("Generator", "generators", {
		fields: [
			field("bus", {
				display_name: "Bus",
				value_type: "string",
				required: true,
				references: fieldReference("Bus"),
			}),
			field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
			field("p_nom_max", {
				display_name: "P Nom Max",
				unit: "MW",
				default: "Infinity",
			}),
			field("marginal_cost", {
				display_name: "Marginal Cost",
				unit: "currency/MWh",
				default: 0,
			}),
		],
	}),
	buses: componentTypeDescription("Bus", "buses", {
		fields: [field("v_nom", { display_name: "V Nom", unit: "kV", default: 1 })],
		referenced_by: [
			{
				component_type: "Generator",
				field: "bus",
				pattern: null,
			},
			{
				component_type: "Line",
				field: "bus0",
				pattern: null,
			},
		],
	}),
	lines: componentTypeDescription("Line", "lines", {
		fields: [
			field("bus0", {
				display_name: "Bus0",
				value_type: "string",
				required: true,
				references: fieldReference("Bus"),
			}),
			field("type", {
				display_name: "Type",
				value_type: "string",
				default: "",
				references: fieldReference("LineType", {
					strength: "advisory",
					also_catalogue: true,
				}),
			}),
			field("carrier", {
				display_name: "Carrier",
				value_type: "string",
				default: "",
				references: {
					kind: "attribute",
					component_types: [],
					type_from_field: null,
					component_type: "Carrier",
					strength: null,
					also_catalogue: false,
				},
			}),
		],
	}),
};

const ROWS: Record<string, ComponentBody[]> = {
	generators: [
		component("Generator", "ES1-solar", {
			bus: "ES1",
			p_nom: 4200,
			p_nom_max: 5000,
		}),
		component("Generator", "ES1-ccgt", {
			bus: "ES1",
			p_nom: 3300,
			marginal_cost: 61,
		}),
	],
	buses: [
		component("Bus", "ES1", { v_nom: 380 }),
		component("Bus", "ES2", { v_nom: 380 }),
		component("Bus", "ES3", { v_nom: 220 }),
	],
	lines: [
		component("Line", "L1", { bus0: "ES1", type: "my-type", carrier: "AC" }),
		component("Line", "L2", { bus0: "ES2" }),
	],
	line_types: [component("LineType", "my-type")],
};

const IBERIA = network("Iberia 2035", "iberia-base", {
	version_id: "v-8",
	component_counts: { generators: 2, buses: 3, lines: 2, line_types: 1 },
});

function arrange() {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetNetworkMockHandler(IBERIA),
		getListNetworksMockHandler(networkPage([IBERIA])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Line", "lines"),
				componentTypeSummary("LineType", "line_types"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			HttpResponse.json(
				DESCRIPTIONS[String(params.type)] ??
					componentTypeDescription("LineType", "line_types"),
			),
		),
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ params }) =>
				HttpResponse.json(componentPage(ROWS[String(params.type)] ?? [])),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		getListFrameworkStandardTypesMockHandler({
			items: [{ name: "Al/St 240/40", values: {} }],
		}),
	);
}

async function cell(row: string, column: string) {
	return screen.findByTestId(gridTestId.cell(row, column));
}

async function editCell(
	row: string,
	column: string,
	label: string,
	text: string,
) {
	await userEvent.dblClick(await cell(row, column));
	const input = await screen.findByRole("textbox", { name: label });
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

function draftBar() {
	return screen.queryByRole("region", { name: "Draft" });
}

afterEach(() => {
	delete (document as { caretPositionFromPoint?: unknown })
		.caretPositionFromPoint;
	vi.restoreAllMocks();
});

test("a cell edit joins the draft, survives a remount, and the bar counts it", async () => {
	// Arrange
	arrange();
	const { unmount } = await renderComponentGrid();

	// Act
	await editCell("ES1-ccgt", "p_nom", "P Nom", "3450");
	unmount();
	await renderComponentGrid();

	// Assert
	expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("3,450");
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(within(bar).getByText("1 unsaved change")).toBeInTheDocument();
	expect(bar).toHaveTextContent("Generator ×1");
	expect(storedDraft()).toEqual({
		baseVersion: "v-8",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 3450 },
				before: { p_nom: 3300 },
			},
		],
	});
});

test("editing a cell back to its saved value takes it out of the draft", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await editCell("ES1-ccgt", "p_nom", "P Nom", "3450");
	await screen.findByRole("region", { name: "Draft" });

	// Act
	await editCell("ES1-ccgt", "p_nom", "P Nom", "3300");

	// Assert
	await waitFor(() => expect(draftBar()).not.toBeInTheDocument());
	expect(storedDraft()).toBeNull();
});

test("a changed cell is marked and its Revert takes it out of the draft", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await editCell("ES1-ccgt", "marginal_cost", "Marginal Cost", "58.4");

	// Act
	await waitFor(async () =>
		expect(await cell("ES1-ccgt", "marginal_cost")).toHaveClass(
			"bg-warning-accent/25",
		),
	);
	await userEvent.click(
		within(await cell("ES1-ccgt", "marginal_cost")).getByRole("button", {
			name: "Revert Marginal Cost",
		}),
	);

	// Assert
	await waitFor(() => expect(draftBar()).not.toBeInTheDocument());
	expect(await cell("ES1-ccgt", "marginal_cost")).toHaveTextContent("61");
	expect(await cell("ES1-ccgt", "marginal_cost")).not.toHaveClass(
		"bg-warning-accent/25",
	);
});

test("a value that does not parse as its field's type stays in the editor with the reason", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	await editCell("ES1-ccgt", "p_nom", "P Nom", "lots");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent("Enter a number.");
	expect(screen.getByLabelText("P Nom")).toHaveValue("lots");
	expect(draftBar()).not.toBeInTheDocument();
	expect(storedDraft()).toBeNull();
});

test("typing over a selected number cell replaces its value", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const user = userEvent.setup();
	await user.click(await cell("ES1-ccgt", "p_nom"));

	// Act
	await user.keyboard("75{Enter}");

	// Assert
	await waitFor(() =>
		expect(storedDraft().entries[0].patch).toEqual({ p_nom: 75 }),
	);
	expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("75");
});

function clickLands(cellElement: HTMLElement, offset: number) {
	const text = document
		.createTreeWalker(cellElement, NodeFilter.SHOW_TEXT)
		.nextNode() as Text;
	Object.assign(document, {
		caretPositionFromPoint: () => ({ offsetNode: text, offset }),
	});
}

test("a double-click opens the editor with the caret where the person clicked", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const target = await cell("ES1-ccgt", "p_nom");
	clickLands(target, 2);

	// Act
	await userEvent.dblClick(target);

	// Assert
	const input = await screen.findByRole<HTMLInputElement>("textbox", {
		name: "P Nom",
	});
	expect(input).toHaveFocus();
	expect(input).toHaveValue("3300");
	expect([input.selectionStart, input.selectionEnd]).toEqual([2, 2]);
});

test("Enter opens the editor with the whole value selected", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.click(await cell("ES1-ccgt", "p_nom"));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	const input = await screen.findByRole<HTMLInputElement>("textbox", {
		name: "P Nom",
	});
	expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
});

test("an Enter that confirms a composed character keeps the editor open", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.dblClick(await cell("ES1-ccgt", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P Nom" });
	await userEvent.clear(input);
	await userEvent.type(input, "500");

	// Act
	fireEvent.keyDown(input, { key: "Enter", isComposing: true });

	// Assert
	expect(screen.getByLabelText("P Nom")).toHaveValue("500");
	expect(storedDraft()).toBeNull();
});

test.each(["0x10", "0b1", "0o7"])(
	"a float refuses %s, which is not decimal",
	async (text) => {
		// Arrange
		arrange();
		await renderComponentGrid();

		// Act
		await editCell("ES1-ccgt", "p_nom", "P Nom", text);

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Enter a number.",
		);
		expect(storedDraft()).toBeNull();
	},
);

test("a float whose default is not finite takes Infinity", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	await editCell("ES1-solar", "p_nom_max", "P Nom Max", "-Infinity");

	// Assert
	await waitFor(async () =>
		expect(await cell("ES1-solar", "p_nom_max")).toHaveTextContent("-Infinity"),
	);
	expect(storedDraft().entries[0].patch).toEqual({ p_nom_max: "-Infinity" });
});

test("emptying a cell resets it to the default its placeholder names", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.dblClick(await cell("ES1-ccgt", "marginal_cost"));
	const input = await screen.findByRole("textbox", { name: "Marginal Cost" });

	// Act
	await userEvent.clear(input);
	await userEvent.type(input, "{Enter}");

	// Assert
	expect(input).toHaveAttribute("placeholder", "default 0");
	await waitFor(async () =>
		expect(
			within(await cell("ES1-ccgt", "marginal_cost")).getByText("0"),
		).toHaveClass("italic"),
	);
	expect(storedDraft().entries[0].patch).toEqual({ marginal_cost: null });
});

test("emptying a cell set to its default's value shows the default again", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await editCell("ES1-ccgt", "marginal_cost", "Marginal Cost", "0");
	await waitFor(async () =>
		expect(
			within(await cell("ES1-ccgt", "marginal_cost")).getByText("0"),
		).not.toHaveClass("italic"),
	);

	// Act
	await userEvent.dblClick(await cell("ES1-ccgt", "marginal_cost"));
	await userEvent.clear(
		await screen.findByRole("textbox", { name: "Marginal Cost" }),
	);
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(storedDraft().entries[0].patch).toEqual({ marginal_cost: null }),
	);
	await waitFor(async () =>
		expect(
			within(await cell("ES1-ccgt", "marginal_cost")).getByText("0"),
		).toHaveClass("italic"),
	);
});

test("clicking away from a cell's editor keeps the edit", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.dblClick(await cell("ES1-ccgt", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P Nom" });
	await userEvent.clear(input);
	await userEvent.type(input, "3450");

	// Act
	await userEvent.click(await cell("ES1-solar", "bus"));

	// Assert
	await waitFor(() =>
		expect(storedDraft()?.entries[0]?.patch).toEqual({ p_nom: 3450 }),
	);
	expect(
		screen.queryByRole("textbox", { name: "P Nom" }),
	).not.toBeInTheDocument();
});

test("clicking outside the grid closes a reference picker", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.dblClick(await cell("ES1-ccgt", "bus"));
	await screen.findByRole("combobox", { name: "Find a name for Bus" });

	// Act
	await userEvent.click(screen.getByRole("heading", { level: 1 }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("combobox", { name: "Find a name for Bus" }),
		).not.toBeInTheDocument(),
	);
	expect(storedDraft()).toBeNull();
});

test("Escape leaves a cell as it was", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.dblClick(await cell("ES1-ccgt", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P Nom" });
	await userEvent.clear(input);
	await userEvent.type(input, "3450");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "P Nom" }),
		).not.toBeInTheDocument(),
	);
	expect(storedDraft()).toBeNull();
	expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("3,300");
});

test("a reference picker lists the target type's names as the draft leaves them", async () => {
	// Arrange
	arrange();
	storeDraft([
		{ op: "create", type: "buses", name: "ES9", body: {} },
		{ op: "delete", type: "buses", name: "ES2", cascade: false, referrers: [] },
	]);
	await renderComponentGrid();

	// Act
	await userEvent.dblClick(await cell("ES1-ccgt", "bus"));

	// Assert
	const group = await screen.findByRole("group", { name: "Bus (3)" });
	expect(
		within(group)
			.getAllByRole("option")
			.map((option) => option.textContent),
	).toEqual(["ES1", "ES3", "ES9"]);
	await userEvent.click(within(group).getByRole("option", { name: "ES3" }));
	await waitFor(async () =>
		expect(await cell("ES1-ccgt", "bus")).toHaveTextContent("ES3"),
	);
	expect(screen.getByRole("region", { name: "Draft" })).toHaveTextContent(
		"Generator ×1",
	);
});

test("a field that may name a standard type also lists the framework's", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("lines");

	// Act
	await userEvent.dblClick(await cell("L1", "type"));

	// Assert
	expect(
		within(
			await screen.findByRole("group", { name: "LineType (1)" }),
		).getByRole("option", { name: "my-type" }),
	).toBeInTheDocument();
	await userEvent.click(
		within(
			await screen.findByRole("group", { name: "Standard types (1)" }),
		).getByRole("option", { name: "Al/St 240/40" }),
	);
	await waitFor(async () =>
		expect(await cell("L1", "type")).toHaveTextContent("Al/St 240/40"),
	);
});

test("a reference picker's reset names a default it can show, and not NaN", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/frameworks/:framework/component-types/lines", () =>
			HttpResponse.json(
				componentTypeDescription("Line", "lines", {
					fields: [
						field("bus0", {
							display_name: "Bus0",
							value_type: "string",
							required: true,
							references: fieldReference("Bus"),
						}),
						field("type", {
							display_name: "Type",
							value_type: "string",
							default: "NaN",
							references: fieldReference("LineType", {
								strength: "advisory",
								also_catalogue: true,
							}),
						}),
					],
				}),
			),
		),
	);
	await renderComponentGrid("lines");

	// Act
	await userEvent.dblClick(await cell("L1", "type"));

	// Assert
	expect(
		await screen.findByRole("option", { name: "Reset to default" }),
	).toBeInTheDocument();
});

test("a rename rewrites a draft reference to the old name", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { bus: "ES3" },
			before: { bus: "ES1" },
		},
	]);
	const { unmount } = await renderComponentGrid("buses");

	// Act
	await editCell("ES3", "name", "Name", "ES3-north");
	await waitFor(async () =>
		expect(await cell("ES3", "name")).toHaveTextContent("ES3-north"),
	);
	unmount();
	await renderComponentGrid("generators");

	// Assert
	expect(await cell("ES1-ccgt", "bus")).toHaveTextContent("ES3-north");
	expect(
		within(screen.getByRole("region", { name: "Draft" })).getByText(
			"2 unsaved changes",
		),
	).toBeInTheDocument();
});

test("a rename rewrites each member its referrer's family pattern matches", async () => {
	// Arrange
	arrange();
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Line", "lines"),
				componentTypeSummary("LineType", "line_types"),
				componentTypeSummary("Link", "links"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/buses", () =>
			HttpResponse.json(
				componentTypeDescription("Bus", "buses", {
					fields: [
						field("v_nom", { display_name: "V Nom", unit: "kV", default: 1 }),
					],
					referenced_by: [
						{
							component_type: "Link",
							field: "bus",
							pattern: String.raw`^bus(?:[2-9]|[1-9]\d+|\[[^\]]+\])(?![\s\S])`,
						},
					],
				}),
			),
		),
	);
	storeDraft([
		{
			op: "create",
			type: "links",
			name: "ES3-link",
			body: { bus2: "ES3", "bus[nodes=north]": "ES3", busy: "ES3" },
		},
	]);
	await renderComponentGrid("buses");

	// Act
	await editCell("ES3", "name", "Name", "ES3-north");

	// Assert
	await waitFor(() =>
		expect(storedDraft().entries).toContainEqual({
			op: "create",
			type: "links",
			name: "ES3-link",
			body: {
				bus2: "ES3-north",
				"bus[nodes=north]": "ES3-north",
				busy: "ES3",
			},
		}),
	);
});

test("a rename onto a name in use stays in the editor with the reason", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("buses");

	// Act
	await editCell("ES3", "name", "Name", "ES1");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"ES1 is already in use.",
	);
	expect(storedDraft()).toBeNull();
});

test("created rows come first and deleted rows are struck through", async () => {
	// Arrange
	arrange();
	storeDraft([
		{ op: "delete", type: "buses", name: "ES2", cascade: false, referrers: [] },
		{ op: "create", type: "buses", name: "ES9", body: { v_nom: 110 } },
	]);

	// Act
	await renderComponentGrid("buses");

	// Assert
	const created = await screen.findByTestId(gridTestId.rowNode("ES9"));
	expect(created.getAttribute("row-index")).toBe("0");
	expect(created).toHaveClass("[&_.ag-cell]:bg-success/10");
	expect(screen.getByTestId(gridTestId.rowNode("ES2"))).toHaveClass(
		"[&_.ag-cell]:line-through",
	);
});

test("Discard lists the changes it will revert, as Save does", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 1 },
			before: { p_nom: 3300 },
		},
		{
			op: "create",
			type: "generators",
			name: "ES1-wind",
			body: { bus: "ES1" },
		},
	]);
	await renderComponentGrid();

	// Act
	await userEvent.click(
		within(await screen.findByRole("region", { name: "Draft" })).getByRole(
			"button",
			{ name: "Discard" },
		),
	);

	// Assert
	const changes = within(
		within(await screen.findByRole("alertdialog")).getByRole("list", {
			name: "Changes to discard",
		}),
	);
	expect(
		changes.getAllByRole("listitem").map((item) => item.textContent),
	).toEqual([
		"updateGenerator ES1-ccgtp_nom 3,300 → 1",
		"createGenerator ES1-wind1 fields set",
	]);
});

test("Discard asks first, then empties the draft", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 1 },
			before: { p_nom: 3300 },
		},
	]);
	await renderComponentGrid();

	// Act
	await userEvent.click(
		within(await screen.findByRole("region", { name: "Draft" })).getByRole(
			"button",
			{ name: "Discard" },
		),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Discard changes",
		}),
	);

	// Assert
	await waitFor(() => expect(draftBar()).not.toBeInTheDocument());
	expect(storedDraft()).toBeNull();
	expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("3,300");
});

test("Discard keeps its dialog open until the stored draft is emptied", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 1 },
			before: { p_nom: 3300 },
		},
	]);
	await renderComponentGrid();
	await userEvent.click(
		within(await screen.findByRole("region", { name: "Draft" })).getByRole(
			"button",
			{ name: "Discard" },
		),
	);
	const dialog = await screen.findByRole("alertdialog");
	const release = holdIndexedDbWrites();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.getByRole("alertdialog")).toBe(dialog);
	expect(
		within(dialog).getByRole("button", { name: "Keep editing" }),
	).toBeDisabled();
	expect(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	).toBeDisabled();
	expect(storedDraft()).not.toBeNull();
	release();
	await waitFor(() =>
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
	);
	expect(storedDraft()).toBeNull();
	expect(draftBar()).not.toBeInTheDocument();
});

test("a Discard the browser will not store still empties the draft, and says so", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 1 },
			before: { p_nom: 3300 },
		},
	]);
	await renderComponentGrid();
	await userEvent.click(
		within(await screen.findByRole("region", { name: "Draft" })).getByRole(
			"button",
			{ name: "Discard" },
		),
	);
	refuseIndexedDbWrites();

	// Act
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Discard changes",
		}),
	);

	// Assert
	expect(
		await screen.findByText("This browser would not store your draft."),
	).toBeInTheDocument();
	await waitFor(() =>
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
	);
	expect(draftBar()).not.toBeInTheDocument();
});

test("leaving the page asks first only while a draft write is not yet stored", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const release = holdIndexedDbWrites();
	await editCell("ES1-ccgt", "p_nom", "P Nom", "3450");

	// Act
	const whilePending = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(whilePending);
	release();
	await draftsSettled();
	const onceStored = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(onceStored);

	// Assert
	expect(whilePending.defaultPrevented).toBe(true);
	expect(onceStored.defaultPrevented).toBe(false);
});

test("after Discard, the next edit does not reopen the discard dialog", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 1 },
			before: { p_nom: 3300 },
		},
	]);
	await renderComponentGrid();
	await userEvent.click(
		within(await screen.findByRole("region", { name: "Draft" })).getByRole(
			"button",
			{ name: "Discard" },
		),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Discard changes",
		}),
	);
	await waitFor(() => expect(draftBar()).not.toBeInTheDocument());

	// Act
	await editCell("ES1-ccgt", "p_nom", "P Nom", "3450");

	// Assert
	await screen.findByRole("region", { name: "Draft" });
	expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

test("the tree marks a network with a draft and each type it changes", async () => {
	// Arrange
	arrange();
	storeDraft([{ op: "create", type: "buses", name: "ES9", body: {} }]);

	// Act
	await renderComponentGrid();

	// Assert
	const types = await waitFor(() =>
		tree().getByRole("list", { name: "iberia-base types" }),
	);
	expect(
		within(types).getByRole("link", { name: /^Bus/ }),
	).toHaveAccessibleName(/unsaved changes/);
	expect(
		within(types).getByRole("link", { name: /^Generator/ }),
	).not.toHaveAccessibleName(/unsaved changes/);
	expect(
		tree().getByRole("link", { name: "iberia-base, unsaved changes" }),
	).toBeInTheDocument();
});

test("an editable reference cell's dropdown opens its picker, and the pick joins the draft", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	await userEvent.click(
		within(await cell("ES1-ccgt", "bus")).getByRole("button", {
			name: "Choose Bus for ES1-ccgt",
		}),
	);
	await userEvent.click(
		within(await screen.findByRole("group", { name: "Bus (3)" })).getByRole(
			"option",
			{ name: "ES3" },
		),
	);

	// Assert
	await waitFor(async () =>
		expect(await cell("ES1-ccgt", "bus")).toHaveTextContent("ES3"),
	);
	expect(storedDraft().entries).toEqual([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { bus: "ES3" },
			before: { bus: "ES1" },
		},
	]);
});

test("a reference cell with no value still has its dropdown", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid("lines");

	// Assert
	expect(
		within(await cell("L2", "type")).getByRole("button", {
			name: "Choose Type for L2",
		}),
	).toBeInTheDocument();
});

test("clicking a reference's name goes to its type, not the picker", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	await userEvent.click(
		within(await cell("ES1-ccgt", "bus")).getByRole("link", { name: "ES1" }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: /^Bus/ }),
	).toBeInTheDocument();
	expect(screen.queryByRole("group", { name: "Bus (3)" })).toBeNull();
});

test("a reference that cannot be picked has no dropdown", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "delete",
			type: "generators",
			name: "ES1-solar",
			cascade: false,
			referrers: [],
		},
	]);

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		within(await cell("ES1-solar", "bus")).queryByRole("button"),
	).toBeNull();
	expect(
		within(await cell("ES1-ccgt", "bus")).getByRole("button", {
			name: "Choose Bus for ES1-ccgt",
		}),
	).toBeInTheDocument();
});

test("an attribute reference has no dropdown", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid("lines");

	// Assert
	expect(await cell("L1", "carrier")).toHaveTextContent("AC");
	expect(within(await cell("L1", "carrier")).queryByRole("button")).toBeNull();
});

test("Reset returns every changed cell of a row and takes it out of the draft", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 1, marginal_cost: 2 },
			before: { p_nom: 3300, marginal_cost: 61 },
		},
		{
			op: "update",
			type: "generators",
			name: "ES1-solar",
			patch: { p_nom: 4000 },
			before: { p_nom: 4200 },
		},
	]);
	await renderComponentGrid();
	expect(
		within(await screen.findByRole("region", { name: "Draft" })).getByText(
			"2 unsaved changes",
		),
	).toBeInTheDocument();

	// Act
	await userEvent.click(
		within(await cell("ES1-ccgt", "actions")).getByRole("button", {
			name: "Reset ES1-ccgt",
		}),
	);

	// Assert
	await waitFor(async () =>
		expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("3,300"),
	);
	expect(await cell("ES1-ccgt", "marginal_cost")).toHaveTextContent("61");
	expect(
		within(screen.getByRole("region", { name: "Draft" })).getByText(
			"1 unsaved change",
		),
	).toBeInTheDocument();
	expect(storedDraft().entries).toEqual([
		{
			op: "update",
			type: "generators",
			name: "ES1-solar",
			patch: { p_nom: 4000 },
			before: { p_nom: 4200 },
		},
	]);
});

test("only a changed row has Reset: not an unchanged, created or deleted one", async () => {
	// Arrange
	arrange();
	storeDraft([
		{ op: "create", type: "buses", name: "ES9", body: {} },
		{ op: "delete", type: "buses", name: "ES2", cascade: false, referrers: [] },
		{
			op: "update",
			type: "buses",
			name: "ES3",
			patch: { v_nom: 110 },
			before: { v_nom: 220 },
		},
	]);

	// Act
	await renderComponentGrid("buses");

	// Assert
	expect(
		within(await cell("ES3", "actions")).getByRole("button", {
			name: "Reset ES3",
		}),
	).toBeInTheDocument();
	for (const row of ["ES1", "ES2", "ES9"]) {
		expect(
			within(await cell(row, "actions")).queryByRole("button", {
				name: `Reset ${row}`,
			}),
		).toBeNull();
	}
});

test("a renamed row's Reset restores its old name and the references to it", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "buses",
			name: "ES3",
			patch: { name: "ES3-north", v_nom: 110 },
			before: { name: "ES3", v_nom: 220 },
		},
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { bus: "ES3-north" },
			before: { bus: "ES1" },
		},
	]);
	await renderComponentGrid("buses");
	expect(await cell("ES3", "name")).toHaveTextContent("ES3-north");

	// Act
	await userEvent.click(
		within(await cell("ES3", "actions")).getByRole("button", {
			name: "Reset ES3",
		}),
	);

	// Assert
	await waitFor(async () =>
		expect(await cell("ES3", "name")).toHaveTextContent(/^ES3$/),
	);
	expect(await cell("ES3", "v_nom")).toHaveTextContent("220");
	expect(storedDraft().entries).toEqual([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { bus: "ES3" },
			before: { bus: "ES1" },
		},
	]);
});

test("storage that throws does not stop an edit joining the draft", async () => {
	// Arrange
	arrange();
	const getItem = Storage.prototype.getItem;
	const setItem = Storage.prototype.setItem;
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
		this: Storage,
		key,
	) {
		if (key === draftKey("Iberia 2035", "iberia-base")) {
			throw new DOMException("denied", "SecurityError");
		}
		return getItem.call(this, key);
	});
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
		this: Storage,
		key,
		value,
	) {
		if (key === draftKey("Iberia 2035", "iberia-base")) {
			throw new DOMException("denied", "SecurityError");
		}
		setItem.call(this, key, value);
	});
	await renderComponentGrid("lines");

	// Act
	await userEvent.dblClick(await cell("L1", "type"));
	await userEvent.click(
		await screen.findByRole("option", { name: "Al/St 240/40" }),
	);

	// Assert
	expect(
		await screen.findByRole("region", { name: "Draft" }),
	).toHaveTextContent("1 unsaved change");
	expect(await cell("L1", "type")).toHaveTextContent("Al/St 240/40");
});
