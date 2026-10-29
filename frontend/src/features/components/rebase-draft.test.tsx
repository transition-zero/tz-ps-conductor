import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { getGetCapabilitiesMockHandler } from "#/sdk/generated/capabilities/capabilities.msw";
import { getListComponentReferrersMockHandler } from "#/sdk/generated/components/components.msw";
import type { ComponentBatchWrite } from "#/sdk/generated/model/componentBatchWrite";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentReferrersQuery } from "#/sdk/generated/model/componentReferrersQuery";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "#/sdk/generated/registry/registry.msw";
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
import { screen, userEvent, within } from "#/test/render";
import { server } from "#/test/server";
import { draftKey } from "./draft/store";

const GENERATORS = componentTypeDescription("Generator", "generators", {
	fields: [
		field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
		field("marginal_cost", { display_name: "Marginal Cost", default: 0 }),
	],
});

const AT_V8: ComponentBody[] = [
	component("Generator", "ES1-ccgt", { p_nom: 3300, marginal_cost: 58.4 }),
	component("Generator", "ES1-coal", { p_nom: 1200 }),
];

const AT_V9: ComponentBody[] = [
	component("Generator", "ES1-ccgt", { p_nom: 3300, marginal_cost: 63 }),
];

const IBERIA = network("Iberia 2035", "iberia-base", {
	version_id: "v-8",
	component_counts: { generators: 2 },
});

const EDIT_P_NOM = {
	op: "update",
	type: "generators",
	name: "ES1-ccgt",
	patch: { p_nom: 3450 },
	before: { p_nom: 3300 },
};

const EDIT_BOTH = {
	...EDIT_P_NOM,
	patch: { p_nom: 3450, marginal_cost: 61 },
	before: { p_nom: 3300, marginal_cost: 58.4 },
};

const DELETE_COAL = {
	op: "delete",
	type: "generators",
	name: "ES1-coal",
	cascade: false,
	referrers: [],
};

interface Sent {
	ifMatch: string | null;
	body: unknown;
}

// The network stands at `at`, moves to v9 when `refuseFirst` refuses the first save,
// and to v10 when a save is written.
function arrange({
	at = "v-8",
	refuseFirst = false,
}: {
	at?: "v-8" | "v-9";
	refuseFirst?: boolean;
} = {}) {
	const sent: Sent[] = [];
	let current: string = at;
	server.use(
		getGetNetworkMockHandler(() => ({ ...IBERIA, version_id: current })),
		getListNetworksMockHandler(networkPage([IBERIA])),
		getListNetworkVersionsMockHandler({
			items: [
				version(10, "Edit 1 generator", { version_id: "v-10" }),
				version(9, "Coal retirement 2033", { version_id: "v-9" }),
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
				componentPage(current === "v-8" ? AT_V8 : AT_V9, {
					versionId: current,
				}),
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
				if (refuseFirst && sent.length === 1) {
					current = "v-9";
					return problemResponse(
						412,
						"precondition-failed",
						"The network is no longer at that version.",
					);
				}
				current = "v-10";
				const written: ComponentBatchWrite = {
					version_id: "v-10",
					components: [],
					warnings: [],
					removed: [],
				};
				return HttpResponse.json(written);
			},
		),
	);
	return sent;
}

async function openRebase() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Re-apply on v9…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Re-apply your changes on v9",
	});
	await within(dialog).findByRole("list", { name: "Changes" });
	return within(dialog);
}

async function saveAfterRebase(dialog: ReturnType<typeof within>) {
	await userEvent.click(dialog.getByRole("button", { name: "Save version…" }));
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(save.getByRole("button", { name: "Save version" }));
	await screen.findByText("Saved v10.");
}

