import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { ComponentBatchWrite } from "@tz-ps-conductor/sdk/generated/model/componentBatchWrite";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { describe, expect, test, vi } from "vitest";
import {
	readSeriesDraft,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	storeDraft,
	storeDraftFromAnotherTab,
	storedDraft,
} from "#/test/draft";
import {
	capabilities,
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
	version,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { problemResponse } from "#/test/problem";
import { fireEvent, screen, userEvent, waitFor, within } from "#/test/render";
import {
	captureBatches,
	capturePatches,
	formParts,
	LABELS,
	serveTypeSeries,
} from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const DESCRIPTIONS: Record<string, ComponentTypeDescription> = {
	generators: componentTypeDescription("Generator", "generators", {
		fields: [
			field("bus", { display_name: "Bus", value_type: "string" }),
			field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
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
		],
	}),
};

const SAVED: Record<string, ComponentBody[]> = {
	generators: [
		component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 }),
		component("Generator", "ES1-ccgt", { bus: "ES3", p_nom: 3300 }),
	],
	buses: [component("Bus", "ES1"), component("Bus", "ES3")],
};

const AFTER_SAVE: Record<string, ComponentBody[]> = {
	generators: [
		component("Generator", "ES1-ccgt", { bus: "ES3-north", p_nom: 3450 }),
	],
	buses: [component("Bus", "ES1"), component("Bus", "ES3-north")],
};

const IBERIA = network("Iberia 2035", "iberia-base", {
	version_id: "v-8",
	component_counts: { generators: 2, buses: 2 },
});

const RENAME = {
	op: "update",
	type: "buses",
	name: "ES3",
	patch: { name: "ES3-north" },
	before: { name: "ES3" },
};

function updateCcgt(p_nom: number) {
	return {
		op: "update",
		type: "generators",
		name: "ES1-ccgt",
		patch: { p_nom },
		before: { p_nom: 3300 },
	};
}

const DELETE_SOLAR = {
	op: "delete",
	type: "generators",
	name: "ES1-solar",
	cascade: false,
	referrers: [],
};

interface Sent {
	ifMatch: string | null;
	body: unknown;
}

function arrange(answer: () => Response | ComponentBatchWrite) {
	const sent: Sent[] = [];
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
				componentTypeSummary("Generator", "generators"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			HttpResponse.json(DESCRIPTIONS[String(params.type)]),
		),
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
				sent.push({
					ifMatch: request.headers.get("If-Match"),
					body: await request.json(),
				});
				const answered = answer();
				if (answered instanceof Response) {
					return answered;
				}
				saved = true;
				return HttpResponse.json(answered);
			},
		),
	);
	return sent;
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

async function openSave() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version…" }),
	);
	return within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
}

test("save posts the operations in order with If-Match and the title, then clears the draft", async () => {
	// Arrange
	const sent = arrange(() =>
		written({ removed: [{ type: "generators", name: "ES1-solar" }] }),
	);
	storeDraft([updateCcgt(3450), DELETE_SOLAR, RENAME]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
	expect(sent).toEqual([
		{
			ifMatch: '"v-8"',
			body: {
				title: "Edit 1 generator, 1 bus; delete 1 generator",
				operations: [
					{
						op: "update",
						type: "buses",
						name: "ES3",
						body: { name: "ES3-north" },
					},
					{
						op: "update",
						type: "generators",
						name: "ES1-ccgt",
						body: { p_nom: 3450 },
					},
					{ op: "delete", type: "generators", name: "ES1-solar" },
				],
			},
		},
	]);
	expect(storedDraft()).toBeNull();
	expect(
		screen.queryByRole("region", { name: "Draft" }),
	).not.toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("ES1-solar")),
		).not.toBeInTheDocument(),
	);
	expect(
		screen.getByTestId(gridTestId.cell("ES1-ccgt", "bus")),
	).toHaveTextContent("ES3-north");
});

