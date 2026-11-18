import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import {
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import {
	readSeriesDraft,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import type { SeriesDraft } from "#/features/series/series-draft";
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
import { screen, userEvent, waitFor, within } from "#/test/render";
import { captureBatches, LABELS } from "#/test/series";
import { server } from "#/test/server";

const GENERATORS = componentTypeDescription("Generator", "generators", {
	fields: [
		field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
		field("p_max_pu", {
			display_name: "P Max Pu",
			unit: "per unit",
			default: 1,
			series_support: "optional",
		}),
	],
});

const CCGT = component("Generator", "ES1-ccgt", { p_nom: 3300 });
const SOLAR = component("Generator", "ES1-solar", { p_nom: 4200 });

const EDIT_P_NOM = {
	op: "update",
	type: "generators",
	name: "ES1-ccgt",
	patch: { p_nom: 3450 },
	before: { p_nom: 3300 },
};

const CREATE_WIND = {
	op: "create",
	type: "generators",
	name: "ES1-wind",
	body: component("Generator", "ES1-wind", { p_nom: 500 }),
};

type Held = Record<string, ExtendedFloat[]>;

// The network was v-8 when the draft began and is v-9 now; a save makes v-10. Each
// version's p_max_pu series and time axis are `atBase` and `atTarget`.
function arrange({
	atBase = {},
	atTarget = atBase,
	targetLabels = LABELS,
	components = [CCGT, SOLAR],
	from = "v-9",
	afterSave = components,
	whileSaving,
}: {
	atBase?: Held;
	atTarget?: Held;
	targetLabels?: string[];
	components?: ComponentBody[];
	from?: string;
	afterSave?: ComponentBody[];
	whileSaving?: () => void;
} = {}) {
	let current = from;
	const iberia = (at: string) =>
		network("Iberia 2035", "iberia-base", {
			version_id: at,
			timesteps: at === "v-8" ? LABELS : targetLabels,
			component_counts: { generators: components.length },
		});
	const versionOf = (request: Request) =>
		new URL(request.url).searchParams.get("version") ?? current;
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request }) =>
			HttpResponse.json(iberia(versionOf(request))),
		),
		getListNetworksMockHandler(networkPage([iberia(from)])),
		getListNetworkVersionsMockHandler({
			items: [
				version(10, "Edit 1 generator", { version_id: "v-10" }),
				version(9, "New solar profile", { version_id: "v-9" }),
				version(8, "Update series", { version_id: "v-8" }),
			],
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", () =>
			HttpResponse.json(GENERATORS),
		),
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			HttpResponse.json(
				componentPage(current === "v-10" ? afterSave : components, {
					versionId: current,
				}),
			),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-9", series: {} }),
		http.get("*/projects/:project/networks/:name/series", ({ request }) => {
			const at = versionOf(request);
			const held = at === "v-8" ? atBase : atTarget;
			const only = new URL(request.url).searchParams.getAll("component");
			return HttpResponse.json({
				version_id: at,
				timesteps: at === "v-8" ? LABELS : targetLabels,
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							Object.entries(held).filter(([name]) => only.includes(name)),
						),
					},
				},
			});
		}),
	);
	return captureBatches(() => {
		whileSaving?.();
		current = "v-10";
		return HttpResponse.json({
			version_id: "v-10",
			components: [],
			warnings: [],
			removed: [],
		});
	});
}

function storeSeries(series: Omit<SeriesDraft, "baseVersion">) {
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-8",
		...series,
	});
}

const LABELS_AXIS = {
	count: 3,
	first: "2030-01-01T00:00",
	last: "2030-01-01T02:00",
};

const SOLAR_CELL = {
	changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
};

async function openRebase(on = "v9") {
	await userEvent.click(
		await screen.findByRole("button", { name: `Re-apply on ${on}…` }),
	);
	const dialog = within(
		await screen.findByRole("dialog", {
			name: `Re-apply your changes on ${on}`,
		}),
	);
	await dialog.findByRole("list", { name: "Series" });
	return dialog;
}

