import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListComponentReferrersMockHandler } from "#/sdk/generated/components/components.msw";
import type { ComponentBatchWrite } from "#/sdk/generated/model/componentBatchWrite";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentReferrersQuery } from "#/sdk/generated/model/componentReferrersQuery";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { ReferrersOfComponent } from "#/sdk/generated/model/referrersOfComponent";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "#/sdk/generated/registry/registry.msw";
import { storeDraft, storedDraft } from "#/test/draft";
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
	version,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { act, screen, userEvent, waitFor, within } from "#/test/render";
import { server } from "#/test/server";
import { draftKey } from "./draft/store";

const busField = (name: string) =>
	field(name, {
		display_name: name,
		value_type: "string",
		required: true,
		references: fieldReference("Bus"),
	});

const DESCRIPTIONS: Record<string, ComponentTypeDescription> = {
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
			{
				component_type: "Line",
				field: "bus1",
				pattern: null,
			},
		],
	}),
	generators: componentTypeDescription("Generator", "generators", {
		fields: [
			busField("bus"),
			field("carrier", {
				display_name: "Carrier",
				value_type: "string",
				default: "",
				references: fieldReference("Carrier", { strength: "advisory" }),
			}),
		],
	}),
	lines: componentTypeDescription("Line", "lines", {
		fields: [busField("bus0"), busField("bus1")],
	}),
	carriers: componentTypeDescription("Carrier", "carriers"),
};

const SAVED: Record<string, ComponentBody[]> = {
	buses: [
		component("Bus", "ES1"),
		component("Bus", "ES2"),
		component("Bus", "ES3"),
	],
	generators: [
		component("Generator", "ES1-solar", { bus: "ES1", carrier: "solar" }),
		component("Generator", "ES3-ccgt", { bus: "ES3" }),
		component("Generator", "ES3-solar", { bus: "ES3" }),
	],
	lines: [component("Line", "ES2-ES3", { bus0: "ES2", bus1: "ES3" })],
	carriers: [component("Carrier", "solar")],
};

const AFTER_SAVE: Record<string, ComponentBody[]> = {
	...SAVED,
	buses: [component("Bus", "ES1"), component("Bus", "ES2")],
	generators: [
		component("Generator", "ES1-solar", { bus: "ES1", carrier: "solar" }),
	],
	lines: [],
};

const ccgt = { type: "generators", name: "ES3-ccgt" };
const es3Solar = { type: "generators", name: "ES3-solar" };
const line = { type: "lines", name: "ES2-ES3" };

type Lists = Omit<ReferrersOfComponent, "type" | "name">;

const NOTHING: Lists = {
	required: [],
	cascade: [],
	advisory: [],
};

const REFERRERS: Record<string, Lists> = {
	"buses/ES3": {
		required: [
			{ ...ccgt, attribute: "bus" },
			{ ...es3Solar, attribute: "bus" },
			{ ...line, attribute: "bus1" },
		],
		cascade: [ccgt, es3Solar, line],
		advisory: [],
	},
	"carriers/solar": {
		required: [],
		cascade: [],
		advisory: [{ type: "generators", name: "ES1-solar", attribute: "carrier" }],
	},
};

const IBERIA = network("Iberia 2035", "iberia-base", {
	version_id: "v-8",
	component_counts: { buses: 3, generators: 3, lines: 1, carriers: 1 },
});

const CASCADE_ES3 = {
	op: "delete",
	type: "buses",
	name: "ES3",
	cascade: true,
	referrers: [ccgt, es3Solar, line],
};

interface ReferrersRead {
	version: string | null;
	sent: ComponentReferrersQuery;
}