test("what another tab drafts while a save is in flight stays in the draft after it, on the version it was drafted on", async () => {
	// Arrange
	const series = { generators: { p_max_pu: { "ES1-ccgt": { "0": "0.5" } } } };
	arrange(() => {
		storeDraftFromAnotherTab([updateCcgt(3450), RENAME], { series });
		return written();
	});
	storeDraft([updateCcgt(3450)]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
	await waitFor(() =>
		expect(storedDraft()).toEqual({ baseVersion: "v-8", entries: [RENAME] }),
	);
	expect(readSeriesDraft("Iberia 2035", "iberia-base")?.draft?.changes).toEqual(
		series,
	);
	const bar = within(await screen.findByRole("region", { name: "Draft" }));
	expect(await bar.findByText("STALE")).toBeInTheDocument();
});

test("the title is the suggested one or the person's, and a description goes only when written", async () => {
	// Arrange
	const sent = arrange(() => written());
	storeDraft([updateCcgt(3450)]);
	await renderComponentGrid();
	const dialog = await openSave();
	const title = dialog.getByRole("textbox", { name: "Title" });
	expect(title).toHaveValue("Edit 1 generator");

	// Act
	await userEvent.clear(title);
	await userEvent.type(title, "Repower the CCGT");
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description" }),
		"Raised to the 2035 plan.",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.body).toMatchObject({
		title: "Repower the CCGT",
		description: "Raised to the 2035 plan.",
	});
});

test("a blank title cannot be saved", async () => {
	// Arrange
	arrange(() => written());
	storeDraft([updateCcgt(3450)]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.clear(dialog.getByRole("textbox", { name: "Title" }));

	// Assert
	expect(dialog.getByRole("button", { name: "Save version" })).toBeDisabled();
});

test("a refused save marks the cell with the server's message and keeps the draft", async () => {
	// Arrange
	arrange(() =>
		problemResponse(
			422,
			"invalid-component-attributes",
			"operations[1]: the component's attributes are not valid",
			{
				errors: [
					{
						location: "operations[1].p_nom",
						message: "Input should be greater than or equal to 0",
					},
				],
			},
		),
	);
	storeDraft([updateCcgt(-900), RENAME]);
	await renderComponentGrid("buses");
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	const alert = await dialog.findByRole("alert");
	await userEvent.click(dialog.getByRole("button", { name: "Go to cell" }));

	// Assert
	expect(alert).toHaveTextContent("operations[1] · Generator ES1-ccgt");
	expect(alert).toHaveTextContent(
		"p_nom: Input should be greater than or equal to 0",
	);
	const cell = await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_nom"));
	await waitFor(() => expect(cell).toHaveClass("ag-cell-focus"));
	expect(cell).toHaveTextContent(
		"Refused: Input should be greater than or equal to 0",
	);
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	expect(storedDraft().entries).toHaveLength(2);
});

test("a save refused at a location by type and name names its row and offers Go to cell", async () => {
	// Arrange
	arrange(() =>
		problemResponse(
			422,
			"invalid-component-attributes",
			"the component's attributes are not valid",
			{
				errors: [
					{
						location: "Generator.ES1-ccgt.p_nom",
						message: "Input should be greater than or equal to 0",
					},
				],
			},
		),
	);
	storeDraft([updateCcgt(-900)]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	const alert = await dialog.findByRole("alert");

	// Assert
	expect(alert).toHaveTextContent("Generator ES1-ccgt");
	expect(alert).toHaveTextContent(
		"p_nom: Input should be greater than or equal to 0",
	);
	expect(
		dialog.getByRole("button", { name: "Go to cell" }),
	).toBeInTheDocument();
});

test("editing a refused cell clears its mark", async () => {
	// Arrange
	arrange(() =>
		problemResponse(
			422,
			"invalid-component-attributes",
			"operations[0]: the component's attributes are not valid",
			{
				errors: [
					{
						location: "operations[0].p_nom",
						message: "Input should be greater than or equal to 0",
					},
				],
			},
		),
	);
	storeDraft([updateCcgt(-900)]);
	await renderComponentGrid();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	await userEvent.click(
		await dialog.findByRole("button", { name: "Go to cell" }),
	);
	const cell = await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_nom"));
	await waitFor(() => expect(cell).toHaveTextContent("Refused:"));

	// Act
	await userEvent.dblClick(cell);
	const input = await screen.findByRole("textbox", { name: "P Nom" });
	await userEvent.clear(input);
	await userEvent.type(input, "900{Enter}");

	// Assert
	await waitFor(() => {
		const edited = screen.getByTestId(gridTestId.cell("ES1-ccgt", "p_nom"));
		expect(edited).toHaveTextContent(/^900/);
		expect(edited).not.toHaveTextContent("Refused:");
	});
});

const P_NOM_REFUSED = (operation: number) => () =>
	problemResponse(
		422,
		"invalid-component-attributes",
		`operations[${operation}]: the component's attributes are not valid`,
		{
			errors: [
				{
					location: `operations[${operation}].p_nom`,
					message: "Input should be greater than or equal to 0",
				},
			],
		},
	);

async function refuseAndGoToCell(dialog: ReturnType<typeof within>) {
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	await userEvent.click(
		await dialog.findByRole("button", { name: "Go to cell" }),
	);
}

test("reverting a refused cell clears its mark", async () => {
	// Arrange
	arrange(P_NOM_REFUSED(1));
	storeDraft([updateCcgt(-900), RENAME]);
	await renderComponentGrid();
	await refuseAndGoToCell(await openSave());
	const cell = await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_nom"));
	await waitFor(() => expect(cell).toHaveTextContent("Refused:"));

	// Act
	await userEvent.click(
		within(cell).getByRole("button", { name: "Revert P Nom" }),
	);

	// Assert
	await waitFor(() => {
		const reverted = screen.getByTestId(gridTestId.cell("ES1-ccgt", "p_nom"));
		expect(reverted).toHaveTextContent(/^3,300/);
		expect(reverted).not.toHaveTextContent("Refused:");
	});
});

test("restoring a component whose delete was refused clears its mark", async () => {
	// Arrange
	arrange(() =>
		problemResponse(
			409,
			"component-has-referrers",
			"operations[1]: ES1-solar is still required",
		),
	);
	storeDraft([DELETE_SOLAR, RENAME]);
	await renderComponentGrid();
	await refuseAndGoToCell(await openSave());
	const name = await screen.findByTestId(gridTestId.cell("ES1-solar", "name"));
	await waitFor(() => expect(name).toHaveTextContent("Refused:"));

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Restore ES1-solar" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("ES1-solar", "name")),
		).not.toHaveTextContent("Refused:"),
	);
});

