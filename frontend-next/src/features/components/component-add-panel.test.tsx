import type { QueryClient } from "@tanstack/react-query";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentPage,
	ComponentTypeDescription,
	FieldDescription,
	IncomingReference,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetNetworkSeriesIndexMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useAddWay } from "@/features/components/use-add-way";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	forgetLoadedDrafts,
	updateDraft,
} from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, field, GENERIC, NETWORK, PYPSA } from "@/test/components";
import {
	holdIndexedDbWrites,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const KEY = draftKey("gb", "zonal");

const BUS_REFERENCE: FieldDescription["references"] = {
	kind: "component",
	component_types: ["Bus"],
	type_from_field: null,
	component_type: null,
	strength: "required",
	also_catalogue: false,
};

const FIELDS: FieldDescription[] = [
	{
		...field("bus", { value_type: "string", required: true, rank: 1 }),
		references: BUS_REFERENCE,
	},
	{
		...field("carrier", { value_type: "string", rank: 2 }),
		references: {
			...BUS_REFERENCE,
			component_types: ["Carrier"],
			strength: "advisory",
		} as FieldDescription["references"],
	},
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("efficiency", { group: "operation", default: 1 }),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
];

const CONSTRAINT_FIELDS: FieldDescription[] = [
	field("type", { value_type: "string", default: "primary_energy", rank: 1 }),
	field("sense", { value_type: "string", default: "==", rank: 2 }),
	field("constant", { default: 0, rank: 3 }),
];

const GENERATORS = [
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 1600 },
	{ component_type: "Generator", name: "Z2 wind", bus: "Z2", p_nom: 900 },
] as ComponentBody[];

const BUSES = [
	{ component_type: "Bus", name: "Z1" },
	{ component_type: "Bus", name: "Z2" },
] as ComponentBody[];

const FIELDS_BY_TYPE: Record<string, FieldDescription[]> = {
	generators: FIELDS,
	global_constraints: CONSTRAINT_FIELDS,
	stores: FIELDS,
};

const ROWS: Record<string, ComponentBody[]> = {
	generators: GENERATORS,
	buses: BUSES,
	carriers: [{ component_type: "Carrier", name: "gas" }] as ComponentBody[],
	global_constraints: [],
	stores: [],
};

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: FIELDS_BY_TYPE,
		rows: ROWS,
		series: { generators: { p_max_pu: { "Z1 gas": 24 } } },
	});
});

// What `arrange` answers, for an override that answers only some requests itself.
function rowsPage(type: unknown, version = "v7"): ComponentPage {
	const items = ROWS[String(type)] ?? [];
	return {
		version_id: version,
		items,
		total: items.length,
		limit: null,
		offset: 0,
	};
}

function described(
	type: unknown,
	fields = FIELDS_BY_TYPE,
	referencedBy: Record<string, IncomingReference[]> = {},
): ComponentTypeDescription {
	const token = String(type);
	const summary = PYPSA.find((each) => each.url_token === token);
	return {
		component_type: summary?.component_type ?? "Unknown",
		url_token: token,
		display: summary?.display ?? GENERIC,
		fields: fields[token] ?? [],
		port_families: [],
		referenced_by: referencedBy[token] ?? [],
	};
}

const BOOM = { type: "about:blank", title: "Boom", status: 500 };

async function open(path = `${NETWORK}/components/generators`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(
		gridTestId.cell("Z1 gas", "name"),
		{},
		{ timeout: 5000 },
	);
	return rendered;
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

async function openPanel() {
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
	return within(await screen.findByRole("form", { name: "Add generators" }));
}

async function setText(
	panel: ReturnType<typeof within>,
	label: string,
	text: string,
) {
	const input = panel.getByLabelText(label, { exact: false });
	await userEvent.clear(input);
	await userEvent.type(input, text);
}

async function pickBus(panel: ReturnType<typeof within>, bus: string) {
	const input = panel.getByRole("combobox", { name: /^Bus/ });
	await userEvent.clear(input);
	await userEvent.type(input, bus);
	await userEvent.keyboard("{Escape}");
}

const create = (name: string, body: object) => ({
	op: "create",
	type: "generators",
	name,
	body,
});

test("Add in a panel… adds each name to the draft with the fields it shares", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	expect(panel.getByLabelText("Names", { exact: false })).toHaveValue(
		"New generator 1",
	);

	// Act
	await setText(panel, "Names", "G1{Enter}G2");
	await pickBus(panel, "Z1");
	await setText(panel, "P nom", "50");
	await userEvent.click(
		panel.getByRole("button", { name: "Add 2 generators to draft" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			create("G1", { bus: "Z1", p_nom: 50 }),
			create("G2", { bus: "Z1", p_nom: 50 }),
		],
	});
	expect(
		await screen.findByText("Added 2 generators to your draft."),
	).toBeVisible();
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
	await waitFor(() => expect(cell("G1", "bus")).toHaveTextContent("Z1"));
});

test("one Undo takes back everything the panel added", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "Names", "G1{Enter}G2");
	await pickBus(panel, "Z1");
	await userEvent.click(
		panel.getByRole("button", { name: "Add 2 generators to draft" }),
	);
	await screen.findByTestId(gridTestId.cell("G2", "name"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	expect(await stored()).toBeUndefined();
});

test("a required field left empty keeps the panel open with its reason", async () => {
	// Arrange
	await open();
	const panel = await openPanel();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByText("Bus is required.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a failed Add opens a folded section holding the error and focuses the field", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await userEvent.click(panel.getByRole("button", { name: "Required" }));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByRole("button", { name: "Required" })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	expect(panel.getByText("Bus is required.")).toBeVisible();
	expect(panel.getByRole("combobox", { name: /^Bus/ })).toHaveFocus();
});

test("a failed Add in a folded Capacity shows its error and focuses the field", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	await setText(panel, "P nom", "abc");
	await userEvent.click(panel.getByRole("button", { name: "Capacity" }));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByRole("button", { name: "Capacity" })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	expect(panel.getByRole("textbox", { name: /P nom/ })).toBeVisible();
	expect(panel.getByRole("textbox", { name: /P nom/ })).toHaveFocus();
});

