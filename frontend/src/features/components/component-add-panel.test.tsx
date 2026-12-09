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
import {
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import axe from "axe-core";
import { delay, HttpResponse } from "msw";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { COLOUR_SEQUENCE } from "@/features/components/colour-sequence";
import { useAddWay } from "@/features/components/use-add-way";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	forgetLoadedDrafts,
	updateDraft,
} from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { i18n } from "@/i18n";
import { arrange, field, GENERIC, NETWORK, PYPSA } from "@/test/components";
import {
	abortIndexedDbCommits,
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
import { anotherTab } from "@/test/web-locks";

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
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	return rendered;
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function stored() {
	await act(async () => draftsSettled());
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
	const input = panel.getByLabelText(label, {
		exact: false,
		selector: "input",
	});
	await userEvent.clear(input);
	await userEvent.type(input, text);
}

async function pickBus(panel: ReturnType<typeof within>, bus: string) {
	const input = panel.getByRole("combobox", { name: /^bus/ });
	await userEvent.clear(input);
	await userEvent.type(input, bus);
	await userEvent.keyboard("{Escape}");
}

async function addName(panel: ReturnType<typeof within>) {
	await userEvent.click(
		panel.getByRole("button", { name: "Add another name" }),
	);
}

const create = (name: string, body: object) => ({
	op: "create",
	type: "generators",
	name,
	body,
});

test("an Add panel closes when another tab takes the network over", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "Name", "G1");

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
		expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull(),
	);
	expect(await screen.findByText("Editing in another tab")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /Discard/ })).toBeNull();
});

test("an Add panel closed by another tab's Take over stays closed once this tab takes the network back", async () => {
	// Arrange
	await open();
	await openPanel();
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
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
});

test("a navigation held by Discard your input? goes ahead when another tab takes the network over", async () => {
	// Arrange
	const { router } = await open();
	const panel = await openPanel();
	await setText(panel, "Name", "G1");
	const going = router.navigate({ href: `${NETWORK}/components/buses` });
	await screen.findByRole("dialog", { name: "Discard your input?" });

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
	await act(async () => going);
	expect(router.state.location.pathname).toBe(`${NETWORK}/components/buses`);
	expect(
		screen.queryByRole("dialog", { name: "Discard your input?" }),
	).toBeNull();
});

test("a series panel held by Discard your input? opens when another tab takes the network over", async () => {
	// Arrange
	serveSeriesAlongHours();
	await open();
	const panel = await openPanel();
	await setText(panel, "Name", "G1");
	await userEvent.click(
		within(cell("Z1 gas", "p_max_pu")).getByRole("button", {
			name: /^Series · 24 steps$/,
		}),
	);
	await screen.findByRole("dialog", { name: "Discard your input?" });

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
	expect(await screen.findByRole("region", { name: "Z1 gas" })).toBeVisible();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard your input?" }),
		).toBeNull(),
	);
});

test("Add in a panel… adds each name to the draft with the fields it shares", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	expect(panel.getByRole("textbox", { name: "Name" })).toHaveValue(
		"New generator 1",
	);

	// Act
	await setText(panel, "Name", "G1");
	await addName(panel);
	await pickBus(panel, "Z1");
	await setText(panel, "p_nom", "50");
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
	await setText(panel, "Name", "G1");
	await addName(panel);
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
	await userEvent.click(panel.getByRole("button", { name: /^Required/ }));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByRole("button", { name: /^Required/ })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	expect(panel.getByText("Bus is required.")).toBeVisible();
	expect(panel.getByRole("combobox", { name: /^bus/ })).toHaveFocus();
});

test("a failed Add in a folded Capacity shows its error and focuses the field", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	await setText(panel, "p_nom", "abc");
	await userEvent.click(panel.getByRole("button", { name: /^Capacity/ }));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByRole("button", { name: /^Capacity/ })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	expect(panel.getByRole("textbox", { name: /p_nom/ })).toBeVisible();
	expect(panel.getByRole("textbox", { name: /p_nom/ })).toHaveFocus();
});

test("one failed Add shows every error, including an untouched required field", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "p_nom", "abc");
	await userEvent.click(panel.getByRole("button", { name: /^Required/ }));
	await userEvent.click(panel.getByRole("button", { name: /^Capacity/ }));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByText("Bus is required.")).toBeVisible();
	expect(panel.getByRole("textbox", { name: /p_nom/ })).toBeVisible();
	expect(
		panel.getByRole("textbox", { name: /p_nom/ }),
	).toHaveAccessibleDescription(/Enter a number/);
	expect(panel.getByRole("combobox", { name: /^bus/ })).toHaveFocus();
	expect(screen.getByRole("form", { name: "Add generators" })).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Add fills a required reference that has one name to choose, leaves an advisory one empty, and counts the fill as no input", async () => {
	// Arrange
	arrange({
		fields: FIELDS_BY_TYPE,
		rows: {
			...ROWS,
			buses: [{ component_type: "Bus", name: "Z1" }] as ComponentBody[],
		},
	});
	await open();

	// Act
	const panel = await openPanel();

	// Assert
	await waitFor(() =>
		expect(panel.getByRole("combobox", { name: /^bus/ })).toHaveValue("Z1"),
	);
	expect(panel.getByRole("combobox", { name: /^carrier/ })).toHaveValue("");

	// Act
	await userEvent.click(panel.getByRole("textbox", { name: "Name" }));
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull(),
	);
	expect(
		screen.queryByRole("dialog", { name: "Discard your input?" }),
	).toBeNull();
});

test("Add leaves an optional port empty though its reference has one name to choose", async () => {
	// Arrange
	arrange({
		fields: {
			...FIELDS_BY_TYPE,
			generators: [
				...FIELDS,
				{
					...field("bus2", { value_type: "string", rank: 4 }),
					references: BUS_REFERENCE,
				},
			],
		},
		rows: {
			...ROWS,
			buses: [{ component_type: "Bus", name: "Z1" }] as ComponentBody[],
		},
	});
	await open();

	// Act
	const panel = await openPanel();

	// Assert
	await waitFor(() =>
		expect(panel.getByRole("combobox", { name: /^bus\b/ })).toHaveValue("Z1"),
	);
	expect(panel.getByRole("combobox", { name: /^bus2/ })).toHaveValue("");
});

test("a filled reference the user clears stays clear", async () => {
	// Arrange
	arrange({
		fields: FIELDS_BY_TYPE,
		rows: {
			...ROWS,
			buses: [{ component_type: "Bus", name: "Z1" }] as ComponentBody[],
		},
	});
	await open();
	const panel = await openPanel();
	const bus = panel.getByRole("combobox", { name: /^bus/ });
	await waitFor(() => expect(bus).toHaveValue("Z1"));

	// Act
	await userEvent.clear(bus);
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				...draft.entries,
				{
					op: "update",
					type: "buses",
					name: "Z1",
					patch: { name: "Z1 north" },
					before: { name: "Z1" },
				},
			],
		}));
	});
	await userEvent.type(panel.getByRole("textbox", { name: "Name" }), "x");

	// Assert
	expect(bus).toHaveValue("");
});