test("reverting a refused change in the dialog clears its cell's mark", async () => {
	// Arrange
	arrange(P_NOM_REFUSED(1));
	storeDraft([updateCcgt(-900), RENAME]);
	await renderComponentGrid();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	await dialog.findByRole("alert");
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("ES1-ccgt", "p_nom")),
		).toHaveTextContent("Refused:"),
	);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Revert Generator ES1-ccgt" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("ES1-ccgt", "p_nom")),
		).not.toHaveTextContent("Refused:"),
	);
});

test("a refusal of the title beside refused changes shows under Title", async () => {
	// Arrange
	arrange(() =>
		problemResponse(
			422,
			"invalid-component-attributes",
			"operations[0]: the component's attributes are not valid",
			{
				errors: [
					{
						location: "operations[0].p_nom",
						message: "Input should be greater than or equal to 0",
					},
					{
						location: "body.title",
						message: "String should have at most 200 characters",
					},
				],
			},
		),
	);
	storeDraft([updateCcgt(-900)]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await dialog.findAllByRole("alert");
	expect(
		dialog.getByText("String should have at most 200 characters"),
	).toBeInTheDocument();
	expect(dialog.getByRole("textbox", { name: "Title" })).toHaveAttribute(
		"aria-invalid",
		"true",
	);
});

test("a rename whose referrers cannot be read is kept, and says so", async () => {
	// Arrange
	arrange(() => written());
	server.use(
		http.get("*/frameworks/:framework/component-types/buses", () =>
			problemResponse(
				500,
				"internal-error",
				"The framework could not be read.",
			),
		),
	);
	storeDraft([RENAME]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Revert Bus ES3" }));

	// Assert
	expect(
		await screen.findByText("The framework could not be read."),
	).toBeInTheDocument();
	expect(storedDraft().entries).toEqual([RENAME]);
});

test("a refused save cannot be sent again until the draft changes", async () => {
	// Arrange
	arrange(() =>
		problemResponse(
			404,
			"component-not-found",
			"operations[0]: no Bus named ES3",
		),
	);
	storeDraft([RENAME]);
	await renderComponentGrid("buses");
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"operations[0]: no Bus named ES3",
	);
	expect(dialog.getByRole("button", { name: "Save version" })).toBeDisabled();
	expect(
		dialog.getByText("Nothing was saved. Your draft is kept."),
	).toBeInTheDocument();
});

test("a save that fails to reach the server can be sent again", async () => {
	// Arrange
	let answered = 0;
	const sent = arrange(() =>
		answered++ === 0 ? HttpResponse.error() : written(),
	);
	storeDraft([updateCcgt(3450)]);
	await renderComponentGrid();
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Could not save the version. Try again.",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
	expect(sent).toHaveLength(2);
});

test("saving a rename refreshes the grid of a type that refers to it", async () => {
	// Arrange
	arrange(() => written());
	storeDraft([RENAME]);
	await renderComponentGrid();
	expect(
		await screen.findByTestId(gridTestId.cell("ES1-ccgt", "bus")),
	).toHaveTextContent("ES3");
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("ES1-ccgt", "bus")),
		).toHaveTextContent("ES3-north"),
	);
});