test("one failed Add shows every error, including an untouched required field", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "P nom", "abc");
	await userEvent.click(panel.getByRole("button", { name: "Required" }));
	await userEvent.click(panel.getByRole("button", { name: "Capacity" }));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByText("Bus is required.")).toBeVisible();
	expect(panel.getByRole("textbox", { name: /P nom/ })).toBeVisible();
	expect(
		panel.getByRole("textbox", { name: /P nom/ }),
	).toHaveAccessibleDescription(/Enter a number/);
	expect(panel.getByRole("combobox", { name: /^Bus/ })).toHaveFocus();
	expect(screen.getByRole("form", { name: "Add generators" })).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Escape in a closed reference list keeps the value and asks to discard", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	const bus = panel.getByRole("combobox", { name: /^Bus/ });
	await userEvent.click(bus);
	await screen.findByRole("listbox");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	expect(
		screen.queryByRole("dialog", { name: "Discard your input?" }),
	).toBeNull();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Discard your input?" }),
	).toBeVisible();
	expect(bus).toHaveValue("Z1");
});

test("Escape on an expanded section heading asks to discard input, while an open list's Escape only closes the list", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "P nom", "50");
	const bus = panel.getByRole("combobox", { name: /^Bus/ });
	await userEvent.type(bus, "Z");
	await screen.findByRole("listbox");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	expect(
		screen.queryByRole("dialog", { name: "Discard your input?" }),
	).toBeNull();
	expect(screen.getByRole("form", { name: "Add generators" })).toBeVisible();

	// Act
	const heading = panel.getByRole("button", { name: "Required" });
	expect(heading).toHaveAttribute("aria-expanded", "true");
	act(() => heading.focus());
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Discard your input?" }),
	).toBeVisible();
});

test("Reset to default hands focus back to the switch", async () => {
	// Arrange
	arrange({ fields: { generators: [...FIELDS, COMMITTABLE] }, rows: ROWS });
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	await userEvent.click(panel.getByRole("switch", { name: /Committable/ }));
	await userEvent.keyboard("{Tab}");
	expect(
		panel.getByRole("button", { name: "Reset to default (False)" }),
	).toHaveFocus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(panel.getByRole("switch", { name: /Committable/ })).toHaveFocus();
});

test("a carrier the draft recoloured shows its draft colour beside the name", async () => {
	// Arrange
	await open();
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				...draft.entries,
				{
					op: "update",
					type: "carriers",
					name: "gas",
					patch: { color: "#abcdef" },
					before: { color: null },
				},
			],
		}));
	});
	await stored();
	const panel = await openPanel();

	// Act
	const carrier = await panel.findByRole("combobox", { name: /^Carrier/ });
	await userEvent.type(carrier, "gas");

	// Assert
	await waitFor(() =>
		expect(
			carrier
				.closest('[data-slot="input-group"]')
				?.querySelector(".rounded-full"),
		).toHaveStyle({ backgroundColor: "#abcdef" }),
	);
});

const COMMITTABLE = field("committable", {
	value_type: "bool",
	default: false,
	rank: 4,
});
const REQUIRED_FLAG = field("required_flag", {
	value_type: "bool",
	required: true,
	rank: 5,
});

test("a true/false field is a switch, with Reset to default while it holds a value", async () => {
	// Arrange
	arrange({ fields: { generators: [...FIELDS, COMMITTABLE] }, rows: ROWS });
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");

	// Act
	await userEvent.click(panel.getByRole("switch", { name: /Committable/ }));

	// Assert
	expect(panel.getByRole("switch", { name: /Committable/ })).toBeChecked();
	await userEvent.click(
		panel.getByRole("button", { name: "Reset to default (False)" }),
	);
	expect(panel.queryByRole("button", { name: /Reset to default/ })).toBeNull();
	expect(panel.getByRole("switch", { name: /Committable/ })).not.toBeChecked();
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	const draft = (await stored()) as { entries: { body: object }[] };
	expect(draft.entries[0]?.body).not.toHaveProperty("committable");
});

test("turning a true/false field on stores it as true in the draft", async () => {
	// Arrange
	arrange({ fields: { generators: [...FIELDS, COMMITTABLE] }, rows: ROWS });
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");

	// Act
	await userEvent.click(panel.getByRole("switch", { name: /Committable/ }));
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	const draft = (await stored()) as { entries: { body: object }[] };
	expect(draft.entries[0]?.body).toMatchObject({ committable: true });
});

test("a required true/false field shows Not set until it is touched", async () => {
	// Arrange
	arrange({
		fields: { generators: [...FIELDS, REQUIRED_FLAG] },
		rows: ROWS,
	});
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByText("Not set")).toBeVisible();
	expect(
		panel.getByRole("switch", { name: /Required flag/ }),
	).not.toBeChecked();
	expect(
		panel.getByRole("switch", { name: /Required flag/ }),
	).toHaveAccessibleDescription(/Not set/);
	expect(panel.getByText("Required flag is required.")).toBeVisible();
	expect(await stored()).toBeUndefined();
	await userEvent.click(panel.getByRole("switch", { name: /Required flag/ }));
	expect(panel.queryByText("Not set")).toBeNull();
	expect(panel.getByRole("switch", { name: /Required flag/ })).toBeChecked();
});