test("Escape in a closed reference list keeps the value and asks to discard", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	const bus = panel.getByRole("combobox", { name: /^bus/ });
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
	await setText(panel, "p_nom", "50");
	const bus = panel.getByRole("combobox", { name: /^bus/ });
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
	const heading = panel.getByRole("button", { name: /^Required/ });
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
	await userEvent.click(panel.getByRole("switch", { name: /committable/ }));
	await userEvent.keyboard("{Tab}");
	expect(
		panel.getByRole("button", { name: "Reset to default (False)" }),
	).toHaveFocus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(panel.getByRole("switch", { name: /committable/ })).toHaveFocus();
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
	const carrier = await panel.findByRole("combobox", { name: /^carrier/ });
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
	await userEvent.click(panel.getByRole("switch", { name: /committable/ }));

	// Assert
	expect(panel.getByRole("switch", { name: /committable/ })).toBeChecked();
	await userEvent.click(
		panel.getByRole("button", { name: "Reset to default (False)" }),
	);
	expect(panel.queryByRole("button", { name: /Reset to default/ })).toBeNull();
	expect(panel.getByRole("switch", { name: /committable/ })).not.toBeChecked();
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
	await userEvent.click(panel.getByRole("switch", { name: /committable/ }));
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
		panel.getByRole("switch", { name: /required_flag/ }),
	).not.toBeChecked();
	expect(
		panel.getByRole("switch", { name: /required_flag/ }),
	).toHaveAccessibleDescription(/Not set/);
	expect(panel.getByText("Required flag is required.")).toBeVisible();
	expect(await stored()).toBeUndefined();
	await userEvent.click(panel.getByRole("switch", { name: /required_flag/ }));
	expect(panel.queryByText("Not set")).toBeNull();
	expect(panel.getByRole("switch", { name: /required_flag/ })).toBeChecked();
});

function sectionNames(panel: ReturnType<typeof within>) {
	return panel
		.getAllByRole("region")
		.map(
			(section: HTMLElement) =>
				document.getElementById(section.getAttribute("aria-labelledby") ?? "")
					?.textContent,
		);
}

test("required fields come first, then the groups, and a group's header shows the rest of it", async () => {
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
	expect(section("Required").getByText("bus")).toBeVisible();
	expect(section("Basics").queryByText("bus")).toBeNull();
	expect(panel.queryByLabelText("efficiency")).toBeNull();
	await userEvent.click(panel.getByRole("button", { name: /^Operation/ }));
	expect(panel.getByLabelText("efficiency")).toBeVisible();
});

test("Duplicate of a row holding a hidden field's value shows that field in its group, which still toggles to all its fields", async () => {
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
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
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
	expect(operation.getByLabelText("efficiency")).toHaveValue("0.4");
	expect(panel.getByRole("button", { name: /^Operation/ })).toHaveAttribute(
		"aria-expanded",
		"false",
	);
});

const headerOf = (panel: ReturnType<typeof within>, title: string) => {
	const heading = panel.getByRole("heading", { name: title });
	return {
		title: heading.textContent,
		glyph: heading.parentElement?.querySelector("svg") != null,
		badge: panel.queryByText("Generator") !== null,
	};
};

test("the header shows the type's glyph and the title, with no type badge, in Add, Duplicate and Edit", async () => {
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
		{ title: "Add generators", glyph: true, badge: false },
		{ title: "Duplicate Z1 gas", glyph: true, badge: false },
		{ title: "Edit Z1 gas", glyph: true, badge: false },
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
	await setText(panel, "p_nom", "50");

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
	await act(async () => useAddWay.persist.rehydrate());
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

test("the Add form has no accessibility violations", async () => {
	// Arrange
	serveSeriesAlongHours();
	// axe tells a text from an icon ligature by drawing it, which jsdom cannot.
	const text = { canvas: { width: 0, height: 0 } };
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
		Object.assign(text, {
			fillText: () => undefined,
			clearRect: () => undefined,
			measureText: (each: string) => ({ width: 30 * each.length }),
			getImageData: () => ({ data: new Uint8ClampedArray([1, 1, 1, 1]) }),
		}) as unknown as CanvasRenderingContext2D,
	);
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	await open();
	const panel = await openPanel();
	for (const group of panel.getAllByRole("button", {
		expanded: false,
		name: / of \d+ set$/,
	}))
		await userEvent.click(group);

	// Act
	const result = await axe.run(
		screen.getByRole("form", { name: "Add generators" }),
		{
			runOnly: {
				type: "rule",
				values: ["label-content-name-mismatch", "button-name"],
			},
		},
	);

	// Assert
	expect(
		[...result.violations, ...result.incomplete].map((each) => each.id),
	).toEqual([]);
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

// A network with a 24-hour axis, whose Z1 gas holds p_max_pu, so a duplicate of it can copy.
function serveSeriesAlongHours() {
	const hours = Array.from(
		{ length: 24 },
		(_, hour) => `2019-01-01 ${String(hour).padStart(2, "0")}:00`,
	);
	arrange({
		fields: FIELDS_BY_TYPE,
		rows: ROWS,
		series: { generators: { p_max_pu: { "Z1 gas": 24 } } },
		timesteps: hours,
	});
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => ({
			version_id: "v7",
			timesteps: hours,
			series: {
				generators: {
					p_max_pu: {
						[new URL(request.url).searchParams.get("component") ?? ""]:
							new Array(24).fill(0.4),
					},
				},
			},
		})),
	);
}

test("Duplicate in the selection bar opens the panel on the ticked row and adds its copy", async () => {
	// Arrange
	serveSeriesAlongHours();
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
	expect(await panel.findByText("24 steps")).toBeVisible();
	expect(panel.getByText("Copied from Z1 gas")).toBeVisible();
	expect(panel.getByRole("textbox", { name: "Name" })).toHaveValue("Z1 gas 2");
	expect(panel.getByRole("combobox", { name: /^bus/ })).toHaveValue("Z1");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [create("Z1 gas 2", { bus: "Z1", p_nom: 1600 })],
		}),
	);
	const held = (await stored()) as {
		values?: Record<string, Record<string, Record<string, Float64Array>>>;
	};
	expect(
		Array.from(held.values?.generators?.p_max_pu?.["Z1 gas 2"] ?? []),
	).toEqual(new Array(24).fill(0.4));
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
	expect(panel.getByText("24 steps")).toBeVisible();
	await setText(panel, "p_nom", "2000");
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
		await screen.findByRole("form", { name: "Add global constraints" }),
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