test("reverting the last change in the dialog closes it, and the next edit does not reopen it", async () => {
	// Arrange
	arrange(() => written());
	storeDraft([updateCcgt(3450)]);
	await renderComponentGrid();
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Revert Generator ES1-ccgt" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Draft" }),
		).not.toBeInTheDocument(),
	);

	// Act
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_nom")),
	);
	const input = await screen.findByRole("textbox", { name: "P Nom" });
	await userEvent.clear(input);
	await userEvent.type(input, "3500{Enter}");

	// Assert
	await screen.findByRole("region", { name: "Draft" });
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("a second Save before the first is answered sends nothing more", async () => {
	// Arrange
	let answered = 0;
	const sent = arrange(() =>
		answered++ === 0
			? written()
			: problemResponse(
					412,
					"precondition-failed",
					"The network is no longer at that version.",
				),
	);
	storeDraft([updateCcgt(3450)]);
	await renderComponentGrid();
	const dialog = await openSave();
	const save = dialog.getByRole("button", { name: "Save version" });

	// The save's last request; its toast follows. Waiting on it rather than on the
	// find keeps the save's refresh, which outlasts one second on a slow runner, out of
	// the find's timeout.
	const versionsReadAfterSave = new Promise<void>((resolve) => {
		const listener = ({ request }: { request: Request }) => {
			if (sent.length > 0 && request.url.endsWith("/versions")) {
				server.events.removeListener("response:mocked", listener);
				resolve();
			}
		};
		server.events.on("response:mocked", listener);
	});

	// Act
	fireEvent.click(save);
	fireEvent.click(save);
	await versionsReadAfterSave;

	// Assert
	expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
	expect(sent).toHaveLength(1);
	expect(
		screen.queryByText(/has a newer version than the one this draft/),
	).not.toBeInTheDocument();
});

test("the save dialog lists each change, and its Revert takes it out of the draft", async () => {
	// Arrange
	arrange(() => written());
	storeDraft([updateCcgt(3450), RENAME]);
	await renderComponentGrid();
	const dialog = await openSave();
	const changes = within(dialog.getByRole("region", { name: "Changes" }));
	expect(
		changes.getAllByRole("listitem").map((item) => item.textContent),
	).toEqual([
		"updateBus ES3renamed ES3 → ES3-north · references follow",
		"updateGenerator ES1-ccgtp_nom 3,300 → 3,450",
	]);

	// Act
	await userEvent.click(
		changes.getByRole("button", { name: "Revert Generator ES1-ccgt" }),
	);

	// Assert
	await waitFor(() => expect(changes.getAllByRole("listitem")).toHaveLength(1));
	expect(storedDraft().entries).toEqual([RENAME]);
});