test("the draft bar turns stale when the network has moved on from the draft's base", async () => {
	// Arrange
	arrange({ at: "v-9" });
	storeDraft([EDIT_P_NOM, DELETE_COAL]);

	// Act
	await renderComponentGrid();

	// Assert
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(
		await within(bar).findByText("iberia-base changed to v9 while you edited"),
	).toBeInTheDocument();
	expect(bar).toHaveTextContent("STALE");
	expect(bar).toHaveTextContent("Your 2 changes were drafted on v8.");
	expect(
		within(bar).getByRole("button", { name: "Re-apply on v9…" }),
	).toBeEnabled();
	expect(
		within(bar).queryByRole("button", { name: "Save version…" }),
	).not.toBeInTheDocument();
});

test("a 412 on save opens the rebase with the field changed on both sides flagged", async () => {
	// Arrange
	arrange({ refuseFirst: true });
	storeDraft([EDIT_BOTH]);
	await renderComponentGrid();
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version…" }),
	);
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);

	// Act
	await userEvent.click(save.getByRole("button", { name: "Save version" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Re-apply your changes on v9",
		}),
	);
	const row = await dialog.findByRole("listitem", {
		name: "update Generator ES1-ccgt",
	});
	expect(row).toHaveTextContent(
		"marginal_cost: v9 has 63 · you set 61 from 58.4",
	);
	expect(
		within(row).getByRole("button", { name: "Keep mine (61)" }),
	).toBeInTheDocument();
	expect(
		within(row).getByRole("button", { name: "Take theirs (63)" }),
	).toBeInTheDocument();
	expect(
		dialog.getByRole("button", { name: "Save version… (1 to resolve)" }),
	).toBeDisabled();
});

test("resolving the conflict and saving posts against the new version", async () => {
	// Arrange
	const sent = arrange({ refuseFirst: true });
	storeDraft([EDIT_BOTH]);
	await renderComponentGrid();
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version…" }),
	);
	const save = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(save.getByRole("button", { name: "Save version" }));
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Re-apply your changes on v9",
		}),
	);

	// Act
	await userEvent.click(
		await dialog.findByRole("button", { name: "Keep mine (61)" }),
	);
	await saveAfterRebase(dialog);

	// Assert
	expect(sent).toHaveLength(2);
	expect(sent[1]).toEqual({
		ifMatch: '"v-9"',
		body: {
			title: "Edit 1 generator",
			operations: [
				{
					op: "update",
					type: "generators",
					name: "ES1-ccgt",
					body: { p_nom: 3450, marginal_cost: 61 },
				},
			],
		},
	});
	expect(storedDraft()).toBeNull();
});

test("an edit nobody else made carries over with nothing to resolve", async () => {
	// Arrange
	const sent = arrange({ at: "v-9" });
	storeDraft([EDIT_P_NOM]);
	await renderComponentGrid();

	// Act
	const dialog = await openRebase();

	// Assert
	expect(
		dialog.getByRole("listitem", { name: "update Generator ES1-ccgt" }),
	).toHaveTextContent("p_nom 3,300 → 3,450carries over");
	await saveAfterRebase(dialog);
	expect(sent).toEqual([
		{
			ifMatch: '"v-9"',
			body: {
				title: "Edit 1 generator",
				operations: [
					{
						op: "update",
						type: "generators",
						name: "ES1-ccgt",
						body: { p_nom: 3450 },
					},
				],
			},
		},
	]);
});