test("a name in use, or listed twice, is refused", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");

	// Act
	await setText(panel, "Names", "Z1 gas{Enter}G1{Enter}G1");
	await userEvent.click(
		panel.getByRole("button", { name: "Add 3 generators to draft" }),
	);

	// Assert
	expect(panel.getByText("Z1 gas is already in use.")).toBeVisible();
	expect(panel.getByText("G1 is listed twice.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

// Every field in FIELDS is one the panel offers.
const FIELDS_COUNT = FIELDS.length;

function sectionNames(panel: ReturnType<typeof within>) {
	return panel
		.getAllByRole("region")
		.map(
			(section: HTMLElement) =>
				document.getElementById(section.getAttribute("aria-labelledby") ?? "")
					?.textContent,
		);
}

test("required fields come first, then the groups, and Show all N fields shows the rest", async () => {
	// Arrange
	await open();

	// Act
	const panel = await openPanel();

	// Assert
	expect(sectionNames(panel)).toEqual([
		"Required",
		"Basics",
		"Capacity",
		"Operation",
	]);
	const section = (name: string) => within(panel.getByRole("region", { name }));
	expect(section("Required").getByText("Bus")).toBeVisible();
	expect(section("Basics").queryByText("Bus")).toBeNull();
	expect(panel.queryByLabelText("Efficiency", { exact: false })).toBeNull();
	await userEvent.click(
		panel.getByRole("button", { name: `Show all ${FIELDS_COUNT} fields` }),
	);
	expect(panel.getByLabelText("Efficiency", { exact: false })).toBeVisible();
});

test("Duplicate of a row holding a hidden field's value shows that field in its group, with Show all still offered", async () => {
	// Arrange
	arrange({
		fields: FIELDS_BY_TYPE,
		rows: {
			...ROWS,
			generators: [
				{ ...GENERATORS[0], efficiency: 0.4 } as ComponentBody,
				...GENERATORS.slice(1),
			],
		},
	});
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	await userEvent.click(
		within(await screen.findByRole("dialog", { name: "Columns" })).getByRole(
			"checkbox",
			{ name: "Show Efficiency" },
		),
	);
	await userEvent.keyboard("{Escape}");

	// Act
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Duplicate…",
		}),
	);

	// Assert
	const panel = within(
		await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
	);
	const operation = within(panel.getByRole("region", { name: "Operation" }));
	expect(operation.getByLabelText("Efficiency", { exact: false })).toHaveValue(
		"0.4",
	);
	expect(panel.getByRole("button", { name: /^Show all/ })).toBeVisible();
});

const headerOf = (panel: ReturnType<typeof within>, title: string) => {
	const heading = panel.getByRole("heading", { name: title });
	return {
		title: heading.textContent,
		glyph: heading.parentElement?.querySelector("svg") != null,
		badge: panel.queryByText("Generator") !== null,
	};
};

test("the header shows the type's glyph, the title and the type badge in Add, Duplicate and Edit", async () => {
	// Arrange
	await open();

	// Act
	const added = await openPanel();
	const addHeader = headerOf(added, "Add generators");
	await userEvent.click(added.getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Duplicate…",
		}),
	);
	const duplicated = within(
		await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
	);
	const duplicateHeader = headerOf(duplicated, "Duplicate Z1 gas");
	await userEvent.click(duplicated.getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const editHeader = headerOf(
		within(await screen.findByRole("form", { name: "Edit Z1 gas" })),
		"Edit Z1 gas",
	);

	// Assert
	expect([addHeader, duplicateHeader, editHeader]).toEqual([
		{ title: "Add generators", glyph: true, badge: true },
		{ title: "Duplicate Z1 gas", glyph: true, badge: true },
		{ title: "Edit Z1 gas", glyph: true, badge: true },
	]);
});

test("?add opens the panel, and closing it takes ?add off the address", async () => {
	// Arrange
	const { router } = await open(`${NETWORK}/components/generators?add=true`);
	const panel = within(
		await screen.findByRole("form", { name: "Add generators" }),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));

	// Assert
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("add"),
	);
});

test("closing a panel with input asks first", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "P nom", "50");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Close" }));

	// Assert
	const ask = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	await userEvent.click(within(ask).getByRole("button", { name: "Discard" }));
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
});

test("the main click repeats the way this browser last added, after a reload", async () => {
	// Arrange
	const first = await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull(),
	);
	first.unmount();
	forgetLoadedDrafts();
	const remembered = localStorage.getItem("conductor:add-way") ?? "";
	act(() => useAddWay.setState(useAddWay.getInitialState(), true));
	localStorage.setItem("conductor:add-way", remembered);
	await act(() => useAddWay.persist.rehydrate());
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(
		await screen.findByRole("form", { name: "Add generators" }),
	).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [create("New generator 1", { bus: "Z1" })],
	});
});

test("Add a row from the menu makes the main click add a row again", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add a row" }),
	);
	await screen.findByTestId(gridTestId.cell("New generator 1", "name"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	await screen.findByTestId(gridTestId.cell("New generator 2", "name"));
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
});

test("Duplicate in the selection bar opens the panel on the ticked row and adds its copy", async () => {
	// Arrange
	await open();
	await userEvent.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 gas")),
	);

	// Act
	await userEvent.click(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Duplicate" },
		),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
	);
	expect(panel.getByText("Series are not copied: P max pu.")).toBeVisible();
	expect(panel.getByLabelText("Names", { exact: false })).toHaveValue(
		"Z1 gas 2",
	);
	expect(panel.getByRole("combobox", { name: /^Bus/ })).toHaveValue("Z1");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [create("Z1 gas 2", { bus: "Z1", p_nom: 1600 })],
	});
});

test("Duplicate in the bar waits for exactly one ticked row", async () => {
	// Arrange
	await open();
	const box = (row: string) =>
		screen.getByTestId(gridTestId.selectionColumnCheckbox(row));

	// Act
	await userEvent.click(box("Z1 gas"));
	await userEvent.click(box("Z2 wind"));

	// Assert
	expect(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Duplicate" },
		),
	).toBeDisabled();
});