function arrange(answer: () => ComponentBatchWrite = () => written()) {
	const reads: ReferrersRead[] = [];
	const batches: unknown[] = [];
	let saved = false;
	server.use(
		getGetNetworkMockHandler(() =>
			saved ? { ...IBERIA, version_id: "v-9" } : IBERIA,
		),
		getListNetworksMockHandler(networkPage([IBERIA])),
		getListNetworkVersionsMockHandler({
			items: [
				version(9, "Edit", { version_id: "v-9" }),
				version(8, "Update series", { version_id: "v-8" }),
			],
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Carrier", "carriers"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Line", "lines"),
				componentTypeSummary("Load", "loads"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			HttpResponse.json(DESCRIPTIONS[String(params.type)]),
		),
		getListComponentReferrersMockHandler(async ({ request }) => {
			const sent = (await request.json()) as ComponentReferrersQuery;
			const version = new URL(request.url).searchParams.get("version");
			reads.push({ version, sent });
			return {
				version_id: "v-8",
				components: sent.components.map(({ type, name }) => ({
					type,
					name,
					...(REFERRERS[`${type}/${name}`] ?? NOTHING),
				})),
			};
		}),
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ params }) =>
				HttpResponse.json(
					componentPage(
						(saved ? AFTER_SAVE : SAVED)[String(params.type)] ?? [],
					),
				),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		http.post(
			"*/projects/:project/networks/:name/components\\:batch",
			async ({ request }) => {
				batches.push(await request.json());
				saved = true;
				return HttpResponse.json(answer());
			},
		),
	);
	return { reads, batches };
}

function written(
	overrides: Partial<ComponentBatchWrite> = {},
): ComponentBatchWrite {
	return {
		version_id: "v-9",
		components: [],
		warnings: [],
		removed: [],
		...overrides,
	};
}

async function renderGrid(type: string) {
	await renderComponentGrid(type);
	await screen.findByTestId(gridTestId.rowNode(SAVED[type]?.[0]?.name ?? ""));
}

async function select(...rows: string[]) {
	for (const row of rows) {
		await userEvent.click(
			await screen.findByTestId(gridTestId.selectionColumnCheckbox(row)),
		);
	}
}

async function openMenu(row: string, column = "name") {
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: screen.getByTestId(gridTestId.cell(row, column)),
	});
	return within(await screen.findByRole("menu"));
}

async function deleteFromMenu(row: string) {
	const menu = await openMenu(row);
	await userEvent.click(menu.getByRole("menuitem", { name: /^Delete / }));
}

function listed(dialog: ReturnType<typeof within>) {
	return dialog
		.getAllByRole("listitem")
		.map((item: HTMLElement) =>
			[...item.children].map((part) => part.textContent).join(" "),
		);
}

const isStruck = (row: string) =>
	screen
		.getByTestId(gridTestId.rowNode(row))
		.className.includes("line-through");