test("a save the server warns about says how many, and what", async () => {
	// Arrange
	arrange(() =>
		written({
			warnings: [
				{
					type: "unresolved-reference",
					location: "Generator.ES1-ccgt.carrier",
					message: "names no Carrier",
				},
			],
		}),
	);
	storeDraft([updateCcgt(3450)]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await screen.findByText("Saved v9 · 1 warning.")).toBeInTheDocument();
	expect(
		screen.getByText("Generator.ES1-ccgt.carrier: names no Carrier"),
	).toBeInTheDocument();
});

test("a save with 119 warnings lists 5 of them, says how many more, and the toast closes", async () => {
	// Arrange
	arrange(() =>
		written({
			warnings: Array.from({ length: 119 }, (_, index) => ({
				type: "unresolved-advisory-reference",
				location: `Generator.g${index}.carrier`,
				message: "names Carrier 'x'",
			})),
		}),
	);
	storeDraft([updateCcgt(3450)]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	const title = await screen.findByText("Saved v9 · 119 warnings.");
	const toast = title.closest("li") as HTMLElement;
	const items = within(toast).getAllByRole("listitem");
	expect(items.map((item) => item.textContent)).toEqual([
		"Generator.g0.carrier: names Carrier 'x'",
		"Generator.g1.carrier: names Carrier 'x'",
		"Generator.g2.carrier: names Carrier 'x'",
		"Generator.g3.carrier: names Carrier 'x'",
		"Generator.g4.carrier: names Carrier 'x'",
		"and 114 more",
	]);
	fireEvent.click(within(toast).getByRole("button", { name: "Close toast" }));
	await waitFor(() => expect(title).not.toBeInTheDocument());
});

test("on storage that keeps one version, the saved toast names the current version", async () => {
	// Arrange
	arrange(() => written());
	server.use(
		getGetCapabilitiesMockHandler(capabilities("one version")),
		getListNetworkVersionsMockHandler({
			items: [version(1, "", { version_id: "v-9" })],
		}),
	);
	storeDraft([updateCcgt(3450)]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(
		await screen.findByText("Saved the current version."),
	).toBeInTheDocument();
	expect(screen.queryByText(/Saved v/)).toBeNull();
});

describe("the series in the one draft", () => {
	const CELLS = { 0: "0.5", 1: "0.6", 2: "0.7" };
	const RENAME_CCGT = {
		op: "update",
		type: "generators",
		name: "ES1-ccgt",
		patch: { name: "ES1-gas", p_nom: 3450 },
		before: { name: "ES1-ccgt", p_nom: 3300 },
	};

	function storeSeries(components: Record<string, Record<number, string>>) {
		writeSeriesDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-8",
			changes: { generators: { p_max_pu: components } },
		});
	}

	test("the Save dialog lists each series beside the components", async () => {
		// Arrange
		arrange(() => written());
		storeDraft([updateCcgt(3450)]);
		storeSeries({ "ES1-ccgt": CELLS });
		await renderComponentGrid();

		// Act
		const dialog = await openSave();

		// Assert
		expect(
			dialog.getByText(
				"One change and 1 series become one version of iberia-base.",
			),
		).toBeInTheDocument();
		expect(
			within(dialog.getByRole("list", { name: "Series to save" }))
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual(["Generator ES1-ccgt p_max_pu"]);
	});

	test("a save with components and series sends one form under one If-Match, each series under its name after the batch", async () => {
		// Arrange
		const track = startUserpilot();
		arrange(() => written());
		const batches = captureBatches();
		serveTypeSeries(
			{ "ES1-ccgt": [1, 1, 1], "ES1-solar": [0.1, 0.2, 0.3] },
			LABELS,
			"v-8",
		);
		const patches = capturePatches();
		storeDraft([RENAME_CCGT, DELETE_SOLAR]);
		storeSeries({ "ES1-ccgt": CELLS, "ES1-solar": { 0: "0.9" } });
		await renderComponentGrid();
		const dialog = await openSave();
		expect(
			within(dialog.getByRole("list", { name: "Series to save" }))
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual(["Generator ES1-gas p_max_pu"]);

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
		expect(batches).toEqual([
			{
				ifMatch: '"v-8"',
				form: true,
				batch: {
					title:
						"Edit 1 generator; delete 1 generator; edit p_max_pu for 1 generator",
					operations: [
						{
							op: "update",
							type: "generators",
							name: "ES1-ccgt",
							body: { name: "ES1-gas", p_nom: 3450 },
						},
						{ op: "delete", type: "generators", name: "ES1-solar" },
					],
				},
				series: { generators: { p_max_pu: { "ES1-gas": [0.5, 0.6, 0.7] } } },
			},
		]);
		expect(patches).toEqual([]);
		expect(storedDraft()).toBeNull();
		expect(
			readSeriesDraft("Iberia 2035", "iberia-base")?.draft,
		).toBeUndefined();
		expect(
			track.mock.calls.filter(([event]) => event === "series_edited"),
		).toEqual([["series_edited", { component_type: "generators" }]]);
	});

	test("a save with series sends the series as an application/json Blob, never as one JSON string of the whole series", async () => {
		// Arrange
		arrange(() => written());
		serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-8");
		const sent: ReturnType<typeof formParts>[string][] = [];
		server.use(
			http.post(
				"*/projects/:project/networks/:name/components\\:batch",
				async ({ request }) => {
					const part = formParts(await request.text()).series;
					if (part !== undefined) {
						sent.push(part);
					}
					return HttpResponse.json(written());
				},
			),
		);
		storeDraft([RENAME_CCGT]);
		storeSeries({ "ES1-ccgt": CELLS });
		await renderComponentGrid();
		const dialog = await openSave();
		const stringified: string[] = [];
		const stringify = JSON.stringify;
		const spy = vi.spyOn(JSON, "stringify").mockImplementation((...args) => {
			const text = stringify(...(args as Parameters<typeof stringify>));
			stringified.push(text);
			return text;
		});

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
		spy.mockRestore();
		expect(sent).toHaveLength(1);
		expect(sent[0]?.filename).toBeDefined();
		expect(sent[0]?.contentType).toBe("application/json");
		expect(JSON.parse(sent[0]?.text ?? "")).toEqual({
			generators: { p_max_pu: { "ES1-gas": [0.5, 0.6, 0.7] } },
		});
		expect(stringified).not.toContain(sent[0]?.text);
	});

	test("of a series another tab edits while a save is in flight, only the cells the save did not send stay, on the version they were drafted on", async () => {
		// Arrange
		arrange(() => written());
		captureBatches(() => {
			storeDraftFromAnotherTab([updateCcgt(3450)], {
				series: {
					generators: {
						p_max_pu: { "ES1-ccgt": { 0: "0.5", 1: "0.8", 2: "0.75" } },
					},
				},
			});
			return undefined;
		});
		serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-8");
		storeDraft([updateCcgt(3450)], {
			series: {
				generators: { p_max_pu: { "ES1-ccgt": { 0: "0.5", 2: "0.7" } } },
			},
		});
		await renderComponentGrid();
		const dialog = await openSave();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
		await waitFor(() =>
			expect(readSeriesDraft("Iberia 2035", "iberia-base")?.draft).toEqual({
				baseVersion: "v-8",
				changes: {
					generators: { p_max_pu: { "ES1-ccgt": { 1: "0.8", 2: "0.75" } } },
				},
			}),
		);
		expect(storedDraft()).toBeNull();
	});

	test("a cell another tab adds while a save renames its component stays under the saved name, on the version it was drafted on", async () => {
		// Arrange
		arrange(() => written());
		captureBatches(() => {
			storeDraftFromAnotherTab([RENAME_CCGT], {
				series: {
					generators: {
						p_max_pu: { "ES1-ccgt": { 0: "0.5", 1: "0.8", 2: "0.7" } },
					},
				},
			});
			return undefined;
		});
		serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-8");
		storeDraft([RENAME_CCGT], {
			series: {
				generators: { p_max_pu: { "ES1-ccgt": { 0: "0.5", 2: "0.7" } } },
			},
		});
		await renderComponentGrid();
		const dialog = await openSave();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
		await waitFor(() =>
			expect(readSeriesDraft("Iberia 2035", "iberia-base")?.draft).toEqual({
				baseVersion: "v-8",
				changes: { generators: { p_max_pu: { "ES1-gas": { 1: "0.8" } } } },
				baseNames: { generators: { "ES1-gas": "ES1-ccgt" } },
			}),
		);
		expect(storedDraft()).toBeNull();
	});

	test("reverting a create that holds the draft's only series leaves no draft", async () => {
		// Arrange
		arrange(() => written());
		storeDraft(
			[
				{
					op: "create",
					type: "generators",
					name: "New wind",
					body: { name: "New wind", bus: "ES1" },
				},
			],
			{ series: { generators: { p_max_pu: { "New wind": CELLS } } } },
		);
		await renderComponentGrid();
		const dialog = await openSave();

		// Act
		await userEvent.click(
			dialog.getByRole("button", { name: "Revert Generator New wind" }),
		);

		// Assert
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(
			screen.queryByRole("region", { name: "Draft" }),
		).not.toBeInTheDocument();
	});

	test("a save with components and no series edits sends the batch as JSON", async () => {
		// Arrange
		arrange(() => written());
		const batches = captureBatches();
		storeDraft([updateCcgt(3450)]);
		await renderComponentGrid();
		const dialog = await openSave();
		expect(dialog.queryByRole("list", { name: "Series to save" })).toBeNull();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
		expect(batches.map(({ form }) => form)).toEqual([false]);
	});

	test("a series refused in the save is shown on its series, and nothing is saved", async () => {
		// Arrange
		arrange(() => written());
		captureBatches(() =>
			problemResponse(422, "invalid-uploaded-series", "A series was refused.", {
				errors: [
					{
						location: "Generator.ES1-gas.p_max_pu",
						message: "p_max_pu must be at most 1.",
					},
				],
			}),
		);
		serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-8");
		storeDraft([RENAME_CCGT]);
		storeSeries({ "ES1-ccgt": CELLS });
		await renderComponentGrid();
		const dialog = await openSave();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		await waitFor(() =>
			expect(
				dialog.getByRole("listitem", { name: "Generator ES1-gas p_max_pu" }),
			).toHaveTextContent("p_max_pu must be at most 1."),
		);
		expect(
			dialog.getByText("Nothing was saved. Your draft is kept."),
		).toBeInTheDocument();
		expect(dialog.queryByRole("alert")).toBeNull();
		expect(storedDraft()).toEqual({
			baseVersion: "v-8",
			entries: [RENAME_CCGT],
		});
		expect(
			readSeriesDraft("Iberia 2035", "iberia-base")?.draft?.changes,
		).toEqual({ generators: { p_max_pu: { "ES1-ccgt": CELLS } } });
	});

	test("a 412 on the save makes the one draft stale, series and all", async () => {
		// Arrange
		let current = "v-8";
		arrange(() => written());
		server.use(
			getGetNetworkMockHandler(() => ({ ...IBERIA, version_id: current })),
		);
		captureBatches(() => {
			current = "v-9";
			return problemResponse(412, "precondition-failed", "Changed.");
		});
		serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-8");
		storeDraft([updateCcgt(3450)]);
		storeSeries({ "ES1-ccgt": CELLS });
		await renderComponentGrid();
		const dialog = await openSave();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		const reapply = within(
			await screen.findByRole("dialog", { name: /^Re-apply your changes/ }),
		);
		await userEvent.click(
			reapply.getByRole("button", { name: "Keep editing" }),
		);
		const bar = within(await screen.findByRole("region", { name: "Draft" }));
		expect(await bar.findByText("STALE")).toBeInTheDocument();
		expect(
			bar.getByText("Your 2 changes were drafted on v8."),
		).toBeInTheDocument();
		expect(
			readSeriesDraft("Iberia 2035", "iberia-base")?.draft?.changes,
		).toEqual({ generators: { p_max_pu: { "ES1-ccgt": CELLS } } });
	});

	test("Discard drops the components and the series", async () => {
		// Arrange
		arrange(() => written());
		storeDraft([updateCcgt(3450)]);
		storeSeries({ "ES1-ccgt": CELLS });
		await renderComponentGrid();
		await userEvent.click(
			await screen.findByRole("button", { name: "Discard" }),
		);
		const dialog = within(
			await screen.findByRole("alertdialog", { name: "Discard the draft?" }),
		);
		expect(
			within(dialog.getByRole("list", { name: "Series to discard" }))
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual(["Generator ES1-ccgt p_max_pu"]);

		// Act
		await userEvent.click(
			dialog.getByRole("button", { name: "Discard changes" }),
		);

		// Assert
		await waitFor(() =>
			expect(screen.queryByRole("region", { name: "Draft" })).toBeNull(),
		);
		expect(storedDraft()).toBeNull();
		expect(
			readSeriesDraft("Iberia 2035", "iberia-base")?.draft,
		).toBeUndefined();
	});

	test.each<{
		drafted: string;
		entries: unknown[];
		components: Record<string, Record<number, string>>;
		says: string;
	}>([
		{
			drafted: "series alone",
			entries: [],
			components: { "ES1-ccgt": CELLS },
			says: "Your 1 series edit to iberia-base is lost.",
		},
		{
			drafted: "changes and series",
			entries: [updateCcgt(3450)],
			components: { "ES1-ccgt": CELLS, "ES1-solar": { 0: "0.9" } },
			says: "Your 1 change and 2 series edits to iberia-base are lost.",
		},
	])(
		"Discard of $drafted says what is lost",
		async ({ entries, components, says }) => {
			// Arrange
			arrange(() => written());
			storeDraft(entries);
			storeSeries(components);
			await renderComponentGrid();

			// Act
			await userEvent.click(
				await screen.findByRole("button", { name: "Discard" }),
			);

			// Assert
			const dialog = await screen.findByRole("alertdialog", {
				name: "Discard the draft?",
			});
			expect(
				within(dialog).getByText(says, { exact: false }),
			).toBeInTheDocument();
		},
	);
});
test("a saved draft sends one event per operation and type, with the type and count and no name", async () => {
	// Arrange
	const track = startUserpilot();
	arrange(() => written());
	storeDraft([
		updateCcgt(3450),
		DELETE_SOLAR,
		RENAME,
		{
			op: "create",
			type: "generators",
			name: "ES2-wind",
			body: { bus: "ES1", p_nom: 100 },
		},
	]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await screen.findByText("Saved v9.");
	expect(track).toHaveBeenCalledTimes(4);
	expect(track).toHaveBeenCalledWith("component_added", {
		component_type: "generators",
		count: 1,
	});
	expect(track).toHaveBeenCalledWith("component_edited", {
		component_type: "generators",
		count: 1,
	});
	expect(track).toHaveBeenCalledWith("component_edited", {
		component_type: "buses",
		count: 1,
	});
	expect(track).toHaveBeenCalledWith("component_deleted", {
		component_type: "generators",
		count: 1,
	});
});

test("a refused save sends save_refused with the problem's slug and sends no component event", async () => {
	// Arrange
	const track = startUserpilot();
	arrange(() =>
		problemResponse(
			422,
			"invalid-component-attributes",
			"operations[0]: the component's attributes are not valid",
			{
				errors: [
					{
						location: "operations[0].p_nom",
						message: "Input should be greater than or equal to 0",
					},
				],
			},
		),
	);
	storeDraft([updateCcgt(-900)]);
	await renderComponentGrid();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await dialog.findByRole("alert");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("save_refused", {
		what: "components",
		reason: "invalid-component-attributes",
	});
});