test("Edit… in the range menu opens the panel on the row and applies its changes", async () => {
	// Arrange
	await open();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("Z1 gas", "p_nom"),
	});
	const menu = within(await screen.findByRole("menu"));
	expect(menu.getByRole("menuitem", { name: "Duplicate…" })).toBeVisible();

	// Act
	await userEvent.click(menu.getByRole("menuitem", { name: "Edit…" }));
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	expect(
		panel.getByText("Series are not edited here: P max pu."),
	).toBeVisible();
	await setText(panel, "P nom", "2000");
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
		],
	});
	expect(screen.queryByRole("form", { name: "Edit Z1 gas" })).toBeNull();
});

test("Ctrl/⌘D on one row duplicates nothing", async () => {
	// Arrange
	await open();
	await userEvent.click(cell("Z1 gas", "p_nom"));

	// Act
	await userEvent.keyboard("{Control>}d{/Control}");
	await userEvent.keyboard("{Meta>}d{/Meta}");

	// Assert
	expect(screen.queryByRole("form", { name: /^Duplicate/ })).toBeNull();
	expect(await stored()).toBeUndefined();
});

test("a CO2 limit left at == warns that it holds emissions at the constant", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/global_constraints?add=true`,
	});

	// Act
	const panel = within(
		await screen.findByRole(
			"form",
			{ name: "Add global constraints" },
			{ timeout: 5000 },
		),
	);

	// Assert
	expect(
		panel.getByText(
			"With == the total is held at the constant; a cap needs <=.",
		),
	).toBeVisible();
	await setText(panel, "Sense", "<=");
	expect(
		panel.queryByText(
			"With == the total is held at the constant; a cap needs <=.",
		),
	).toBeNull();
});

const LINK_FAMILIES = {
	links: [
		{
			name: "bus",
			base: "bus1",
			input: true,
			pattern: "^bus(?:[2-9]|[1-9]\\d+)$",
			members: "",
			references: null,
		},
		{
			name: "efficiency",
			base: "efficiency",
			input: true,
			pattern: "^efficiency(?:[2-9]|[1-9]\\d+)$",
			members: "",
			references: null,
		},
	],
};

function arrangeLinks() {
	arrange({
		fields: {
			links: [
				field("bus0", { value_type: "string", required: true, rank: 1 }),
				field("bus1", { value_type: "string", required: true, rank: 2 }),
				field("efficiency", { default: 1, rank: 3 }),
			],
		},
		families: LINK_FAMILIES,
		rows: {
			links: [
				{
					component_type: "Link",
					name: "L1",
					bus0: "Z1",
					bus1: "Z2",
					bus2: "Z3",
					efficiency: 0.9,
					efficiency2: 0.5,
				},
			] as ComponentBody[],
		},
	});
}

async function rangeMenu(row: string, column: string) {
	await userEvent.pointer({ keys: "[MouseRight]", target: cell(row, column) });
	return within(await screen.findByRole("menu"));
}

test("Duplicate keeps a port family's numbered members, and Edit shows them", async () => {
	// Arrange
	arrangeLinks();
	await renderWithRouter({ initialLocation: `${NETWORK}/components/links` });
	await screen.findByTestId(
		gridTestId.cell("L1", "name"),
		{},
		{ timeout: 5000 },
	);
	const menu = await rangeMenu("L1", "bus0");

	// Act
	await userEvent.click(menu.getByRole("menuitem", { name: "Duplicate…" }));
	const panel = within(
		await screen.findByRole("form", { name: "Duplicate L1" }),
	);
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "create",
				type: "links",
				name: "L1 2",
				body: { bus2: "Z3", efficiency2: 0.5 },
			},
		],
	});
	const edit = await rangeMenu("L1", "bus0");
	await userEvent.click(edit.getByRole("menuitem", { name: "Edit…" }));
	const editing = within(await screen.findByRole("form", { name: "Edit L1" }));
	expect(editing.getByLabelText(/bus2/)).toHaveValue("Z3");
});

test("Apply on a row the draft no longer holds keeps the panel open and says so", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await screen.findByTestId(gridTestId.cell("New generator 1", "name"));
	await userEvent.click(
		(await rangeMenu("New generator 1", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit New generator 1" }),
	);
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("New generator 1", "name")),
		).toBeNull(),
	);

	// Act
	await pickBus(panel, "Z1");
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(await panel.findByRole("alert")).toHaveTextContent(
		"New generator 1 is no longer in the draft, so nothing was applied.",
	);
	expect(await stored()).toBeUndefined();
});

test("a rename with field changes is one draft change, which one Undo takes back", async () => {
	// Arrange
	await open();
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	await setText(panel, "Name", "Z1 ocgt");
	await setText(panel, "P nom", "2000");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Edit Z1 gas" })).toBeNull(),
	);
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				name: "Z1 gas",
				patch: { name: "Z1 ocgt", p_nom: 2000 },
			},
		],
	});
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	expect(await stored()).toBeUndefined();
});

test("a required reference must name a listed component, and an advisory one warns", async () => {
	// Arrange
	await open();
	const panel = await openPanel();

	// Act
	await pickBus(panel, "Z9");
	const carrier = panel.getByRole("combobox", { name: /^Carrier/ });
	await userEvent.type(carrier, "coal");
	await userEvent.keyboard("{Escape}");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await panel.findByText("No bus named Z9.")).toBeVisible();
	expect(
		panel.getByText("No carrier named coal; saving will warn, not refuse."),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
	await pickBus(panel, "Z1");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	expect(await stored()).toMatchObject({
		entries: [create("New generator 1", { bus: "Z1", carrier: "coal" })],
	});
});

test("an error is the field's description", async () => {
	// Arrange
	await open();
	const panel = await openPanel();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(
		panel.getByRole("combobox", { name: /^Bus/ }),
	).toHaveAccessibleDescription("Bus is required.");
	expect(
		panel.getByLabelText("Names", { exact: false }),
	).toHaveAccessibleDescription("One per line, up to 100.");
});

test("a refused write settles the panel at once", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	refuseIndexedDbWrites();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull(),
	);
	expect(cell("New generator 1", "bus")).toHaveTextContent("Z1");
});

test("a slow add cannot close the panel opened after it", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	const release = holdIndexedDbWrites();
	onTestFinished(release);
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Duplicate…",
		}),
	);
	const ask = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	await userEvent.click(within(ask).getByRole("button", { name: "Discard" }));
	await screen.findByRole("form", { name: "Duplicate Z1 gas" });

	// Act
	release();
	await act(() => draftsSettled());

	// Assert
	expect(screen.getByRole("form", { name: "Duplicate Z1 gas" })).toBeVisible();
});

test("an add the draft takes back before it lands keeps the panel open and says so", async () => {
	// Arrange
	await open();
	const release = holdIndexedDbWrites();
	onTestFinished(release);
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await screen.findByTestId(gridTestId.cell("New generator 1", "name"));
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	release();
	await act(() => draftsSettled());

	// Assert
	expect(
		await panel.findByText(
			"The draft changed before this was added, so nothing was added.",
		),
	).toBeVisible();
});

test("replacing a panel that holds input asks first", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "P nom", "50");

	// Act
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const ask = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	await userEvent.click(
		within(ask).getByRole("button", { name: "Keep editing" }),
	);

	// Assert
	expect(panel.getByLabelText("P nom", { exact: false })).toHaveValue("50");
	expect(screen.queryByRole("form", { name: "Edit Z1 gas" })).toBeNull();
});

test("leaving for another type with input in the panel asks first", async () => {
	// Arrange
	const { router } = await open();
	const panel = await openPanel();
	await setText(panel, "P nom", "50");

	// Act
	await userEvent.click(
		within(
			screen.getByRole("navigation", { name: "Component types" }),
		).getByRole("link", { name: /^Loads/ }),
	);
	const ask = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	await userEvent.click(within(ask).getByRole("button", { name: "Discard" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/components/loads`),
	);
});