async function saveAfterRebase(dialog: ReturnType<typeof within>) {
	await userEvent.click(dialog.getByRole("button", { name: "Save version…" }));
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(save.getByRole("button", { name: "Save version" }));
	await screen.findByText("Saved v10.");
}

test("a series the current version changed since the draft began asks to keep my edits or take theirs", async () => {
	// Arrange
	arrange({
		atBase: { "ES1-solar": [0.1, 0.2, 0.3] },
		atTarget: { "ES1-solar": [0.4, 0.2, 0.6] },
	});
	storeDraft([]);
	storeSeries(SOLAR_CELL);
	await renderComponentGrid();

	// Act
	const dialog = await openRebase();

	// Assert
	const row = await dialog.findByRole("listitem", {
		name: "Generator ES1-solar p_max_pu",
	});
	expect(row).toHaveTextContent("1 cell edited");
	expect(row).toHaveTextContent("Changed in v9 since you started.");
	expect(
		within(row).getByRole("button", { name: "Keep my edits" }),
	).toBeInTheDocument();
	expect(
		within(row).getByRole("button", { name: "Take theirs" }),
	).toBeInTheDocument();
	expect(
		dialog.getByRole("button", { name: "Save version… (1 to resolve)" }),
	).toBeDisabled();
});

test("keeping my edits saves them over the current version's series, with the components, as one version", async () => {
	// Arrange
	const batches = arrange({
		atBase: { "ES1-solar": [0.1, 0.2, 0.3] },
		atTarget: { "ES1-solar": [0.4, 0.2, 0.6] },
	});
	storeDraft([EDIT_P_NOM]);
	storeSeries(SOLAR_CELL);
	await renderComponentGrid();
	const dialog = await openRebase();

	// Act
	await userEvent.click(
		await dialog.findByRole("button", { name: "Keep my edits" }),
	);
	await saveAfterRebase(dialog);

	// Assert
	expect(batches).toEqual([
		{
			ifMatch: '"v-9"',
			form: true,
			batch: {
				title: "Edit 1 generator; edit p_max_pu for 1 generator",
				operations: [
					{
						op: "update",
						type: "generators",
						name: "ES1-ccgt",
						body: { p_nom: 3450 },
					},
				],
			},
			series: { generators: { p_max_pu: { "ES1-solar": [0.4, 0.5, 0.6] } } },
		},
	]);
	expect(storedDraft()).toBeNull();
});

test("a series choice made before another tab changes the draft is asked again", async () => {
	// Arrange
	arrange({
		atBase: { "ES1-solar": [0.1, 0.2, 0.3] },
		atTarget: { "ES1-solar": [0.4, 0.2, 0.6] },
	});
	storeDraft([EDIT_P_NOM]);
	storeSeries(SOLAR_CELL);
	await renderComponentGrid();
	const dialog = await openRebase();
	await userEvent.click(
		await dialog.findByRole("button", { name: "Take theirs" }),
	);
	expect(dialog.getByRole("button", { name: "Save version…" })).toBeEnabled();

	// Act
	storeDraftFromAnotherTab([EDIT_P_NOM], {
		series: {
			generators: { p_max_pu: { "ES1-solar": { 1: "0.5", 2: "0.9" } } },
		},
	});

	// Assert
	const row = dialog.getByRole("listitem", {
		name: "Generator ES1-solar p_max_pu",
	});
	await waitFor(() => expect(row).toHaveTextContent("2 cells edited"));
	expect(
		within(row).getByRole("button", { name: "Take theirs" }),
	).toHaveAttribute("aria-pressed", "false");
	expect(
		dialog.getByRole("button", { name: "Save version… (1 to resolve)" }),
	).toBeDisabled();
});