test("cascade deletes read their referrers at the new version in one request", async () => {
	// Arrange
	arrange({ at: "v-9" });
	const reads: { version: string | null; sent: ComponentReferrersQuery }[] = [];
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			HttpResponse.json(
				componentPage([...AT_V9, AT_V8[1]], { versionId: "v-9" }),
			),
		),
		getListComponentReferrersMockHandler(async ({ request }) => {
			const sent = (await request.json()) as ComponentReferrersQuery;
			const version = new URL(request.url).searchParams.get("version");
			reads.push({ version, sent });
			return {
				version_id: "v-9",
				components: sent.components.map(({ type, name }) => ({
					type,
					name,
					required: [],
					cascade: [],
					advisory: [],
				})),
			};
		}),
	);
	storeDraft([
		{
			op: "delete",
			type: "generators",
			name: "ES1-ccgt",
			cascade: true,
			referrers: [],
		},
		{ ...DELETE_COAL, cascade: true },
	]);
	await renderComponentGrid();

	// Act
	const dialog = await openRebase();

	// Assert
	expect(
		dialog.getByRole("listitem", { name: "delete Generator ES1-ccgt" }),
	).toBeInTheDocument();
	expect(reads).toEqual([
		{
			version: "v-9",
			sent: {
				components: [
					{ type: "generators", name: "ES1-ccgt" },
					{ type: "generators", name: "ES1-coal" },
				],
			},
		},
	]);
});

test("a delete of a component already gone is dropped and noted", async () => {
	// Arrange
	const sent = arrange({ at: "v-9" });
	storeDraft([EDIT_P_NOM, DELETE_COAL]);
	await renderComponentGrid();

	// Act
	const dialog = await openRebase();

	// Assert
	expect(
		dialog.getByRole("listitem", { name: "delete Generator ES1-coal" }),
	).toHaveTextContent("already deleted in v9dropped");
	await saveAfterRebase(dialog);
	expect(sent[0]?.body).toMatchObject({
		operations: [{ op: "update", name: "ES1-ccgt" }],
	});
});

test("a failed registry read at save time says so and leaves the dialog usable", async () => {
	// Arrange
	arrange({ at: "v-9" });
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			params.type === "buses"
				? HttpResponse.json(componentTypeDescription("Bus", "buses"))
				: problemResponse(503, "unavailable", "The registry is unavailable."),
		),
	);
	const create = {
		op: "create",
		type: "generators",
		name: "ES1-ccgt",
		body: component("Generator", "ES1-ccgt", { p_nom: 100 }),
	};
	storeDraft([create]);
	await renderComponentGrid("buses");
	const dialog = await openRebase();
	await userEvent.click(dialog.getByRole("button", { name: "Use this name" }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version…" }));

	// Assert
	expect(
		await screen.findByText("The registry is unavailable."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Keep editing" })).toBeEnabled();
	expect(storedDraft().entries).toEqual([create]);
});

test("a failed read of the current version says so in the dialog", async () => {
	// Arrange
	arrange({ at: "v-9" });
	storeDraft([EDIT_P_NOM]);
	await renderComponentGrid();
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			HttpResponse.error(),
		),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Re-apply on v9…" }),
	);

	// Assert
	const dialog = within(await screen.findByRole("dialog"));
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Could not read the current version.",
	);
	expect(dialog.getByRole("button", { name: "Save version…" })).toBeDisabled();
	expect(dialog.getByRole("button", { name: "Keep editing" })).toBeEnabled();
});

const CREATE_WIND = {
	op: "create",
	type: "generators",
	name: "ES1-wind",
	body: component("Generator", "ES1-wind", { p_nom: 500 }),
};

function storeDraftFromAnotherTab(entries: unknown[]) {
	storeDraft(entries);
	window.dispatchEvent(
		new StorageEvent("storage", {
			key: draftKey("Iberia 2035", "iberia-base"),
		}),
	);
}

test("an entry another tab adds while the dialog is open is shown and saved", async () => {
	// Arrange
	const sent = arrange({ at: "v-9" });
	storeDraft([EDIT_P_NOM]);
	await renderComponentGrid();
	const dialog = await openRebase();

	// Act
	storeDraftFromAnotherTab([EDIT_P_NOM, CREATE_WIND]);

	// Assert
	expect(
		await dialog.findByRole("listitem", { name: "create Generator ES1-wind" }),
	).toHaveTextContent("carries over");
	await saveAfterRebase(dialog);
	expect(sent[0]?.body).toMatchObject({
		operations: [
			{ op: "update", name: "ES1-ccgt" },
			{ op: "create", name: "ES1-wind" },
		],
	});
});