test("a panel add clears the filter and focuses the first new row", async () => {
	// Arrange
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"Z1",
	);
	const panel = await openPanel();
	await setText(panel, "Names", "G1{Enter}G2");
	await pickBus(panel, "Z1");

	// Act
	await userEvent.click(
		panel.getByRole("button", { name: "Add 2 generators to draft" }),
	);

	// Assert
	await waitFor(() => expect(cell("G1", "name")).toHaveFocus());
	expect(screen.getByRole("searchbox", { name: "Filter rows" })).toHaveValue(
		"",
	);
});

test("closing a ?add panel replaces the address and keeps the rest as typed", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators?only=1e3&add=true`,
	});
	const panel = within(
		await screen.findByRole(
			"form",
			{ name: "Add generators" },
			{ timeout: 5000 },
		),
	);
	const steps = router.history.length;

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() => expect(router.history.location.search).toBe("?only=1e3"));
	expect(router.history.length).toBe(steps);
});

test("an empty type's Add a row makes the main click add a row", async () => {
	// Arrange
	act(() => useAddWay.setState({ way: "panel" }));
	await renderWithRouter({ initialLocation: `${NETWORK}/components/stores` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a row" }, { timeout: 5000 }),
	);
	await screen.findByTestId(gridTestId.cell("New store 1", "name"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add store" }));

	// Assert
	await screen.findByTestId(gridTestId.cell("New store 2", "name"));
	expect(screen.queryByRole("form", { name: "Add stores" })).toBeNull();
});

test("the names box selects its text only the first time it takes focus", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	const names = panel.getByLabelText("Names", { exact: false });
	await userEvent.click(panel.getByLabelText("P nom", { exact: false }));

	// Act
	await userEvent.click(names);
	await userEvent.keyboard("x");

	// Assert
	expect(names).toHaveValue("New generator 1x");
});

test("the panel keeps room for the selection bar", async () => {
	// Arrange
	await open();
	await openPanel();

	// Act
	await userEvent.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 gas")),
	);

	// Assert
	expect(
		screen.getByRole("form", { name: "Add generators" }).closest("section"),
	).toHaveClass("pb-20");
});

test("a field whose name holds brackets is read and written under its own name", async () => {
	// Arrange
	const dimensioned = "cost_flow_cap[costs=monetary]";
	arrange({
		fields: {
			generators: [...FIELDS, field(dimensioned, { default: 0, rank: 4 })],
		},
		rows: {
			generators: [{ ...GENERATORS[0], [dimensioned]: 5 }] as ComponentBody[],
			buses: BUSES,
		},
	});
	await open();
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	const input = panel.getByLabelText(/cost_flow_cap/);
	expect(input).toHaveValue("5");

	// Act
	await userEvent.clear(input);
	await userEvent.type(input, "7");
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [{ op: "update", name: "Z1 gas", patch: { [dimensioned]: 7 } }],
	});
});

test("asking for the panel already open, with no input, changes nothing", async () => {
	// Arrange
	await open();
	const edit = async () =>
		userEvent.click(
			(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
				name: "Edit…",
			}),
		);
	await edit();
	const form = await screen.findByRole("form", { name: "Edit Z1 gas" });

	// Act
	await edit();

	// Assert
	expect(
		screen.queryByRole("dialog", { name: "Discard your input?" }),
	).toBeNull();
	expect(screen.getByRole("form", { name: "Edit Z1 gas" })).toBe(form);
});

test("a panel reopened after its input was discarded starts afresh, and guards new input", async () => {
	// Arrange
	await open();
	const edit = async () =>
		userEvent.click(
			(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
				name: "Edit…",
			}),
		);
	const discard = async () =>
		userEvent.click(
			within(
				await screen.findByRole("dialog", { name: "Discard your input?" }),
			).getByRole("button", { name: "Discard" }),
		);
	await edit();
	let panel = within(await screen.findByRole("form", { name: "Edit Z1 gas" }));
	await setText(panel, "P nom", "2000");
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));
	await discard();

	// Act
	await edit();

	// Assert
	panel = within(await screen.findByRole("form", { name: "Edit Z1 gas" }));
	expect(panel.getByLabelText("P nom", { exact: false })).toHaveValue("1600");
	await setText(panel, "P nom", "3000");
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));
	expect(
		await screen.findByRole("dialog", { name: "Discard your input?" }),
	).toBeVisible();
});

test("an add from ?only and ?add takes both off the address, so the new row shows", async () => {
	// Arrange
	const { router } = await open(
		`${NETWORK}/components/generators?only=Z1%20gas&add=true`,
	);
	const panel = within(
		await screen.findByRole("form", { name: "Add generators" }),
	);
	await setText(panel, "Names", "G1");
	await pickBus(panel, "Z1");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	await screen.findByTestId(gridTestId.cell("G1", "name"));
	await waitFor(() => expect(router.history.location.search).toBe(""));
});

test("a required reference waits while its names are read", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(async ({ params }) => {
			if (params.type === "buses") await delay("infinite");
			return rowsPage(params.type);
		}),
	);
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await panel.findByText("Reading the bus names…")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a failed read of a reference's names shows the error and Try again", async () => {
	// Arrange
	let fail = true;
	server.use(
		getListComponentsMockHandler(({ params }) => {
			if (params.type === "buses" && fail)
				throw HttpResponse.json(BOOM, { status: 500 });
			return rowsPage(params.type);
		}),
	);
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	expect(
		await panel.findByText("The bus names could not be read."),
	).toBeVisible();
	fail = false;

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Try again" }));
	await waitFor(() =>
		expect(panel.queryByText("The bus names could not be read.")).toBeNull(),
	);
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [create("New generator 1", { bus: "Z1" })],
	});
});

test("leaving the page asks while the panel holds input", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	const leave = () => {
		const event = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(event);
		return event.defaultPrevented;
	};
	expect(leave()).toBe(false);

	// Act
	await setText(panel, "P nom", "50");

	// Assert
	expect(leave()).toBe(true);
});

test("a replaced panel's late add leaves the next panel's focus and filter alone", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	const release = holdIndexedDbWrites();
	onTestFinished(release);
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Duplicate…",
		}),
	);
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);
	const next = within(
		await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
	);
	const names = next.getByLabelText("Names", { exact: false });
	await userEvent.click(names);

	// Act
	release();
	await act(() => draftsSettled());

	// Assert
	expect(names).toHaveFocus();
});

test("the panel takes no input while its add is pending", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	const release = holdIndexedDbWrites();
	onTestFinished(release);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByRole("button", { name: "Add to draft" })).toBeDisabled();
	expect(panel.getByRole("button", { name: "Cancel" })).toBeDisabled();
	expect(panel.getByRole("button", { name: "Close" })).toBeDisabled();
	expect(panel.getByLabelText("Names", { exact: false })).toBeDisabled();
});

test("Cancel returns focus to the grid", async () => {
	// Arrange
	await open();
	const panel = await openPanel();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(
			document.activeElement?.closest("[role=grid], [role=treegrid]"),
		).not.toBeNull(),
	);
});

test("Escape closes the panel, asking first when it holds input", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "P nom", "50");

	// Act
	await userEvent.keyboard("{Escape}");
	const ask = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	await userEvent.click(within(ask).getByRole("button", { name: "Discard" }));

	// Assert
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
	await openPanel();
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull(),
	);
});

test("?add on an earlier version comes off the address", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});

	// Act
	const { router } = await open(
		`${NETWORK}/versions/v3/components/generators?add=true`,
	);

	// Assert
	await waitFor(() => expect(router.history.location.search).toBe(""));
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
});

test("?add waits for the type's fields before the panel shows", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
			if (params.type === "generators") await held;
			return described(params.type);
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators?add=true`,
	});
	await screen.findByRole("button", { name: "Add generator" });
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();

	// Act
	release();

	// Assert
	const panel = within(
		await screen.findByRole(
			"form",
			{ name: "Add generators" },
			{ timeout: 5000 },
		),
	);
	expect(panel.getByRole("combobox", { name: /^Bus/ })).toBeVisible();
});