test("taking theirs drops the series edit and saves the components alone", async () => {
	// Arrange
	const batches = arrange({
		atBase: { "ES1-solar": [0.1, 0.2, 0.3] },
		atTarget: { "ES1-solar": [0.4, 0.2, 0.6] },
	});
	storeDraft([EDIT_P_NOM]);
	storeSeries(SOLAR_CELL);
	await renderComponentGrid();
	const dialog = await openRebase();

	// Act
	await userEvent.click(
		await dialog.findByRole("button", { name: "Take theirs" }),
	);
	await saveAfterRebase(dialog);

	// Assert
	expect(batches).toHaveLength(1);
	expect(batches[0]).toMatchObject({
		ifMatch: '"v-9"',
		form: false,
		batch: { operations: [{ op: "update", name: "ES1-ccgt" }] },
	});
});

test("a series the current version holds as the base did carries over with nothing to resolve", async () => {
	// Arrange
	const batches = arrange({ atBase: { "ES1-solar": [0.1, 0.2, 0.3] } });
	storeDraft([EDIT_P_NOM]);
	storeSeries(SOLAR_CELL);
	await renderComponentGrid();

	// Act
	const dialog = await openRebase();

	// Assert
	expect(
		await dialog.findByRole("listitem", {
			name: "Generator ES1-solar p_max_pu",
		}),
	).toHaveTextContent("carries over");
	await saveAfterRebase(dialog);
	expect(batches).toMatchObject([
		{
			ifMatch: '"v-9"',
			series: { generators: { p_max_pu: { "ES1-solar": [0.1, 0.5, 0.3] } } },
		},
	]);
});

test("a series whose component is gone from the current version is flagged, and dropping it leaves it out of the save", async () => {
	// Arrange
	const batches = arrange({
		atBase: { "ES1-solar": [0.1, 0.2, 0.3] },
		components: [CCGT],
	});
	storeDraft([EDIT_P_NOM]);
	storeSeries(SOLAR_CELL);
	await renderComponentGrid();
	const dialog = await openRebase();
	const row = await dialog.findByRole("listitem", {
		name: "Generator ES1-solar p_max_pu",
	});
	expect(row).toHaveTextContent("Deleted or renamed since you started.");
	expect(
		dialog.getByRole("button", { name: "Save version… (1 to resolve)" }),
	).toBeDisabled();

	// Act
	await userEvent.click(within(row).getByRole("button", { name: "Drop" }));
	await saveAfterRebase(dialog);

	// Assert
	expect(batches).toHaveLength(1);
	expect(batches[0]).toMatchObject({ form: false });
	expect(readSeriesDraft("Iberia 2035", "iberia-base")?.draft).toBeUndefined();
});

test("a changed time axis drops every series edit and lists each one", async () => {
	// Arrange
	const batches = arrange({
		atBase: { "ES1-solar": [0.1, 0.2, 0.3] },
		atTarget: { "ES1-solar": [0.1, 0.2, 0.3, 0.4] },
		targetLabels: [...LABELS, "2030-01-01T03:00"],
	});
	storeDraft([EDIT_P_NOM, CREATE_WIND]);
	storeSeries({
		...SOLAR_CELL,
		values: {
			generators: { p_max_pu: { "ES1-wind": Float64Array.of(0.3, 0.4, 0.5) } },
		},
	});
	await renderComponentGrid();

	// Act
	const dialog = await openRebase();

	// Assert
	const rows = within(dialog.getByRole("list", { name: "Series" }));
	await waitFor(() =>
		expect(
			rows.getAllByRole("listitem").map((item) => item.textContent),
		).toEqual([
			"Generator ES1-solar p_max_pu1 cell edited · the time axis changed in v9dropped",
			"Generator ES1-wind p_max_puwhole series · the time axis changed in v9dropped",
		]),
	);
	expect(screen.getByRole("dialog")).toHaveTextContent(
		"2 series edits could not be carried over",
	);
	expect(screen.getByRole("dialog")).not.toHaveTextContent("no longer needed");
	await saveAfterRebase(dialog);
	expect(batches).toHaveLength(1);
	expect(batches[0]).toMatchObject({
		form: false,
		batch: {
			operations: [
				{ op: "update", name: "ES1-ccgt" },
				{ op: "create", name: "ES1-wind" },
			],
		},
	});
});