test("a delete with required referrers shows the closure and joins the draft as one cascade entry", async () => {
	// Arrange
	const { reads } = arrange();
	await renderGrid("buses");
	await select("ES3");

	// Act
	await deleteFromMenu("ES3");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus ES3?" }),
	);
	expect(listed(dialog)).toEqual([
		"delete Bus ES3",
		"delete Generator ES3-ccgt bus",
		"delete Generator ES3-solar bus",
		"delete Line ES2-ES3 bus1",
	]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Delete 4 components" }),
	);

	// Assert
	expect(reads).toEqual([
		{
			version: "v-8",
			sent: { components: [{ type: "buses", name: "ES3" }] },
		},
	]);
	expect(storedDraft().entries).toEqual([CASCADE_ES3]);
	await waitFor(() => expect(isStruck("ES3")).toBe(true));
	expect(screen.getByRole("button", { name: "Restore ES3" })).toBeVisible();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("saving a cascade sends cascade: true and the grid drops the removed rows", async () => {
	// Arrange
	const { batches } = arrange(() =>
		written({
			removed: [{ type: "buses", name: "ES3" }, ccgt, es3Solar, line],
		}),
	);
	storeDraft([CASCADE_ES3]);
	await renderGrid("generators");
	expect(isStruck("ES3-ccgt")).toBe(true);
	await userEvent.click(screen.getByRole("button", { name: "Save version…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "and 3 referrers" }),
	);
	expect(
		within(dialog.getByRole("list", { name: "Referrers of Bus ES3" }))
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual(["Generator ES3-ccgt", "Generator ES3-solar", "Line ES2-ES3"]);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
	expect(batches).toEqual([
		{
			title: "Delete 1 bus",
			operations: [{ op: "delete", type: "buses", name: "ES3", cascade: true }],
		},
	]);
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("ES3-ccgt")),
		).not.toBeInTheDocument(),
	);
	expect(screen.getByTestId(gridTestId.rowNode("ES1-solar"))).toBeVisible();
	expect(
		screen.queryByText(/Also removed|Not removed/),
	).not.toBeInTheDocument();
});

test("a save whose removed differs from the preview says which", async () => {
	// Arrange
	arrange(() =>
		written({
			removed: [
				{ type: "buses", name: "ES3" },
				ccgt,
				es3Solar,
				{ type: "loads", name: "ES3-load" },
			],
		}),
	);
	storeDraft([CASCADE_ES3]);
	await renderGrid("generators");
	await userEvent.click(screen.getByRole("button", { name: "Save version…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
	expect(screen.getByText("Also removed: Load ES3-load.")).toBeInTheDocument();
	expect(screen.getByText("Not removed: Line ES2-ES3.")).toBeInTheDocument();
});

test("a referrer the draft already moved is left out of the preview", async () => {
	// Arrange
	arrange();
	const moved = {
		op: "update",
		type: "generators",
		name: "ES3-ccgt",
		patch: { bus: "ES1" },
		before: { bus: "ES3" },
	};
	storeDraft([moved]);
	await renderGrid("buses");
	await select("ES3");

	// Act
	await deleteFromMenu("ES3");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus ES3?" }),
	);
	expect(listed(dialog)).toEqual([
		"delete Bus ES3",
		"delete Generator ES3-solar bus",
		"delete Line ES2-ES3 bus1",
	]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Delete 3 components" }),
	);

	// Assert
	expect(storedDraft().entries).toEqual([
		moved,
		{ ...CASCADE_ES3, referrers: [es3Solar, line] },
	]);
});

test("a referrer another tab moves off while the dialog is open leaves the delete, and keeps its move", async () => {
	// Arrange
	arrange();
	await renderGrid("buses");
	await select("ES3");
	await deleteFromMenu("ES3");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus ES3?" }),
	);
	const moved = {
		op: "update",
		type: "generators",
		name: "ES3-ccgt",
		patch: { bus: "ES1" },
		before: { bus: "ES3" },
	};

	// Act
	act(() => {
		storeDraft([moved]);
		window.dispatchEvent(
			new StorageEvent("storage", {
				key: draftKey("Iberia 2035", "iberia-base"),
			}),
		);
	});
	await userEvent.click(
		await dialog.findByRole("button", { name: "Delete 3 components" }),
	);

	// Assert
	expect(storedDraft().entries).toEqual([
		moved,
		{ ...CASCADE_ES3, referrers: [es3Solar, line] },
	]);
});

test("a plain delete with only advisory referrers warns, and joins the draft without cascade", async () => {
	// Arrange
	arrange();
	await renderGrid("carriers");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Delete solar" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete carrier solar?" }),
	);
	expect(listed(dialog)).toEqual(["delete Carrier solar"]);
	expect(
		dialog.getByText("Generator ES1-solar's carrier will name nothing."),
	).toBeVisible();
	await userEvent.click(
		dialog.getByRole("button", { name: "Delete 1 component" }),
	);

	// Assert
	expect(storedDraft().entries).toEqual([
		{
			op: "delete",
			type: "carriers",
			name: "solar",
			cascade: false,
			referrers: [],
		},
	]);
});