test("asking again for the open panel with input keeps it, without asking", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "P nom", "50");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);

	// Assert
	expect(
		screen.queryByRole("dialog", { name: "Discard your input?" }),
	).toBeNull();
	expect(panel.getByLabelText("P nom", { exact: false })).toHaveValue("50");
});

test("Apply writes its field changes when the grid already made its rename", async () => {
	// Arrange
	await open();
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	await setText(panel, "Name", "Z1 ocgt");
	await setText(panel, "P nom", "2000");
	await userEvent.dblClick(cell("Z1 gas", "name"));
	const editor = await waitFor(() => {
		const outside = screen
			.getAllByRole("textbox", { name: "Name" })
			.find((each) => each.closest("form") === null);
		if (outside === undefined) throw new Error("No name editor");
		return outside;
	});
	await userEvent.clear(editor);
	await userEvent.type(editor, "Z1 ocgt{Enter}");
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [{ patch: { name: "Z1 ocgt" } }],
		}),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [
				{
					op: "update",
					name: "Z1 gas",
					patch: { name: "Z1 ocgt", p_nom: 2000 },
				},
			],
		}),
	);
});

test("a field whose column is hidden after its text was typed keeps its check", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				{ ...GENERATORS[0], efficiency: 0.9 },
				GENERATORS[1],
			] as ComponentBody[],
			buses: BUSES,
		},
	});
	await open();
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	await setText(panel, "Efficiency", "abc");
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	const chooser = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);
	await userEvent.click(
		chooser.getByRole("checkbox", { name: "Show Efficiency" }),
	);
	await userEvent.keyboard("{Escape}");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(await panel.findByText("Enter a number.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a panel add that lands after the panel was replaced still records the way", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	const release = holdIndexedDbWrites();
	onTestFinished(release);
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Duplicate…",
		}),
	);
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);
	const next = within(
		await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
	);
	release();
	await act(() => draftsSettled());
	await userEvent.click(next.getByRole("button", { name: "Cancel" }));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(
		await screen.findByRole("form", { name: "Add generators" }),
	).toBeVisible();
});

