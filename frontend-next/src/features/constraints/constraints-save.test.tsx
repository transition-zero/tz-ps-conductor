import {
	getEditComponentsWithFormDataMockHandler,
	getEditComponentsWithJsonMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBatch,
	Constraint,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
	getUpdateNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import { installMultipartFormData } from "@/test/multipart-form-data";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

installMultipartFormData();

const KEY = draftKey("gb", "zonal");
const PAGE = `${NETWORK}/components/custom_constraints`;

const WIND: Constraint = {
	name: "wind_share",
	expression: 'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Load.p_set)',
	description: "At least 40% of demand from wind",
};
// The API answers a constraint with no description with an empty one.
const GAS: Constraint = {
	name: "gas_cap",
	expression: "sum(Generator.p_nom) <= 2000",
	description: "",
};
const COAL: Constraint = {
	name: "coal_cap",
	expression: "sum(Generator.p_nom) <= 10",
};

const RAISE_Z1 = {
	op: "update",
	type: "generators",
	name: "Z1 gas",
	patch: { p_nom: 1800 },
	before: { p_nom: 1600 },
};
const EDIT_GAS = {
	op: "update",
	type: "custom_constraints",
	name: "gas_cap",
	patch: { expression: "sum(Generator.p_nom) <= 2500" },
	before: { expression: "sum(Generator.p_nom) <= 2000" },
};
const DROP_WIND = {
	op: "delete",
	type: "custom_constraints",
	name: "wind_share",
	cascade: false,
	referrers: [],
};
const ADD_COAL = {
	op: "create",
	type: "custom_constraints",
	name: "coal_out",
	id: "c1",
	body: { expression: "sum(Generator.p) == 0", description: "No coal" },
};

let current: string;
let atCurrent: Constraint[];
let batches: ComponentBatch[];
let multipart: ComponentBatch[];
let seriesPatches: number;

beforeEach(() => {
	current = "v7";
	atCurrent = [WIND, GAS];
	batches = [];
	multipart = [];
	seriesPatches = 0;
	arrange({
		supportsConstraints: true,
		constraints: [WIND, GAS],
		fields: {
			generators: [field("p_nom"), field("p_max_pu", { series: "optional" })],
		},
		rows: {
			generators: [
				{ component_type: "Generator", name: "Z1 gas", p_nom: 1600 },
			],
		},
	});
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: asked ?? current,
				status: "not_run",
				timesteps: ["2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z"],
				component_counts: { generators: 1 },
				derived_values: [],
				results_run_id: null,
				constraints: asked === null ? atCurrent : [WIND, GAS],
			});
		}),
		getEditComponentsWithJsonMockHandler(async ({ request }) => {
			batches.push((await request.json()) as ComponentBatch);
			current = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
		getUpdateNetworkSeriesMockHandler(() => {
			seriesPatches += 1;
			return { version_id: "v8", created: true } as never;
		}),
		getGetNetworkSeriesMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? current,
			timesteps: ["2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z"],
			series: { generators: { p_max_pu: { "Z1 gas": [1, 1] } } },
		})),
	);
});

async function partsOf(request: Request): Promise<Record<string, string>> {
	const boundary = /boundary=(.+)$/.exec(
		request.headers.get("content-type") ?? "",
	)?.[1];
	const text = await request.text();
	return Object.fromEntries(
		text.split(`--${boundary}`).flatMap((part) => {
			const name = /name="([^"]+)"/.exec(part)?.[1];
			const body = part.split("\r\n\r\n").slice(1).join("\r\n\r\n");
			return name === undefined ? [] : [[name, body.replace(/\r\n$/, "")]];
		}),
	);
}

function storeDraft(
	entries: unknown[],
	constraints: unknown[],
	series: object = {},
	baseVersion = "v7",
) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion,
		entries,
		constraints,
		series,
	});
}

async function open(path = PAGE, row = "gas_cap") {
	await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(gridTestId.cell(row, "name"));
}