test("deleting a draft create just removes it from the draft", async () => {
	// Arrange
	const { reads } = arrange();
	storeDraft([{ op: "create", type: "buses", name: "ES9", body: {} }]);
	await renderGrid("buses");
	await select("ES9");

	// Act
	await deleteFromMenu("ES9");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("ES9")),
		).not.toBeInTheDocument(),
	);
	expect(storedDraft()).toBeNull();
	expect(reads).toEqual([]);
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("Restore on a row a cascade takes reverts that delete", async () => {
	// Arrange
	arrange();
	storeDraft([CASCADE_ES3]);
	await renderGrid("generators");
	expect(isStruck("ES3-ccgt")).toBe(true);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Restore ES3-ccgt" }),
	);

	// Assert
	expect(storedDraft()).toBeNull();
	await waitFor(() => expect(isStruck("ES3-ccgt")).toBe(false));
	expect(screen.getByRole("button", { name: "Delete ES3-ccgt" })).toBeVisible();
});

const G_NEW = {
	op: "create",
	type: "generators",
	name: "G-new",
	body: { bus: "ES3" },
};

async function openEs3Delete() {
	await renderGrid("buses");
	await select("ES3");
	await deleteFromMenu("ES3");
	return within(await screen.findByRole("dialog", { name: "Delete bus ES3?" }));
}

test("a component the draft creates on the target is in the preview, marked unsaved, and leaves the draft", async () => {
	// Arrange
	arrange();
	storeDraft([G_NEW]);

	// Act
	const dialog = await openEs3Delete();
	expect(listed(dialog)).toEqual([
		"delete Bus ES3",
		"delete Generator ES3-ccgt bus",
		"delete Generator ES3-solar bus",
		"delete Line ES2-ES3 bus1",
		"delete Generator G-new bus unsaved",
	]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Delete 5 components" }),
	);

	// Assert
	expect(storedDraft().entries).toEqual([CASCADE_ES3]);
});

test("saving after the delete sends no create for the draft's referrer", async () => {
	// Arrange
	const { batches } = arrange(() =>
		written({
			removed: [{ type: "buses", name: "ES3" }, ccgt, es3Solar, line],
		}),
	);
	storeDraft([G_NEW]);
	const dialog = await openEs3Delete();
	await userEvent.click(
		dialog.getByRole("button", { name: "Delete 5 components" }),
	);
	await userEvent.click(screen.getByRole("button", { name: "Save version…" }));
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);

	// Act
	await userEvent.click(save.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
	expect(batches).toEqual([
		{
			title: "Delete 1 bus",
			operations: [{ op: "delete", type: "buses", name: "ES3", cascade: true }],
		},
	]);
});

test("with no row checked, Delete in the right-click menu deletes the rows the range covers", async () => {
	// Arrange
	const { reads } = arrange();
	await renderGrid("generators");
	await userEvent.click(
		screen.getByTestId(gridTestId.cell("ES3-ccgt", "name")),
	);
	await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	const menu = await openMenu("ES3-ccgt");
	await userEvent.click(
		menu.getByRole("menuitem", { name: "Delete 2 components" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: /^Delete 2 / }),
	);
	expect(listed(dialog)).toEqual([
		"delete Generator ES3-ccgt",
		"delete Generator ES3-solar",
	]);
	expect(reads).toEqual([
		{ version: "v-8", sent: { components: [ccgt, es3Solar] } },
	]);
});

test("Undo takes a delete back as one step", async () => {
	// Arrange
	arrange();
	await renderGrid("carriers");
	await deleteFromMenu("solar");
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Delete carrier solar?" }),
		).getByRole("button", { name: "Delete 1 component" }),
	);
	await waitFor(() => expect(isStruck("solar")).toBe(true));
	const undo = within(screen.getByRole("region", { name: "Draft" })).getByRole(
		"button",
		{ name: "Undo" },
	);

	// Act
	await userEvent.click(undo);

	// Assert
	await waitFor(() => expect(isStruck("solar")).toBe(false));
	expect(storedDraft()?.entries ?? []).toEqual([]);
});