test("a series on a created component carries over, and leaves with its create when the create is dropped", async () => {
	// Arrange
	const wind = component("Generator", "ES1-wind", { p_nom: 900 });
	const batches = arrange({ components: [CCGT, SOLAR, wind] });
	storeDraft([EDIT_P_NOM, CREATE_WIND]);
	storeSeries({
		changes: { generators: { p_max_pu: { "ES1-wind": { 0: "0.2" } } } },
	});
	await renderComponentGrid();
	const dialog = await openRebase();
	const series = await dialog.findByRole("listitem", {
		name: "Generator ES1-wind p_max_pu",
	});
	expect(series).toHaveTextContent("carries over");

	// Act
	await userEvent.click(
		within(
			dialog.getByRole("listitem", { name: "create Generator ES1-wind" }),
		).getByRole("button", { name: "Drop" }),
	);

	// Assert
	expect(series).toHaveTextContent("dropped with its component");
	await saveAfterRebase(dialog);
	expect(batches).toMatchObject([
		{
			form: false,
			batch: { operations: [{ op: "update", name: "ES1-ccgt" }] },
		},
	]);
});

test("a series on a created component follows the new name the create is given", async () => {
	// Arrange
	const wind = component("Generator", "ES1-wind", { p_nom: 900 });
	const batches = arrange({ components: [CCGT, SOLAR, wind] });
	storeDraft([CREATE_WIND]);
	storeSeries({
		changes: { generators: { p_max_pu: { "ES1-wind": { 0: "0.2" } } } },
	});
	await renderComponentGrid();
	const dialog = await openRebase();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Use this name" }));
	await saveAfterRebase(dialog);

	// Assert
	expect(batches).toMatchObject([
		{
			form: true,
			batch: { operations: [{ op: "create", name: "ES1-wind 2" }] },
			series: { generators: { p_max_pu: { "ES1-wind 2": [0.2, 1, 1] } } },
		},
	]);
});

describe("where the draft's base can no longer be read", () => {
	function arrangeUnreadableBase(targetLabels = LABELS) {
		arrange({ atBase: { "ES1-solar": [0.1, 0.2, 0.3] }, targetLabels });
		server.use(
			getGetCapabilitiesMockHandler(capabilities("one version")),
			getListNetworkVersionsMockHandler({
				items: [version(1, "", { version_id: "v-9" })],
			}),
			http.get("*/projects/:project/networks/:name", ({ request }) =>
				new URL(request.url).searchParams.get("version") === "v-8"
					? problemResponse(404, "version-not-found", "No such version.")
					: undefined,
			),
		);
	}

	async function openOnCurrent() {
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Re-apply on the current version…",
			}),
		);
		const dialog = within(
			await screen.findByRole("dialog", {
				name: "Re-apply your changes on the current version",
			}),
		);
		return dialog.findByRole("listitem", {
			name: "Generator ES1-solar p_max_pu",
		});
	}

	test("each edited series asks to keep my edits or take theirs while the current time axis is the draft's", async () => {
		// Arrange
		arrangeUnreadableBase();
		storeDraft([]);
		storeSeries({ ...SOLAR_CELL, baseAxis: LABELS_AXIS });
		await renderComponentGrid();

		// Act
		const row = await openOnCurrent();

		// Assert
		expect(row).toHaveTextContent(
			"May have changed in the current version since you started.",
		);
		expect(
			within(row).getByRole("button", { name: "Keep my edits" }),
		).toBeInTheDocument();
	});

	test("a current time axis with other labels than the draft's drops each series edit", async () => {
		// Arrange
		arrangeUnreadableBase([
			"2031-01-01T00:00",
			"2031-01-01T01:00",
			"2031-01-01T02:00",
		]);
		storeDraft([]);
		storeSeries({ ...SOLAR_CELL, baseAxis: LABELS_AXIS });
		await renderComponentGrid();

		// Act
		const row = await openOnCurrent();

		// Assert
		await waitFor(() =>
			expect(row).toHaveTextContent(
				"the time axis changed in the current version",
			),
		);
		expect(row).toHaveTextContent("dropped");
		expect(
			within(row).queryByRole("button", { name: "Keep my edits" }),
		).not.toBeInTheDocument();
	});

	test("a draft stored without its time axis drops each series edit", async () => {
		// Arrange
		arrangeUnreadableBase();
		storeDraft([], {
			series: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
		});
		await renderComponentGrid();

		// Act
		const row = await openOnCurrent();

		// Assert
		await waitFor(() =>
			expect(row).toHaveTextContent(
				"the time axis changed in the current version",
			),
		);
		expect(
			within(row).queryByRole("button", { name: "Keep my edits" }),
		).not.toBeInTheDocument();
	});
});