test("an entry another tab adds while re-applying stops the save", async () => {
	// Arrange
	const sent = arrange({ at: "v-9" });
	const create = {
		op: "create",
		type: "generators",
		name: "ES1-ccgt",
		body: component("Generator", "ES1-ccgt", { p_nom: 100 }),
	};
	let saving = false;
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) => {
			if (params.type === "buses") {
				return HttpResponse.json(componentTypeDescription("Bus", "buses"));
			}
			if (saving) {
				saving = false;
				storeDraftFromAnotherTab([create, CREATE_WIND]);
			}
			return HttpResponse.json(GENERATORS);
		}),
	);
	storeDraft([create]);
	await renderComponentGrid("buses");
	const dialog = await openRebase();
	await userEvent.click(dialog.getByRole("button", { name: "Use this name" }));
	saving = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version…" }));

	// Assert
	expect(
		await screen.findByText(
			"Your draft changed in another tab, so check it again.",
		),
	).toBeInTheDocument();
	expect(
		await dialog.findByRole("listitem", { name: "create Generator ES1-wind" }),
	).toBeInTheDocument();
	expect(sent).toEqual([]);
	expect(storedDraft().entries).toEqual([create, CREATE_WIND]);
});

test("while re-applying the dialog shows no close button", async () => {
	// Arrange
	arrange({ at: "v-9" });
	const create = {
		op: "create",
		type: "generators",
		name: "ES1-ccgt",
		body: component("Generator", "ES1-ccgt", { p_nom: 100 }),
	};
	let saving = false;
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		http.get(
			"*/frameworks/:framework/component-types/:type",
			async ({ params }) => {
				if (params.type === "buses") {
					return HttpResponse.json(componentTypeDescription("Bus", "buses"));
				}
				if (saving) {
					await held;
				}
				return HttpResponse.json(GENERATORS);
			},
		),
	);
	storeDraft([create]);
	await renderComponentGrid("buses");
	const dialog = await openRebase();
	await userEvent.click(dialog.getByRole("button", { name: "Use this name" }));
	expect(dialog.getByRole("button", { name: "Close" })).toBeInTheDocument();
	saving = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version…" }));

	// Assert
	expect(dialog.getByRole("button", { name: "Keep editing" })).toBeDisabled();
	expect(
		dialog.queryByRole("button", { name: "Close" }),
	).not.toBeInTheDocument();
	release();
	await screen.findByRole("dialog", { name: "Save a new version" });
});

function onOneVersion() {
	server.use(
		getGetCapabilitiesMockHandler(capabilities("one version")),
		getListNetworkVersionsMockHandler({
			items: [version(1, "", { version_id: "v-9" })],
		}),
	);
}

test("on storage that keeps one version, the stale draft bar names the current version", async () => {
	// Arrange
	arrange({ at: "v-9" });
	onOneVersion();
	storeDraft([EDIT_P_NOM, DELETE_COAL]);

	// Act
	await renderComponentGrid();

	// Assert
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(
		await within(bar).findByRole("button", {
			name: "Re-apply on the current version…",
		}),
	).toBeEnabled();
	expect(
		within(bar).getByText("iberia-base changed while you edited"),
	).toBeInTheDocument();
	expect(bar).not.toHaveTextContent("v1");
});

test("on storage that keeps one version, the rebase dialog names the current version", async () => {
	// Arrange
	arrange({ at: "v-9" });
	onOneVersion();
	storeDraft([EDIT_P_NOM, DELETE_COAL]);
	await renderComponentGrid();

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Re-apply on the current version…",
		}),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Re-apply your changes on the current version",
	});
	await within(dialog).findByRole("list", { name: "Changes" });
	expect(dialog).toHaveTextContent(
		"The current version was saved after you started.",
	);
	expect(dialog).not.toHaveTextContent("v1");
});