async function openSave() {
	await userEvent.click(
		await screen.findByRole("button", { name: "More ways to save" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /Save version/ }),
	);
	return within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

test("a draft of component and constraint changes saves as one batch carrying the list the draft leaves", async () => {
	// Arrange
	storeDraft([RAISE_Z1], [EDIT_GAS, DROP_WIND, ADD_COAL]);
	await open();
	const dialog = await openSave();

	// Act
	expect(dialog.getByText("4 changes")).toBeVisible();
	expect(dialog.getByLabelText("Title")).toHaveValue(
		"Add 1 custom constraint; edit 1 generator, 1 custom constraint; delete 1 custom constraint",
	);
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]).toMatchObject({
		operations: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				body: { p_nom: 1800 },
			},
		],
		constraints: [
			{ name: "gas_cap", expression: "sum(Generator.p_nom) <= 2500" },
			{
				name: "coal_out",
				expression: "sum(Generator.p) == 0",
				description: "No coal",
			},
		],
	});
	expect(await stored()).toBeUndefined();
});

test("a draft of constraint changes alone saves as a JSON batch with no operation", async () => {
	// Arrange
	storeDraft([], [EDIT_GAS]);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	expect(batches[0]?.operations).toEqual([]);
	expect(batches[0]?.constraints).toEqual([
		WIND,
		{
			name: "gas_cap",
			expression: "sum(Generator.p_nom) <= 2500",
			description: "",
		},
	]);
});

test("a draft of series and constraint changes saves through the multipart batch, never the series route", async () => {
	// Arrange
	storeDraft([], [EDIT_GAS], {
		generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } },
	});
	// Ahead of the JSON handler, which would read the form as JSON.
	server.use(
		getEditComponentsWithFormDataMockHandler(async ({ request }) => {
			const parts = await partsOf(request);
			multipart.push(JSON.parse(parts.batch ?? "") as ComponentBatch);
			current = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(multipart).toHaveLength(1));
	expect(multipart[0]?.operations).toEqual([]);
	expect(multipart[0]?.constraints).toHaveLength(2);
	expect(batches).toEqual([]);
	expect(seriesPatches).toBe(0);
});

test("a refused constraint is listed in the Save dialog, and Go to cell opens it in the grid", async () => {
	// Arrange
	storeDraft([], [DROP_WIND, ADD_COAL]);
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/invalid-constraints",
					title: "Invalid constraints",
					status: 422,
					detail: "A constraint does not parse.",
					errors: [
						{
							location: "body.constraints.1.expression",
							message: "Expected an expression.",
							position: 3,
							end: 4,
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
	await open(`${NETWORK}/components/generators`, "Z1 gas");
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	expect(refusals.getByText("Custom constraint")).toBeVisible();
	expect(refusals.getByText("coal_out")).toBeVisible();
	expect(
		refusals.getByText("expression: Expected an expression."),
	).toBeVisible();

	// Act
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	const refused = await screen.findByTestId(
		gridTestId.cell("c1", "expression"),
	);
	await waitFor(() => expect(refused).toHaveFocus());
	expect(within(refused).getByTitle("Expected an expression.")).toBeVisible();
});

test("Re-apply lists an edit of a constraint the new version deleted, and an add whose name it now holds, as conflicts, and carries the rest onto it", async () => {
	// Arrange
	current = "v8";
	atCurrent = [WIND, { ...COAL, name: "coal_out" }];
	storeDraft([], [EDIT_GAS, ADD_COAL, DROP_WIND]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		within(
			await screen.findByRole("region", { name: "Stale draft" }),
		).getByRole("button", { name: /^Re-apply on/ }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: /^Re-apply your changes on/ }),
	);
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to re-apply" }),
	);

	// Assert
	expect(changes.getByText("gas_cap")).toBeVisible();
	expect(changes.getByRole("button", { name: "Drop gas_cap" })).toBeVisible();
	expect(changes.getByRole("button", { name: "Drop coal_out" })).toBeVisible();
	const reapply = dialog.getByRole("button", { name: /^Re-apply on/ });
	expect(reapply).toBeDisabled();

	// Act
	await userEvent.click(changes.getByRole("button", { name: "Drop gas_cap" }));
	await userEvent.click(changes.getByRole("button", { name: "Drop coal_out" }));
	await userEvent.click(reapply);

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			baseVersion: "v8",
			entries: [],
			constraints: [DROP_WIND],
		}),
	);
});

test("the stale band names the version a draft of constraint changes alone sits on", async () => {
	// Arrange
	current = "v8";
	storeDraft([], [EDIT_GAS]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("region", { name: "Stale draft" }),
	).toHaveTextContent("Your 1 change sits on v3.");
});