test("Cancel on an empty type returns focus to the Add button", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/stores` });
	await userEvent.click(
		await screen.findByRole(
			"button",
			{ name: "More ways to add stores" },
			{ timeout: 5000 },
		),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
	const panel = within(await screen.findByRole("form", { name: "Add stores" }));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Add store" })).toHaveFocus(),
	);
});

test("Duplicate says a curve is not copied", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [...FIELDS, field("p_set", { group: "operation", rank: 5 })],
		},
		rows: {
			generators: [
				{ ...GENERATORS[0], p_set: { "0": 1, "1": 2 } },
			] as ComponentBody[],
			buses: BUSES,
		},
	});
	await open();

	// Act
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Duplicate…",
		}),
	);

	// Assert
	const panel = within(
		await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
	);
	expect(panel.getByText("Curves are not copied: P set.")).toBeVisible();
});

test("Apply writes its field changes when a grid rename lands while Apply waits", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const fields = {
		generators: FIELDS,
		buses: [field("v_nom", { default: 1, rank: 1 })],
	};
	const referencedBy: Record<string, IncomingReference[]> = {
		buses: [{ component_type: "Generator", field: "bus", pattern: null }],
	};
	arrange({
		fields,
		referencedBy,
		rows: { generators: GENERATORS, buses: BUSES },
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "G9",
				id: "g9",
				body: { bus: "Z1" },
			},
		],
		series: {},
	});
	server.use(
		getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
			if (params.type === "generators") await held;
			return described(params.type, fields, referencedBy);
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByTestId(
		gridTestId.cell("Z1", "name"),
		{},
		{ timeout: 5000 },
	);
	await userEvent.click(
		(await rangeMenu("Z1", "v_nom")).getByRole("menuitem", { name: "Edit…" }),
	);
	const panel = within(await screen.findByRole("form", { name: "Edit Z1" }));
	await setText(panel, "Name", "Z7");
	await setText(panel, "V nom", "2");
	await userEvent.dblClick(cell("Z1", "name"));
	const editor = await waitFor(() => {
		const outside = screen
			.getAllByRole("textbox", { name: "Name" })
			.find((each) => each.closest("form") === null);
		if (outside === undefined) throw new Error("No name editor");
		return outside;
	});
	await userEvent.clear(editor);
	await userEvent.type(editor, "Z7{Enter}");
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Act
	release();

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: expect.arrayContaining([
				expect.objectContaining({
					op: "update",
					type: "buses",
					name: "Z1",
					patch: { name: "Z7", v_nom: 2 },
				}),
			]),
		}),
	);
});

test("Edit accepts an untouched reference to a component the draft renamed", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "buses",
				name: "Z1",
				patch: { name: "Z9" },
				before: { name: "Z1" },
			},
		],
		series: {},
	});
	await open();
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	await setText(panel, "P nom", "2000");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: expect.arrayContaining([
				expect.objectContaining({
					type: "generators",
					name: "Z1 gas",
					patch: { p_nom: 2000 },
				}),
			]),
		}),
	);
});

test("Cancel with a filter hiding every row returns focus to the Add button", async () => {
	// Arrange
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"zzz",
	);
	const panel = await openPanel();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Add generator" })).toHaveFocus(),
	);
});

test("an Edit keeps its change to a port member that leaves the grid mid-edit", async () => {
	// Arrange
	arrangeLinks();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "links",
				name: "L9",
				id: "l9",
				body: { bus0: "Z1", bus1: "Z2", bus3: "Z4" },
			},
		],
		series: {},
	});
	await renderWithRouter({ initialLocation: `${NETWORK}/components/links` });
	await screen.findByTestId(
		gridTestId.cell("L9", "bus3"),
		{},
		{ timeout: 5000 },
	);
	await userEvent.click(
		(await rangeMenu("L1", "bus0")).getByRole("menuitem", { name: "Edit…" }),
	);
	const panel = within(await screen.findByRole("form", { name: "Edit L1" }));
	await setText(panel, "bus3", "Z5");
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: draft.entries.filter((each) => each.name !== "L9"),
		}));
	});
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("L9", "name"))).toBeNull(),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [{ op: "update", name: "L1", patch: { bus3: "Z5" } }],
		}),
	);
});

test("a reference's check clears once its names are read again", async () => {
	// Arrange
	let fail = true;
	server.use(
		getListComponentsMockHandler(({ params }) => {
			if (params.type === "buses" && fail)
				throw HttpResponse.json(BOOM, { status: 500 });
			return rowsPage(params.type);
		}),
	);
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	await panel.findByText("The bus names could not be read.");
	fail = false;

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() =>
		expect(panel.queryByText("The bus names could not be read.")).toBeNull(),
	);
});

test("the panel keeps its input while the network moves past the rows, and Add waits for them", async () => {
	// Arrange
	const { queryClient } = await open();
	const panel = await openPanel();
	await setText(panel, "Names", "G1");
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListComponentsMockHandler(async ({ params }) => {
			if (params.type === "generators") await held;
			return rowsPage(params.type, "v8");
		}),
	);

	// Act
	act(() => {
		queryClient.setQueryData<Network>(
			getGetNetworkQueryKey("gb", "zonal"),
			(was) => was && { ...was, version_id: "v8" },
		);
	});
	await screen.findByText("Updating…");
	expect(screen.getByRole("button", { name: "Add to draft" })).toBeDisabled();
	release();

	// Assert
	const add = await screen.findByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	expect(screen.getByLabelText("Names", { exact: false })).toHaveValue("G1");
});

function moveNetworkTo(queryClient: QueryClient, version: string) {
	act(() => {
		queryClient.setQueryData<Network>(
			getGetNetworkQueryKey("gb", "zonal"),
			(was) => was && { ...was, version_id: version },
		);
	});
}

test("the panel keeps its input while a failed read of the rows is tried again", async () => {
	// Arrange
	const { queryClient } = await open();
	const panel = await openPanel();
	await setText(panel, "Names", "G1");
	let fail = true;
	server.use(
		getListComponentsMockHandler(({ params }) => {
			if (params.type === "generators" && fail)
				throw HttpResponse.json(BOOM, { status: 500 });
			return rowsPage(params.type, "v8");
		}),
	);
	moveNetworkTo(queryClient, "v8");
	await screen.findByText("Generators could not be read");
	expect(screen.getByLabelText("Names", { exact: false })).toHaveValue("G1");
	expect(screen.getByRole("button", { name: "Add to draft" })).toBeDisabled();
	fail = false;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	const add = await screen.findByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	expect(screen.getByLabelText("Names", { exact: false })).toHaveValue("G1");
});

test("a required reference is checked against the names at the version the rows came from", async () => {
	// Arrange
	let latest = "v7";
	server.use(
		getListComponentsMockHandler(({ params, request }) => {
			const version =
				new URL(request.url).searchParams.get("version") ?? latest;
			return params.type === "buses" && version === "v8"
				? { ...rowsPage(params.type, version), items: BUSES.slice(1), total: 1 }
				: rowsPage(params.type, version);
		}),
	);
	const { queryClient } = await open();
	const panel = await openPanel();
	await pickBus(panel, "Z9");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	await panel.findByText("No bus named Z9.");
	latest = "v8";
	moveNetworkTo(queryClient, "v8");
	const add = await screen.findByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());

	// Act
	await pickBus(panel, "Z1");
	await userEvent.click(add);

	// Assert
	expect(await panel.findByText("No bus named Z1.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("more names than the panel adds says only how to split them", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	const names = panel.getByLabelText("Names", { exact: false });
	await userEvent.clear(names);
	const listed = Array.from({ length: 100 }, (_, index) => `G${index}`);

	// Act
	await userEvent.click(names);
	await userEvent.paste([...listed, "G0"].join("\n"));
	await userEvent.click(
		panel.getByRole("button", { name: "Add 101 generators to draft" }),
	);

	// Assert
	await waitFor(() =>
		expect(names).toHaveAccessibleDescription(
			"The panel adds up to 100 names at a time. Split them into lists of 100 or fewer.",
		),
	);
	expect(await stored()).toBeUndefined();
});

test("an Edit refuses a typed value whose field a refresh gave a series, and keeps it", async () => {
	// Arrange
	const { queryClient } = await open();
	await userEvent.click(
		(await rangeMenu("Z2 wind", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z2 wind" }),
	);
	await userEvent.click(
		panel.getByRole("button", { name: `Show all ${FIELDS_COUNT} fields` }),
	);
	await setText(panel, "P max pu", "0.5");
	server.use(
		getListComponentsMockHandler(({ params }) => rowsPage(params.type, "v8")),
		getGetNetworkSeriesIndexMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? "v8",
			series: { generators: { p_max_pu: { "Z1 gas": 24, "Z2 wind": 24 } } },
		})),
	);
	moveNetworkTo(queryClient, "v8");
	const apply = await screen.findByRole("button", { name: "Apply to draft" });
	await screen.findByText("Updating…");
	await waitFor(() => expect(apply).toBeEnabled());

	// Act
	await userEvent.click(apply);

	// Assert
	expect(await panel.findByRole("alert")).toHaveTextContent(
		"These now hold a series, which the panel does not edit: P max pu. Put back their values to apply the rest.",
	);
	expect(panel.getByLabelText("P max pu", { exact: false })).toHaveValue("0.5");
	expect(await stored()).toBeUndefined();
});

test("an Edit whose rename fails keeps the cell's Save refusal", async () => {
	// Arrange
	arrange({
		fields: FIELDS_BY_TYPE,
		rows: ROWS,
		referencedBy: {
			generators: [
				{ component_type: "Store", field: "generator", pattern: null },
			],
		},
	});
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			if (params.type === "stores")
				throw HttpResponse.json(BOOM, { status: 500 });
			return described(params.type, FIELDS_BY_TYPE, {
				generators: [
					{ component_type: "Store", field: "generator", pattern: null },
				],
			});
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
			{
				op: "create",
				type: "stores",
				name: "S1",
				id: "s1",
				body: { generator: "Z1 gas" },
			},
		],
		series: {},
	});
	await open();
	act(() =>
		useSaveVersion.getState().refuse(KEY, [
			{
				entry: { type: "generators", name: "Z1 gas" },
				field: "p_nom",
				message: "p_nom is too large.",
				part: undefined,
			},
		]),
	);
	await within(cell("Z1 gas", "p_nom")).findByText(
		"Refused: p_nom is too large.",
	);
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	await setText(panel, "Name", "Z1 ocgt");
	await setText(panel, "P nom", "2100");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(await screen.findByText("Couldn't rename Z1 gas.")).toBeVisible();
	expect(
		within(cell("Z1 gas", "p_nom")).getByText("Refused: p_nom is too large."),
	).toBeInTheDocument();
});

test("a panel add that lands after a row was added leaves the main click adding rows", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	const release = holdIndexedDbWrites();
	onTestFinished(release);
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /^Add a row/ }),
	);
	release();
	await act(() => draftsSettled());
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("New generator 3", "name")),
	).toBeInTheDocument();
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
});