test("a CO2 limit warns only for the names whose own sense is left at ==", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/global_constraints?add=true`,
	});
	const panel = within(
		await screen.findByRole("form", { name: "Add global constraints" }),
	);
	await userEvent.click(
		panel.getByRole("button", { name: "Add another name" }),
	);
	await userEvent.click(
		panel.getByRole("button", { name: "Separate values for Sense" }),
	);
	const [first] = panel
		.getAllByRole("textbox", { name: /^Name \d/ })
		.map((input) => (input as HTMLInputElement).value);

	// Act
	const sense = panel.getByRole("textbox", { name: `Sense for ${first}` });
	await userEvent.clear(sense);
	await userEvent.type(sense, "<=");

	// Assert
	expect(panel.getByText(/held at the constant for New/)).not.toHaveTextContent(
		String(first),
	);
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
	await screen.findByTestId(gridTestId.cell("L1", "name"));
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
	expect(editing.getByLabelText("bus2")).toHaveValue("Z3");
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
	await setText(panel, "p_nom", "2000");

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
	const carrier = panel.getByRole("combobox", { name: /^carrier/ });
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
		panel.getByRole("combobox", { name: /^bus/ }),
	).toHaveAccessibleDescription("Bus Bus is required.");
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
	await act(async () => draftsSettled());

	// Assert
	expect(screen.getByRole("form", { name: "Duplicate Z1 gas" })).toBeVisible();
});

test("an add over another tab's write it has not heard of keeps the panel open and says so", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "Name", "G5");
	await pickBus(panel, "Z1");
	const theirs = { ...create("G5", { bus: "Z2" }), id: "theirs" };
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [theirs],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(
		await panel.findByText(
			"The draft changed before this was added, so nothing was added.",
		),
	).toBeVisible();
	expect(panel.getByRole("textbox", { name: "Name" })).toHaveValue("G5");
	expect(await stored()).toMatchObject({ entries: [theirs] });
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
	await act(async () => draftsSettled());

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
	await setText(panel, "p_nom", "50");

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
	expect(panel.getByRole("textbox", { name: "p_nom" })).toHaveValue("50");
	expect(screen.queryByRole("form", { name: "Edit Z1 gas" })).toBeNull();
});

test("leaving for another type with input in the panel asks first", async () => {
	// Arrange
	const { router } = await open();
	const panel = await openPanel();
	await setText(panel, "p_nom", "50");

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
	await setText(panel, "Name", "G1");
	await addName(panel);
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
		await screen.findByRole("form", { name: "Add generators" }),
	);
	const steps = router.history.length;

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() => expect(router.history.location.search).toBe("?only=1e3"));
	expect(router.history.length).toBe(steps);
});

test("an empty type's foot Add a row leaves the main click opening the panel", async () => {
	// Arrange
	act(() => useAddWay.setState({ way: "panel" }));
	await renderWithRouter({ initialLocation: `${NETWORK}/components/stores` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a row" }),
	);
	await screen.findByTestId(gridTestId.cell("New store 1", "name"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add store" }));

	// Assert
	expect(await screen.findByRole("form", { name: "Add stores" })).toBeVisible();
	expect(
		screen.queryByTestId(gridTestId.cell("New store 2", "name")),
	).toBeNull();
});

test("the foot's Add a row leaves the remembered way alone", async () => {
	// Arrange
	act(() => useAddWay.setState({ way: "panel" }));
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add a row" }));
	await screen.findByTestId(gridTestId.cell("New generator 1", "name"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(
		await screen.findByRole("form", { name: "Add generators" }),
	).toBeVisible();
	expect(useAddWay.getState().way).toBe("panel");
});

test("the name selects its text only the first time it takes focus", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	const names = panel.getByRole("textbox", { name: "Name" });
	await userEvent.click(panel.getByRole("textbox", { name: "p_nom" }));

	// Act
	await userEvent.click(names);
	await userEvent.keyboard("x");

	// Assert
	expect(names).toHaveValue("New generator 1x");
});

test("the panel gets no padding for the selection bar", async () => {
	// Arrange
	await open();
	await openPanel();

	// Act
	await userEvent.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 gas")),
	);

	// Assert
	await screen.findByRole("toolbar", { name: "Selected" });
	expect(
		screen.getByRole("form", { name: "Add generators" }).closest("section"),
	).not.toHaveClass("pb-28");
});

test("a stacked panel keeps room for the selection bar under it", async () => {
	// Arrange
	await open();
	await openPanel();

	// Act
	await userEvent.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 gas")),
	);

	// Assert
	await screen.findByRole("toolbar", { name: "Selected" });
	expect(
		screen.getByRole("form", { name: "Add generators" }).closest("section"),
	).toHaveClass("max-md:pb-28");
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
	const input = panel.getByLabelText("cost_flow_cap[costs=monetary]");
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
	await setText(panel, "p_nom", "2000");
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));
	await discard();

	// Act
	await edit();

	// Assert
	panel = within(await screen.findByRole("form", { name: "Edit Z1 gas" }));
	expect(panel.getByRole("textbox", { name: "p_nom" })).toHaveValue("1600");
	await setText(panel, "p_nom", "3000");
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
	await setText(panel, "Name", "G1");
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
		expect(panel.queryByText("Reading the bus names…")).toBeNull(),
	);
	expect(panel.queryByText("The bus names could not be read.")).toBeNull();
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
	await setText(panel, "p_nom", "50");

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
	const names = next.getByRole("textbox", { name: "Name" });
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.type(filter, "gas");
	await userEvent.click(names);

	// Act
	release();
	await act(async () => draftsSettled());

	// Assert
	expect(names).toHaveFocus();
	expect(filter).toHaveValue("gas");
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
	expect(
		panel.getByRole("button", { name: "Adding to draft…" }),
	).toBeDisabled();
	expect(panel.getByRole("button", { name: "Cancel" })).toBeDisabled();
	expect(panel.getByRole("button", { name: "Close" })).toBeDisabled();
	expect(panel.getByRole("textbox", { name: "Name" })).toBeDisabled();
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
	await setText(panel, "p_nom", "50");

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
		await screen.findByRole("form", { name: "Add generators" }),
	);
	expect(panel.getByRole("combobox", { name: /^bus/ })).toBeVisible();
});

test("asking again for the open panel with input keeps it, without asking", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "p_nom", "50");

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
	expect(panel.getByRole("textbox", { name: "p_nom" })).toHaveValue("50");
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
	await setText(panel, "p_nom", "2000");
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
	await open();
	const toggleEfficiency = async () => {
		await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
		const chooser = within(
			await screen.findByRole("dialog", { name: "Columns" }),
		);
		await userEvent.click(
			chooser.getByRole("checkbox", { name: "Show Efficiency" }),
		);
		await userEvent.keyboard("{Escape}");
	};
	await toggleEfficiency();
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	await setText(panel, "Efficiency", "abc");
	await toggleEfficiency();
	expect(
		screen.queryByRole("columnheader", { name: /^efficiency/ }),
	).toBeNull();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(await panel.findByText("Enter a number.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a panel add that lands after the panel was replaced still records the way", async () => {
	// Arrange
	act(() => useAddWay.setState({ way: "row" }));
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
	await act(async () => draftsSettled());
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
		await screen.findByRole("button", { name: "More ways to add stores" }),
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
	await screen.findByTestId(gridTestId.cell("Z1", "name"));
	await userEvent.click(
		(await rangeMenu("Z1", "v_nom")).getByRole("menuitem", { name: "Edit…" }),
	);
	const panel = within(await screen.findByRole("form", { name: "Edit Z1" }));
	await setText(panel, "Name", "Z7");
	await setText(panel, "v_nom", "2");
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
	expect(screen.getByRole("form", { name: "Edit Z1" })).toBeVisible();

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
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Edit Z1" })).toBeNull(),
	);
	expect(screen.queryByText("Couldn't rename Z1.")).toBeNull();
});

test("Apply writes its field changes when a grid rename of an add the old app wrote with no id lands while Apply waits", async () => {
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
			{ op: "create", type: "buses", name: "Z8", body: {} },
			{
				op: "create",
				type: "generators",
				name: "G9",
				id: "g9",
				body: { bus: "Z8" },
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
	await screen.findByTestId(gridTestId.cell("Z8", "name"));
	await userEvent.click(
		(await rangeMenu("Z8", "v_nom")).getByRole("menuitem", { name: "Edit…" }),
	);
	const panel = within(await screen.findByRole("form", { name: "Edit Z8" }));
	await setText(panel, "Name", "Z7");
	await setText(panel, "v_nom", "2");
	await userEvent.dblClick(cell("Z8", "name"));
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
	expect(screen.getByRole("form", { name: "Edit Z8" })).toBeVisible();

	// Act
	release();

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: expect.arrayContaining([
				{ op: "create", type: "buses", name: "Z7", body: { v_nom: 2 } },
			]),
		}),
	);
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Edit Z8" })).toBeNull(),
	);
	expect(screen.queryByText("Couldn't rename Z8.")).toBeNull();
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
	await setText(panel, "p_nom", "2000");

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
	await screen.findByTestId(gridTestId.cell("L9", "bus3"));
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
		expect(screen.queryByRole("columnheader", { name: /^bus3/ })).toBeNull(),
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
	await setText(panel, "Name", "G1");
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
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("G1");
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
	await setText(panel, "Name", "G1");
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
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("G1");
	expect(screen.getByRole("button", { name: "Add to draft" })).toBeDisabled();
	fail = false;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	const add = await screen.findByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("G1");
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
	await userEvent.click(panel.getByRole("button", { name: /^Operation/ }));
	await setText(panel, "p_max_pu", "0.5");
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	server.use(
		getListComponentsMockHandler(({ params }) => rowsPage(params.type, "v8")),
		getGetNetworkSeriesIndexMockHandler(async ({ request }) => {
			await held;
			return {
				version_id: new URL(request.url).searchParams.get("version") ?? "v8",
				series: { generators: { p_max_pu: { "Z1 gas": 24, "Z2 wind": 24 } } },
			};
		}),
	);
	moveNetworkTo(queryClient, "v8");
	const apply = await screen.findByRole("button", { name: "Apply to draft" });
	await screen.findByText("Updating…");
	release();
	await waitFor(() => expect(apply).toBeEnabled());

	// Act
	await userEvent.click(apply);

	// Assert
	expect(await panel.findByRole("alert")).toHaveTextContent(
		"These now hold a series, which the panel does not edit: P max pu. Put back their values to apply the rest.",
	);
	expect(panel.getByLabelText("p_max_pu")).toHaveValue("0.5");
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
	await setText(panel, "p_nom", "2100");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(await screen.findByText("Couldn't rename Z1 gas.")).toBeVisible();
	expect(
		within(cell("Z1 gas", "p_nom")).getByText("Refused: p_nom is too large."),
	).toBeInTheDocument();
});

async function refusedOnZ1Gas() {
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
}

async function editZ2Wind() {
	await userEvent.dblClick(cell("Z2 wind", "p_nom"));
	const input = await screen.findByRole("textbox", { name: /of Z2 wind/ });
	await userEvent.clear(input);
	await userEvent.type(input, "950{Enter}");
}

test.each([
	["its fields", undefined],
	["its fields and name", "Z1 ocgt"],
])(
	"an Edit of %s whose write is refused keeps the cell's Save refusal until a later write stores it",
	async (_, rename) => {
		// Arrange
		await refusedOnZ1Gas();
		const stop = abortIndexedDbCommits();
		onTestFinished(stop);
		await userEvent.click(
			(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
				name: "Edit…",
			}),
		);
		const panel = within(
			await screen.findByRole("form", { name: "Edit Z1 gas" }),
		);
		if (rename !== undefined) await setText(panel, "Name", rename);
		await setText(panel, "p_nom", "2100");

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: "Apply to draft" }),
		);
		await screen.findByText("This browser would not store your draft.");
		await waitFor(() =>
			expect(screen.queryByRole("form", { name: "Edit Z1 gas" })).toBeNull(),
		);

		// Assert
		expect(
			within(cell("Z1 gas", "p_nom")).getByText("Refused: p_nom is too large."),
		).toBeInTheDocument();
		stop();
		await editZ2Wind();
		await act(async () => draftsSettled());
		expect(
			within(cell("Z1 gas", "p_nom")).queryByText(
				"Refused: p_nom is too large.",
			),
		).toBeNull();
	},
);

test("an Edit's rename whose write failed is not stored once another tab's write supersedes its draft, and says so", async () => {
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
	await open();
	const stop = abortIndexedDbCommits();
	await userEvent.click(
		(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	await setText(panel, "Name", "Z1 ocgt");
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));
	expect(
		await screen.findByText("This browser would not store your draft."),
	).toBeVisible();
	stop();
	const theirs = {
		op: "create",
		type: "stores",
		name: "S1",
		id: "s1",
		body: { generator: "Z1 gas" },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [theirs],
		series: {},
		stamp: "another-tab",
	});
	const channel = new BroadcastChannel("conductor.drafts");
	channel.postMessage(KEY);
	channel.close();
	await waitFor(() =>
		expect(cell("Z1 gas", "name")).toHaveTextContent("Z1 gas"),
	);

	// Act
	await userEvent.dblClick(cell("Z2 wind", "p_nom"));
	const input = await screen.findByRole("textbox", { name: /of Z2 wind/ });
	await userEvent.clear(input);
	await userEvent.type(input, "950{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [theirs, { name: "Z2 wind", patch: { p_nom: 950 } }],
	});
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
	await act(async () => draftsSettled());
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

describe("several names", () => {
	const nameValues = (panel: ReturnType<typeof within>) =>
		panel
			.getAllByRole("textbox", { name: /^Name \d+$/ })
			.map((input: HTMLElement) => (input as HTMLInputElement).value);

	test("Add another name adds the next free name, and removing names down to one returns to a single add", async () => {
		// Arrange
		await open();
		const panel = await openPanel();

		// Act
		await addName(panel);

		// Assert
		expect(nameValues(panel)).toEqual(["New generator 1", "New generator 2"]);
		expect(panel.getByRole("textbox", { name: "Name 2" })).toHaveFocus();
		expect(
			panel.getByRole("button", { name: "Add 2 generators to draft" }),
		).toBeInTheDocument();
		await userEvent.click(panel.getByRole("button", { name: "Remove name 1" }));
		expect(panel.getByRole("textbox", { name: "Name" })).toHaveValue(
			"New generator 2",
		);
		expect(panel.queryByRole("button", { name: /^Remove/ })).toBeNull();
		expect(
			panel.getByRole("button", { name: "Add to draft" }),
		).toBeInTheDocument();
	});

	test("a new name counts on from the name above, past the names in use", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
			baseVersion: "v7",
			entries: [
				{
					op: "create",
					type: "generators",
					name: "G2",
					id: "g2",
					body: { bus: "Z1" },
				},
			],
			series: {},
		});
		await open();
		await screen.findByTestId(gridTestId.cell("G2", "name"));
		const panel = await openPanel();
		await setText(panel, "Name", "G1");

		// Act
		await addName(panel);
		await addName(panel);

		// Assert
		expect(nameValues(panel)).toEqual(["G1", "G3", "G4"]);
	});

	test("a name ending in a number too long for a double still counts on", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await setText(panel, "Name", "G12345678901234567890");

		// Act
		await addName(panel);
		await addName(panel);

		// Assert
		expect(nameValues(panel)).toEqual([
			"G12345678901234567890",
			"G12345678901234567891",
			"G12345678901234567892",
		]);
	});

	test("G09 counts on to G10", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await setText(panel, "Name", "G09");

		// Act
		await addName(panel);

		// Assert
		expect(nameValues(panel)).toEqual(["G09", "G10"]);
	});

	test("three names with shared values put three creates in the draft, counted on the button and named in the footer", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await setText(panel, "Name", "G1");
		await addName(panel);
		await addName(panel);
		await pickBus(panel, "Z1");
		await setText(panel, "p_nom", "500");
		expect(panel.getByText("Adds G1, G2 and G3.")).toBeVisible();

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: "Add 3 generators to draft" }),
		);

		// Assert
		expect(await stored()).toMatchObject({
			entries: ["G1", "G2", "G3"].map((name) =>
				create(name, { bus: "Z1", p_nom: 500 }),
			),
		});
		expect(
			await screen.findByText("Added 3 generators to your draft."),
		).toBeVisible();
	});

	test("past five names the footer lists four and how many more", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await setText(panel, "Name", "G1");

		// Act
		for (let i = 0; i < 5; i++) await addName(panel);

		// Assert
		expect(panel.getByText("Adds G1, G2, G3, G4 and 2 more.")).toBeVisible();
	});

	test("a name in use, a name listed twice and an empty name are each refused on their own input", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await setText(panel, "Name", "G1");
		for (let i = 0; i < 3; i++) await addName(panel);
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 2" }));
		await userEvent.type(
			panel.getByRole("textbox", { name: "Name 2" }),
			"Z1 gas",
		);
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 3" }));
		await userEvent.type(panel.getByRole("textbox", { name: "Name 3" }), "G1");
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 4" }));
		await pickBus(panel, "Z1");

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: "Add 4 generators to draft" }),
		);

		// Assert
		expect(panel.getByRole("textbox", { name: "Name 1" })).not.toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(
			panel.getByRole("textbox", { name: "Name 2" }),
		).toHaveAccessibleDescription("Z1 gas is already in use.");
		expect(
			panel.getByRole("textbox", { name: "Name 3" }),
		).toHaveAccessibleDescription("G1 is listed twice.");
		expect(
			panel.getByRole("textbox", { name: "Name 4" }),
		).toHaveAccessibleDescription("A name is required.");
		expect(await stored()).toBeUndefined();
	});

	test("typing a name that matches another name shows the duplicate error at once", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await addName(panel);

		// Act
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 1" }));
		await userEvent.type(
			panel.getByRole("textbox", { name: "Name 1" }),
			"New generator 2",
		);

		// Assert
		expect(
			panel.getByRole("textbox", { name: "Name 2" }),
		).toHaveAccessibleDescription("New generator 2 is listed twice.");
	});

	test("several names sit in a group named Names", async () => {
		// Arrange
		await open();
		const panel = await openPanel();

		// Act
		await addName(panel);

		// Assert
		expect(
			within(panel.getByRole("group", { name: "Names" })).getByRole("textbox", {
				name: "Name 2",
			}),
		).toBeInTheDocument();
	});

	test("pasting only whitespace is left to the input", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await addName(panel);

		// Act
		const notPrevented = fireEvent.paste(
			panel.getByRole("textbox", { name: "Name 2" }),
			{ clipboardData: { getData: () => " \n\t\n " } },
		);

		// Assert
		expect(notPrevented).toBe(true);
		expect(nameValues(panel)).toEqual(["New generator 1", "New generator 2"]);
	});

	test("pasting lines into a name splits them into names on newlines and tabs, never commas", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await userEvent.clear(panel.getByRole("textbox", { name: "Name" }));

		// Act
		await userEvent.paste("G1\r\nG2\tG3,G4\n");

		// Assert
		expect(nameValues(panel)).toEqual(["G1", "G2", "G3,G4"]);
	});

	test.each([
		"{Enter}",
		"{Control>}{Enter}{/Control}",
		"{Meta>}{Enter}{/Meta}",
	])(
		"%s in a name adds every name to the draft rather than another name",
		async (keys) => {
			// Arrange
			await open();
			const panel = await openPanel();
			await pickBus(panel, "Z1");
			await addName(panel);
			await userEvent.click(panel.getByRole("textbox", { name: "Name 1" }));

			// Act
			await userEvent.keyboard(keys);

			// Assert
			await waitFor(async () =>
				expect(
					((await stored()) as { entries: unknown[] } | undefined)?.entries,
				).toHaveLength(2),
			);
		},
	);

	test("pasting lines into the second name puts focus on the last pasted name", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await addName(panel);
		await userEvent.click(panel.getByRole("textbox", { name: "Name 2" }));

		// Act
		await userEvent.paste("G1\nG2");

		// Assert
		expect(nameValues(panel)).toEqual(["New generator 1", "G1", "G2"]);
		await waitFor(() =>
			expect(panel.getByRole("textbox", { name: "Name 3" })).toHaveFocus(),
		);
	});

	test("the number in a name's label follows the locale", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await addName(panel);
		onTestFinished(() => {
			i18n.activate("en-GB");
		});

		// Act
		i18n.loadAndActivate({ locale: "ar-EG", messages: {} });

		// Assert
		await waitFor(() =>
			expect(
				panel.getByRole("textbox", { name: "Name ٢" }),
			).toBeInTheDocument(),
		);
		expect(panel.getByRole("button", { name: "Remove name ٢" })).toBeVisible();
	});

	test("the panel takes at most 100 names", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		await userEvent.clear(panel.getByRole("textbox", { name: "Name" }));

		// Act
		await userEvent.paste(
			Array.from({ length: 105 }, (_, i) => `G${i + 1}`).join("\n"),
		);

		// Assert
		expect(nameValues(panel)).toHaveLength(100);
		expect(
			panel.queryByRole("button", { name: "Add another name" }),
		).toBeNull();
		expect(
			panel.getByText(
				"The panel adds up to 100 names at a time. Split them into lists of 100 or fewer.",
			),
		).toBeVisible();
	});

	test("Edit has no Add another name", async () => {
		// Arrange
		await open();
		const menu = await rangeMenu("Z1 gas", "p_nom");

		// Act
		await userEvent.click(menu.getByRole("menuitem", { name: "Edit…" }));

		// Assert
		const panel = within(
			await screen.findByRole("form", { name: "Edit Z1 gas" }),
		);
		expect(panel.getByRole("textbox", { name: "Name" })).toBeInTheDocument();
		expect(
			panel.queryByRole("button", { name: "Add another name" }),
		).toBeNull();
	});

	test("Duplicate adds several copies, each with the source's values", async () => {
		// Arrange
		serveSeriesAlongHours();
		await open();
		const menu = await rangeMenu("Z1 gas", "p_nom");
		await userEvent.click(menu.getByRole("menuitem", { name: "Duplicate…" }));
		const panel = within(
			await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
		);

		// Act
		await addName(panel);
		await userEvent.click(
			panel.getByRole("button", { name: "Add 2 generators to draft" }),
		);

		// Assert
		expect(await stored()).toMatchObject({
			entries: ["Z1 gas 2", "Z1 gas 3"].map((name) =>
				create(name, { bus: "Z1", p_nom: 1600 }),
			),
		});
	});
});

describe("separate values", () => {
	const SHARED_P_NOM = /^p_nom(?! for)/;

	async function panelWithNames(count: number) {
		await open();
		const panel = await openPanel();
		await setText(panel, "Name", "G1");
		for (let i = 1; i < count; i++) await addName(panel);
		return panel;
	}

	const separate = (panel: ReturnType<typeof within>, label: string) =>
		userEvent.click(
			panel.getByRole("button", { name: `Separate values for ${label}` }),
		);

	const cellOf = (panel: ReturnType<typeof within>, label: string) =>
		panel.getByRole("textbox", { name: label }) as HTMLInputElement;

	const valuesOf = (
		panel: ReturnType<typeof within>,
		label: string,
		names: readonly string[],
	) => names.map((name) => cellOf(panel, `${label} for ${name}`).value);

	async function typeIn(
		panel: ReturnType<typeof within>,
		label: string,
		text: string,
	) {
		const input = panel.getByRole("textbox", { name: label });
		await userEvent.clear(input);
		await userEvent.type(input, text);
	}

	async function pickIn(
		panel: ReturnType<typeof within>,
		label: string,
		name: string,
	) {
		const input = panel.getByRole("combobox", { name: label });
		await userEvent.clear(input);
		await userEvent.type(input, name);
		await userEvent.keyboard("{Escape}");
	}

	const submit = (panel: ReturnType<typeof within>, count: number) =>
		userEvent.click(
			panel.getByRole("button", { name: `Add ${count} generators to draft` }),
		);

	async function storedBodies() {
		const draft = (await stored()) as { entries: { body: object }[] };
		return draft.entries.map((entry) => entry.body);
	}

	test("Separate values shows only with two or more names", async () => {
		// Arrange
		await open();
		const panel = await openPanel();
		const single = panel.queryByRole("button", {
			name: "Separate values for P nom",
		});

		// Act
		await addName(panel);

		// Assert
		expect(single).toBeNull();
		expect(
			panel.getByRole("button", { name: "Separate values for P nom" }),
		).toBeInTheDocument();
	});

	test("switching to separate values copies the shared value into every name, and focus stays on the link", async () => {
		// Arrange
		const panel = await panelWithNames(3);
		await setText(panel, "p_nom", "100");

		// Act
		await separate(panel, "P nom");

		// Assert
		expect(valuesOf(panel, "P nom", ["G1", "G2", "G3"])).toEqual([
			"100",
			"100",
			"100",
		]);
		expect(panel.queryByRole("textbox", { name: SHARED_P_NOM })).toBeNull();
		expect(
			panel.getByRole("button", { name: "Single value for P nom" }),
		).toHaveFocus();
	});

	test("three names with P nom separate and Bus shared give three creates", async () => {
		// Arrange
		const panel = await panelWithNames(3);
		await pickBus(panel, "Z2");
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G1", "100");
		await typeIn(panel, "P nom for G2", "250");

		// Act
		await submit(panel, 3);

		// Assert
		expect(await storedBodies()).toEqual([
			{ bus: "Z2", p_nom: 100 },
			{ bus: "Z2", p_nom: 250 },
			{ bus: "Z2" },
		]);
	});

	test("a separate field gives each name its own value, a shared field gives every name the same one, and an empty value is left out", async () => {
		// Arrange
		const panel = await panelWithNames(3);
		await pickBus(panel, "Z2");
		await userEvent.click(panel.getByRole("button", { name: /^Operation/ }));
		await setText(panel, "Efficiency", "0.9");
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G1", "100");
		await typeIn(panel, "P nom for G3", "300");

		// Act
		await submit(panel, 3);

		// Assert
		expect(await storedBodies()).toEqual([
			{ bus: "Z2", efficiency: 0.9, p_nom: 100 },
			{ bus: "Z2", efficiency: 0.9 },
			{ bus: "Z2", efficiency: 0.9, p_nom: 300 },
		]);
	});

	test("separate bool and reference fields use their own controls, named for each name", async () => {
		// Arrange
		arrange({ fields: { generators: [...FIELDS, COMMITTABLE] }, rows: ROWS });
		const panel = await panelWithNames(2);
		await separate(panel, "Bus");
		await separate(panel, "Committable");

		// Act
		await pickIn(panel, "Bus for G1", "Z1");
		await pickIn(panel, "Bus for G2", "Z2");
		await userEvent.click(
			panel.getByRole("switch", { name: "Committable for G2" }),
		);
		await submit(panel, 2);

		// Assert
		expect(await storedBodies()).toEqual([
			{ bus: "Z1" },
			{ bus: "Z2", committable: true },
		]);
	});

	test("a failed read of a reference's names shows the error and Try again in each cell", async () => {
		// Arrange
		let fail = true;
		server.use(
			getListComponentsMockHandler(({ params }) => {
				if (params.type === "buses" && fail)
					throw HttpResponse.json(BOOM, { status: 500 });
				return rowsPage(params.type);
			}),
		);
		const panel = await panelWithNames(2);
		await separate(panel, "Bus");
		await pickIn(panel, "Bus for G1", "Z1");
		await pickIn(panel, "Bus for G2", "Z2");
		await submit(panel, 2);
		expect(
			await panel.findAllByText("The bus names could not be read."),
		).toHaveLength(2);
		fail = false;

		// Act
		await userEvent.click(
			panel.getAllByRole("button", { name: "Try again" }).at(0) as HTMLElement,
		);

		// Assert
		await waitFor(() =>
			expect(panel.queryByText("Reading the bus names…")).toBeNull(),
		);
		expect(panel.queryByText("The bus names could not be read.")).toBeNull();
		await submit(panel, 2);
		expect(await storedBodies()).toEqual([{ bus: "Z1" }, { bus: "Z2" }]);
	});

	test("Single value reverts the field to the first name's value, with no prompt", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await pickBus(panel, "Z1");
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G1", "100");
		await typeIn(panel, "P nom for G2", "250");

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: "Single value for P nom" }),
		);

		// Assert
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(panel.getByRole("textbox", { name: SHARED_P_NOM })).toHaveValue(
			"100",
		);
		expect(
			panel.getByRole("button", { name: "Separate values for P nom" }),
		).toHaveFocus();
		await submit(panel, 2);
		expect(await storedBodies()).toEqual([
			{ bus: "Z1", p_nom: 100 },
			{ bus: "Z1", p_nom: 100 },
		]);
	});

	test("a shared required field is checked once, and a separate one on each name with the error on that name's input", async () => {
		// Arrange
		const panel = await panelWithNames(3);
		await submit(panel, 3);
		const shared = panel.getAllByText("Bus is required.");
		await separate(panel, "Bus");
		await pickIn(panel, "Bus for G1", "Z1");

		// Act
		await submit(panel, 3);

		// Assert
		expect(shared).toHaveLength(1);
		expect(
			panel.getByRole("combobox", { name: "Bus for G1" }),
		).not.toHaveAttribute("aria-invalid", "true");
		expect(
			panel.getByRole("combobox", { name: "Bus for G2" }),
		).toHaveAccessibleDescription("Bus is required.");
		expect(
			panel.getByRole("combobox", { name: "Bus for G3" }),
		).toHaveAccessibleDescription("Bus is required.");
		expect(await stored()).toBeUndefined();
	});

	test("a separate value that does not parse refuses the add, with the error on that name's input", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await pickBus(panel, "Z1");
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G2", "lots");

		// Act
		await submit(panel, 2);

		// Assert
		expect(cellOf(panel, "P nom for G1")).not.toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(cellOf(panel, "P nom for G2")).toHaveAccessibleDescription(
			"Enter a number.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("a refused separate value is named in an alert, so a folded section does not hide it", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await pickBus(panel, "Z1");
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G2", "lots");
		await userEvent.click(panel.getByRole("button", { name: /^Capacity/ }));

		// Act
		await submit(panel, 2);

		// Assert
		expect(panel.getByText("P nom for G2: Enter a number.")).toHaveAttribute(
			"role",
			"alert",
		);
	});

	test("a refused separate value alone opens its folded section and focuses the cell", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await pickBus(panel, "Z1");
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G2", "lots");
		await userEvent.click(panel.getByRole("button", { name: /^Capacity/ }));

		// Act
		await submit(panel, 2);

		// Assert
		expect(panel.getByRole("button", { name: /^Capacity/ })).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		expect(cellOf(panel, "P nom for G2")).toHaveFocus();
	});

	test("a shared field and a separate cell both invalid open both sections and focus the first", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G2", "lots");
		await userEvent.click(panel.getByRole("button", { name: /^Required/ }));
		await userEvent.click(panel.getByRole("button", { name: /^Capacity/ }));

		// Act
		await submit(panel, 2);

		// Assert
		expect(panel.getByRole("button", { name: /^Required/ })).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		expect(panel.getByRole("button", { name: /^Capacity/ })).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		expect(panel.getByRole("combobox", { name: /^bus/ })).toHaveFocus();
		expect(cellOf(panel, "P nom for G2")).toHaveAccessibleDescription(
			"Enter a number.",
		);
	});

	test("a separate-value alert is gone once a later submit fails elsewhere", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await pickBus(panel, "Z1");
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G2", "lots");
		await submit(panel, 2);
		expect(panel.getByText("P nom for G2: Enter a number.")).toBeVisible();
		await typeIn(panel, "P nom for G2", "5");
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 1" }));

		// Act
		await submit(panel, 2);

		// Assert
		expect(panel.queryByText("P nom for G2: Enter a number.")).toBeNull();
	});

	test("a failed read of an optional reference's names shows Try again in each cell", async () => {
		// Arrange
		let fail = true;
		server.use(
			getListComponentsMockHandler(({ params }) => {
				if (params.type === "carriers" && fail)
					throw HttpResponse.json(BOOM, { status: 500 });
				return rowsPage(params.type);
			}),
		);
		const panel = await panelWithNames(2);

		// Act
		await separate(panel, "Carrier");

		// Assert
		expect(
			await panel.findAllByText("The carrier names could not be read."),
		).toHaveLength(2);
		fail = false;
		await userEvent.click(
			panel.getAllByRole("button", { name: "Try again" }).at(0) as HTMLElement,
		);
		await waitFor(() =>
			expect(
				panel.queryByText("The carrier names could not be read."),
			).toBeNull(),
		);
	});

	test("a blank or repeated name is numbered in its cell's label", async () => {
		// Arrange
		const panel = await panelWithNames(3);
		await separate(panel, "P nom");

		// Act
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 2" }));
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 3" }));
		await userEvent.type(panel.getByRole("textbox", { name: "Name 3" }), "G1");

		// Assert
		expect(
			panel
				.getAllByRole("textbox", { name: /^P nom for / })
				.map((input) => input.getAttribute("aria-label")),
		).toEqual([
			"P nom for G1 (Name 1)",
			"P nom for Name 2",
			"P nom for G1 (Name 3)",
		]);
	});

	test("a name that reads as another cell's number is numbered too", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await separate(panel, "P nom");

		// Act
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 1" }));
		await userEvent.type(
			panel.getByRole("textbox", { name: "Name 1" }),
			"Name 2",
		);
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 2" }));

		// Assert
		expect(
			panel
				.getAllByRole("textbox", { name: /^P nom for / })
				.map((input) => input.getAttribute("aria-label")),
		).toEqual(["P nom for Name 2 (Name 1)", "P nom for Name 2"]);
	});

	test("a name that reads as another cell's numbered label is numbered too", async () => {
		// Arrange
		const panel = await panelWithNames(3);
		await separate(panel, "P nom");

		// Act
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 1" }));
		await userEvent.type(
			panel.getByRole("textbox", { name: "Name 1" }),
			"Name 2",
		);
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 2" }));
		await userEvent.clear(panel.getByRole("textbox", { name: "Name 3" }));
		await userEvent.type(
			panel.getByRole("textbox", { name: "Name 3" }),
			"Name 2 (Name 1)",
		);

		// Assert
		expect(
			panel
				.getAllByRole("textbox", { name: /^P nom for / })
				.map((input) => input.getAttribute("aria-label")),
		).toEqual([
			"P nom for Name 2 (Name 1)",
			"P nom for Name 2",
			"P nom for Name 2 (Name 1) (Name 3)",
		]);
	});

	test("separate values sit in a group named for their field", async () => {
		// Arrange
		const panel = await panelWithNames(2);

		// Act
		await separate(panel, "P nom");

		// Assert
		const group = panel.getByRole("group", { name: "P nom" });
		expect(
			within(group).getByRole("textbox", { name: "P nom for G2" }),
		).toBeInTheDocument();
	});

	test("pasting lines into a name gives each pasted name the separate value of the name it replaced", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G1", "1");
		await typeIn(panel, "P nom for G2", "2");
		await userEvent.click(panel.getByRole("textbox", { name: "Name 2" }));

		// Act
		await userEvent.paste("A\nB");

		// Assert
		expect(valuesOf(panel, "P nom", ["G1", "A", "B"])).toEqual(["1", "2", "2"]);
	});

	test("a reference warning shows on the name whose value names nothing", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await separate(panel, "Carrier");

		// Act
		await pickIn(panel, "Carrier for G2", "coal");

		// Assert
		expect(
			panel.getByRole("combobox", { name: "Carrier for G2" }),
		).toHaveAccessibleDescription(
			"No carrier named coal; saving will warn, not refuse.",
		);
		expect(
			panel.getByRole("combobox", { name: "Carrier for G1" }),
		).not.toHaveAccessibleDescription();
	});

	test("a new name copies the separate values of the name above it", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G1", "100");
		await typeIn(panel, "P nom for G2", "250");

		// Act
		await addName(panel);

		// Assert
		expect(valuesOf(panel, "P nom", ["G1", "G2", "G3"])).toEqual([
			"100",
			"250",
			"250",
		]);
	});

	test("removing names down to one returns the single form, keeping the remaining name's value", async () => {
		// Arrange
		const panel = await panelWithNames(2);
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G1", "100");
		await typeIn(panel, "P nom for G2", "250");

		// Act
		await userEvent.click(panel.getByRole("button", { name: "Remove name 1" }));

		// Assert
		expect(panel.getByRole("textbox", { name: SHARED_P_NOM })).toHaveValue(
			"250",
		);
		expect(
			panel.queryByRole("button", { name: /^(Separate|Single) value/ }),
		).toBeNull();
	});

	test("removing a middle name keeps each other name's separate values", async () => {
		// Arrange
		const panel = await panelWithNames(3);
		await separate(panel, "P nom");
		await typeIn(panel, "P nom for G1", "1");
		await typeIn(panel, "P nom for G2", "2");
		await typeIn(panel, "P nom for G3", "3");

		// Act
		await userEvent.click(panel.getByRole("button", { name: "Remove name 2" }));

		// Assert
		expect(valuesOf(panel, "P nom", ["G1", "G3"])).toEqual(["1", "3"]);
	});

	test("a separate value of a field whose name holds brackets is written under its own name", async () => {
		// Arrange
		const dimensioned = "cost_flow_cap[costs=monetary]";
		arrange({
			fields: {
				generators: [...FIELDS, field(dimensioned, { default: 0, rank: 4 })],
			},
			rows: ROWS,
		});
		const panel = await panelWithNames(2);
		await pickBus(panel, "Z1");
		await separate(panel, "Cost flow cap[costs=monetary]");
		await typeIn(panel, "Cost flow cap[costs=monetary] for G1", "5");
		await typeIn(panel, "Cost flow cap[costs=monetary] for G2", "7");

		// Act
		await submit(panel, 2);

		// Assert
		expect(await storedBodies()).toEqual([
			{ bus: "Z1", [dimensioned]: 5 },
			{ bus: "Z1", [dimensioned]: 7 },
		]);
	});

	test("a series field has no Separate values link", async () => {
		// Arrange
		await open();
		const menu = await rangeMenu("Z1 gas", "p_nom");
		await userEvent.click(menu.getByRole("menuitem", { name: "Duplicate…" }));
		const panel = within(
			await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
		);

		// Act
		await addName(panel);

		// Assert
		expect(panel.getByLabelText(/^p_max_pu/)).toBeInTheDocument();
		expect(
			panel.getByRole("button", { name: "Separate values for P nom" }),
		).toBeInTheDocument();
		expect(
			panel.queryByRole("button", { name: "Separate values for P max pu" }),
		).toBeNull();
	});
});

describe("starting values", () => {
	const CARRIERS = [
		{ component_type: "Carrier", name: "gas", color: COLOUR_SEQUENCE[0] },
	] as ComponentBody[];

	function arrangeCarriers() {
		arrange({
			fields: {
				...FIELDS_BY_TYPE,
				carriers: [field("color", { value_type: "string", rank: 1 })],
			},
			rows: { ...ROWS, carriers: CARRIERS },
		});
	}

	async function openCarriers() {
		await renderWithRouter({
			initialLocation: `${NETWORK}/components/carriers`,
		});
		await screen.findByTestId(gridTestId.cell("gas", "name"));
	}

	const createdBodies = async () =>
		(
			(await stored()) as { entries: { body: Record<string, unknown> }[] }
		).entries.map((entry) => entry.body);

	test("Add a row gives a carrier the first colour no carrier uses, drawn as a box beside its text", async () => {
		// Arrange
		arrangeCarriers();
		await openCarriers();

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Add carrier" }));

		// Assert
		await waitFor(async () =>
			expect(await createdBodies()).toEqual([{ color: COLOUR_SEQUENCE[1] }]),
		);
		const added = await screen.findByTestId(
			gridTestId.cell("New carrier 1", "color"),
		);
		expect(added).toHaveTextContent(COLOUR_SEQUENCE[1] ?? "");
		expect(
			(added.querySelector("[aria-hidden]") as HTMLElement | null)?.style
				.backgroundColor,
		).not.toBe("");
	});

	test("Add a row fills a required reference that has one name to choose", async () => {
		// Arrange
		arrange({
			fields: FIELDS_BY_TYPE,
			rows: {
				...ROWS,
				buses: [{ component_type: "Bus", name: "Z1" }] as ComponentBody[],
			},
		});
		await open();

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Add generator" }),
		);

		// Assert
		await waitFor(async () =>
			expect(await createdBodies()).toEqual([{ bus: "Z1" }]),
		);
	});

	test("separate colours give each name its own, and a name added later the next free one", async () => {
		// Arrange
		arrangeCarriers();
		await openCarriers();
		await userEvent.click(
			screen.getByRole("button", { name: "More ways to add carriers" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Add in a panel…" }),
		);
		const panel = within(
			await screen.findByRole("form", { name: "Add carriers" }),
		);
		await setText(panel, "Name", "solar");
		await addName(panel);

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: /^Separate values for color/i }),
		);
		await addName(panel);

		// Assert
		const cells = () =>
			panel
				.getAllByRole("textbox", { name: /^color for /i })
				.map((each) => (each as HTMLInputElement).value);
		await waitFor(() =>
			expect(cells()).toEqual([
				"#f5c518",
				COLOUR_SEQUENCE[1],
				COLOUR_SEQUENCE[2],
			]),
		);

		// Act
		const last = panel.getAllByRole("textbox", { name: /^color for /i }).at(-1);
		if (last === undefined) throw new Error("No colour cells");
		await userEvent.clear(last);
		await userEvent.type(last, "#123456");
		await addName(panel);

		// Assert
		await waitFor(() =>
			expect(cells()).toEqual([
				"#f5c518",
				COLOUR_SEQUENCE[1],
				"#123456",
				COLOUR_SEQUENCE[2],
			]),
		);
	});

	test("merging split colours back keeps a colour of the form's own following the first name", async () => {
		// Arrange
		arrangeCarriers();
		await openCarriers();
		await userEvent.click(
			screen.getByRole("button", { name: "More ways to add carriers" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Add in a panel…" }),
		);
		const panel = within(
			await screen.findByRole("form", { name: "Add carriers" }),
		);
		await addName(panel);
		await userEvent.click(
			panel.getByRole("button", { name: /^Separate values for color/i }),
		);
		const cells = () =>
			panel.getAllByRole("textbox", {
				name: /^color for /i,
			}) as HTMLInputElement[];
		await waitFor(() =>
			expect(cells().map((each) => each.value)).toEqual([
				COLOUR_SEQUENCE[1],
				COLOUR_SEQUENCE[2],
			]),
		);
		const second = cells()[1];
		if (second === undefined) throw new Error("No second cell");
		await userEvent.clear(second);
		await userEvent.type(second, COLOUR_SEQUENCE[1] ?? "");
		await waitFor(() => expect(cells()[0]).toHaveValue(COLOUR_SEQUENCE[2]));

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: /^Single value for color/i }),
		);
		await setText(panel, "Name 1", "solar");

		// Assert
		await waitFor(() =>
			expect(
				panel.getByLabelText("color", { exact: false, selector: "input" }),
			).toHaveValue("#f5c518"),
		);
	});

	test("a colour the user types into the first split cell stays theirs once merged back", async () => {
		// Arrange
		arrangeCarriers();
		await openCarriers();
		await userEvent.click(
			screen.getByRole("button", { name: "More ways to add carriers" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Add in a panel…" }),
		);
		const panel = within(
			await screen.findByRole("form", { name: "Add carriers" }),
		);
		await addName(panel);
		await userEvent.click(
			panel.getByRole("button", { name: /^Separate values for color/i }),
		);
		const cells = () =>
			panel.getAllByRole("textbox", {
				name: /^color for /i,
			}) as HTMLInputElement[];
		await waitFor(() => expect(cells()[0]).toHaveValue(COLOUR_SEQUENCE[1]));
		const [first, second] = cells();
		if (first === undefined || second === undefined)
			throw new Error("No colour cells");
		await userEvent.clear(second);
		await userEvent.type(second, COLOUR_SEQUENCE[1] ?? "");
		await waitFor(() => expect(first).toHaveValue(COLOUR_SEQUENCE[2]));
		await userEvent.clear(first);
		await userEvent.type(first, COLOUR_SEQUENCE[1] ?? "");

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: /^Single value for color/i }),
		);
		await setText(panel, "Name 1", "solar");

		// Assert
		expect(
			panel.getByLabelText("color", { exact: false, selector: "input" }),
		).toHaveValue(COLOUR_SEQUENCE[1]);
	});

	test("a split colour the user cleared stays empty once merged back", async () => {
		// Arrange
		arrangeCarriers();
		await openCarriers();
		await userEvent.click(
			screen.getByRole("button", { name: "More ways to add carriers" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Add in a panel…" }),
		);
		const panel = within(
			await screen.findByRole("form", { name: "Add carriers" }),
		);
		await addName(panel);
		await userEvent.click(
			panel.getByRole("button", { name: /^Separate values for color/i }),
		);
		const [first] = panel.getAllByRole("textbox", {
			name: /^color for /i,
		}) as HTMLInputElement[];
		if (first === undefined) throw new Error("No colour cells");
		await waitFor(() => expect(first).toHaveValue(COLOUR_SEQUENCE[1]));
		await userEvent.clear(first);

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: /^Single value for color/i }),
		);
		await setText(panel, "Name 1", "solar");

		// Assert
		expect(
			panel.getByLabelText("color", { exact: false, selector: "input" }),
		).toHaveValue("");
	});

	test("a split colour cell the user clears stays clear, though it already showed its own colour", async () => {
		// Arrange
		arrangeCarriers();
		await openCarriers();
		await userEvent.click(
			screen.getByRole("button", { name: "More ways to add carriers" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Add in a panel…" }),
		);
		const panel = within(
			await screen.findByRole("form", { name: "Add carriers" }),
		);
		await setText(panel, "Name", "wind");
		await addName(panel);
		await setText(panel, "Name 2", "onwind");
		await userEvent.click(
			panel.getByRole("button", { name: /^Separate values for color/i }),
		);
		const second = panel.getByRole("textbox", { name: /^color for onwind/i });
		await waitFor(() => expect(second).toHaveValue("#2a9d8f"));

		// Act
		await userEvent.clear(second);
		await setText(panel, "Name 1", "onshore wind");

		// Assert
		expect(second).toHaveValue("");
	});

	test("the Add form's colour follows the name until it is changed, and each name takes its own", async () => {
		// Arrange
		arrangeCarriers();
		await openCarriers();
		await userEvent.click(
			screen.getByRole("button", { name: "More ways to add carriers" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Add in a panel…" }),
		);
		const panel = within(
			await screen.findByRole("form", { name: "Add carriers" }),
		);
		const colour = () =>
			panel.getByLabelText("color", { exact: false, selector: "input" });
		await waitFor(() => expect(colour()).toHaveValue(COLOUR_SEQUENCE[1]));

		// Act
		await setText(panel, "Name", "solar");

		// Assert
		await waitFor(() => expect(colour()).toHaveValue("#f5c518"));
		expect(
			(
				colour()
					.closest('[data-slot="input-group"]')
					?.querySelector("span[style]") as HTMLElement | null
			)?.style.backgroundColor,
		).toBe("rgb(245, 197, 24)");

		// Act
		await userEvent.clear(colour());
		await userEvent.type(colour(), "#123456");
		await setText(panel, "Name", "wind");

		// Assert
		expect(colour()).toHaveValue("#123456");

		// Act
		await userEvent.clear(colour());
		await userEvent.type(colour(), "#f5c518");
		await setText(panel, "Name", "solar");

		// Act
		await addName(panel);
		await userEvent.click(
			panel.getByRole("button", { name: "Add 2 carriers to draft" }),
		);

		// Assert
		await waitFor(async () =>
			expect((await createdBodies()).map((body) => body.color)).toEqual([
				"#f5c518",
				COLOUR_SEQUENCE[1],
			]),
		);
	});
});
