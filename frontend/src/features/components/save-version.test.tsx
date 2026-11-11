import { getGetCapabilitiesMockHandler } from "@tz-ps-composer/sdk/generated/capabilities/capabilities.msw";
import type { ComponentBatchWrite } from "@tz-ps-composer/sdk/generated/model/componentBatchWrite";
import type { ComponentBody } from "@tz-ps-composer/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-composer/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-composer/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import {
	readSeriesDraft,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import { gridTestId } from "#/lib/data-grid/testing";
import { storeDraft, storedDraft } from "#/test/draft";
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
import { capturePatches, LABELS, serveTypeSeries } from "#/test/series";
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

describe("the series draft", () => {
	const CELLS = { 0: "0.5", 1: "0.6", 2: "0.7" };

	function storeSeriesDraft(baseVersion: string) {
		const draft = {
			baseVersion,
			changes: { generators: { p_max_pu: { "ES1-ccgt": CELLS } } },
		};
		writeSeriesDraft("Iberia 2035", "iberia-base", draft);
		return draft;
	}

	test("a save with no series draft writes the components alone", async () => {
		// Arrange
		const sent = arrange(() => written());
		const patches = capturePatches();
		storeDraft([updateCcgt(3450)]);
		await renderComponentGrid();
		const dialog = await openSave();
		expect(dialog.queryByText(/series draft/)).toBeNull();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
		expect(sent).toHaveLength(1);
		expect(patches).toEqual([]);
		expect(screen.queryByText(/series/)).toBeNull();
	});

	test("a series draft on another base is left for its own bar", async () => {
		// Arrange
		arrange(() => written());
		serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-9");
		const patches = capturePatches();
		const stale = storeSeriesDraft("v-7");
		storeDraft([updateCcgt(3450)]);
		await renderComponentGrid();
		const dialog = await openSave();
		expect(dialog.queryByText(/series draft/)).toBeNull();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
		expect(patches).toEqual([]);
		expect(readSeriesDraft("Iberia 2035", "iberia-base")?.draft).toBe(stale);
	});

	test("a series draft saved after the components sends series_edited once, with the component type", async () => {
		// Arrange
		const track = startUserpilot();
		arrange(() => written());
		serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-9");
		const patches = capturePatches();
		storeSeriesDraft("v-8");
		storeDraft([updateCcgt(3450)]);
		await renderComponentGrid();
		const dialog = await openSave();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		await screen.findByText("Saved v9.");
		expect(patches).toHaveLength(1);
		expect(
			track.mock.calls.filter(([event]) => event === "series_edited"),
		).toEqual([["series_edited", { component_type: "generators" }]]);
	});

	test("a refused series save keeps the series draft on the new version, and says so", async () => {
		// Arrange
		arrange(() => written());
		serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-9");
		const patches = capturePatches(() =>
			problemResponse(422, "invalid-series", "p_max_pu must be at most 1."),
		);
		storeSeriesDraft("v-8");
		storeDraft([updateCcgt(3450)]);
		await renderComponentGrid();
		const dialog = await openSave();
		expect(
			dialog.getByText(
				"Then 1 series from your series draft is saved as the next version.",
			),
		).toBeInTheDocument();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		expect(
			await screen.findByText("The series draft was not saved."),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"p_max_pu must be at most 1. Its edits are kept, with their own Save bar on the series page.",
			),
		).toBeInTheDocument();
		expect(screen.getByText("Saved v9.")).toBeInTheDocument();
		expect(patches.map(({ ifMatch }) => ifMatch)).toEqual(['"v-9"']);
		expect(storedDraft()).toBeNull();
		expect(readSeriesDraft("Iberia 2035", "iberia-base")?.draft).toEqual({
			baseVersion: "v-9",
			changes: { generators: { p_max_pu: { "ES1-ccgt": CELLS } } },
		});
	});

	test("a refused series save keeps the series of a component the save created", async () => {
		// Arrange
		arrange(() => written());
		serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-9");
		capturePatches(() =>
			problemResponse(422, "invalid-series", "p_max_pu must be at most 1."),
		);
		storeDraft([
			{
				op: "create",
				type: "generators",
				name: "ES2-wind",
				body: { bus: "ES1", p_nom: 100 },
			},
		]);
		writeSeriesDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-8",
			changes: { generators: { p_max_pu: { "ES2-wind": CELLS } } },
		});
		await renderComponentGrid();
		const dialog = await openSave();

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

		// Assert
		expect(
			await screen.findByText("The series draft was not saved."),
		).toBeInTheDocument();
		await waitFor(() => expect(storedDraft()).toBeNull());
		expect(readSeriesDraft("Iberia 2035", "iberia-base")?.draft).toEqual({
			baseVersion: "v-9",
			changes: { generators: { p_max_pu: { "ES2-wind": CELLS } } },
		});
	});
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