test("a re-applied draft records the time axis of the version it now rests on", async () => {
	// Arrange
	arrange({ atBase: { "ES1-solar": [0.1, 0.2, 0.3] } });
	storeDraft([EDIT_P_NOM], {
		series: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});
	await renderComponentGrid();
	const dialog = await openRebase();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version…" }));

	// Assert
	await screen.findByRole("dialog", { name: "Save a new version" });
	expect(readSeriesDraft("Iberia 2035", "iberia-base")?.draft).toMatchObject({
		baseVersion: "v-9",
		baseAxis: LABELS_AXIS,
	});
});

describe("a series kept after a save that renamed its component", () => {
	const RENAME_CCGT = {
		op: "update",
		type: "generators",
		name: "ES1-ccgt",
		patch: { name: "ES1-gas" },
		before: { name: "ES1-ccgt" },
	};
	const GAS = component("Generator", "ES1-gas", { p_nom: 3300 });

	// This tab saves the rename alone from v-8 as v-10, while another tab adds a cell
	// to the component's series, which the save leaves in the draft on v-8.
	async function saveTheRename(atTarget: Held) {
		arrange({
			from: "v-8",
			atBase: { "ES1-ccgt": [0.1, 0.2, 0.3] },
			atTarget,
			afterSave: [GAS, SOLAR],
			whileSaving: () =>
				storeDraftFromAnotherTab([RENAME_CCGT], {
					series: { generators: { p_max_pu: { "ES1-ccgt": { 1: "0.5" } } } },
				}),
		});
		storeDraft([RENAME_CCGT]);
		await renderComponentGrid();
		await userEvent.click(
			await screen.findByRole("button", { name: "Save version…" }),
		);
		const save = within(
			await screen.findByRole("dialog", { name: "Save a new version" }),
		);
		await userEvent.click(save.getByRole("button", { name: "Save version" }));
		await screen.findByText("Saved v10.");
	}

	test("carries over on Re-apply when the series is as it was under the old name", async () => {
		// Arrange
		await saveTheRename({ "ES1-gas": [0.1, 0.2, 0.3] });

		// Act
		const dialog = await openRebase("v10");

		// Assert
		expect(
			await dialog.findByRole("listitem", {
				name: "Generator ES1-gas p_max_pu",
			}),
		).toHaveTextContent("carries over");
	});

	test("is flagged on Re-apply when the series changed since it was drafted under the old name", async () => {
		// Arrange
		await saveTheRename({ "ES1-gas": [0.4, 0.2, 0.6] });

		// Act
		const dialog = await openRebase("v10");

		// Assert
		expect(
			await dialog.findByRole("listitem", {
				name: "Generator ES1-gas p_max_pu",
			}),
		).toHaveTextContent("Changed in v10 since you started.");
	});
});
