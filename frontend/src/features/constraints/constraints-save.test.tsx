import {
	getEditComponentsWithFormDataMockHandler,
	getEditComponentsWithJsonMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBatch,
	Constraint,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkConstraintsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
	getPreviewNetworkExpressionMockHandler,
	getUpdateNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	getGetFrameworkConstraintVocabularyMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateConstraints,
} from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import {
	holdIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import { installMultipartFormData } from "@/test/multipart-form-data";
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
import { startUserpilot } from "@/test/usage-events";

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
let seriesPatches: number;

beforeEach(() => {
	current = "v7";
	atCurrent = [WIND, GAS];
	batches = [];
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
		await screen.findByRole("button", { name: "Save version" }),
	);
	return within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
}

async function stored() {
	await act(async () => draftsSettled());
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

test("a draft of component, series and constraint changes saves as one multipart batch, never the series route", async () => {
	// Arrange
	storeDraft([RAISE_Z1], [EDIT_GAS, ADD_COAL], {
		generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } },
	});
	const sent: { parts: Record<string, string>; ifMatch: string | null }[] = [];
	// Ahead of the JSON handler, which would read the form as JSON.
	server.use(
		getEditComponentsWithFormDataMockHandler(async ({ request }) => {
			sent.push({
				parts: await partsOf(request),
				ifMatch: request.headers.get("If-Match"),
			});
			current = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	const [only] = sent;
	expect(only?.ifMatch).toBe('"v7"');
	expect(Object.keys(only?.parts ?? {}).sort()).toEqual(["batch", "series"]);
	const batch = JSON.parse(only?.parts.batch ?? "") as ComponentBatch;
	expect(batch).toEqual({
		title:
			"Add 1 custom constraint; edit 1 generator, 1 custom constraint; edit p_max_pu for 1 generator",
		operations: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				body: { p_nom: 1800 },
			},
		],
		constraints: [
			WIND,
			{
				name: "gas_cap",
				expression: "sum(Generator.p_nom) <= 2500",
				description: "",
			},
			{
				name: "coal_out",
				expression: "sum(Generator.p) == 0",
				description: "No coal",
			},
		],
	});
	expect(JSON.parse(only?.parts.series ?? "")).toEqual({
		generators: { p_max_pu: { "Z1 gas": [0.5, 1] } },
	});
	expect(batches).toEqual([]);
	expect(seriesPatches).toBe(0);
});

test("a draft of series and constraint changes alone saves as one multipart batch with no operation", async () => {
	// Arrange
	storeDraft([], [EDIT_GAS], {
		generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } },
	});
	const sent: { parts: Record<string, string>; ifMatch: string | null }[] = [];
	server.use(
		getEditComponentsWithFormDataMockHandler(async ({ request }) => {
			sent.push({
				parts: await partsOf(request),
				ifMatch: request.headers.get("If-Match"),
			});
			current = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	const [only] = sent;
	expect(only?.ifMatch).toBe('"v7"');
	expect(Object.keys(only?.parts ?? {}).sort()).toEqual(["batch", "series"]);
	expect(JSON.parse(only?.parts.batch ?? "")).toEqual({
		title: "Edit 1 custom constraint; edit p_max_pu for 1 generator",
		operations: [],
		constraints: [
			WIND,
			{
				name: "gas_cap",
				expression: "sum(Generator.p_nom) <= 2500",
				description: "",
			},
		],
	});
	expect(JSON.parse(only?.parts.series ?? "")).toEqual({
		generators: { p_max_pu: { "Z1 gas": [0.5, 1] } },
	});
	expect(batches).toEqual([]);
	expect(seriesPatches).toBe(0);
});

test("a multipart save refused at a constraint lists it", async () => {
	// Arrange
	storeDraft([], [ADD_COAL], {
		generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } },
	});
	server.use(
		getEditComponentsWithFormDataMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/invalid-constraints",
					title: "Invalid constraints",
					status: 422,
					detail: "A constraint does not parse.",
					errors: [
						{
							location: "body.constraints.2.expression",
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
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	expect(refusals.getByText("coal_out")).toBeVisible();
	expect(
		refusals.getByText("expression: Expected an expression."),
	).toBeVisible();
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
		gridTestId.cell("c:c1", "expression"),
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
			await screen.findByRole("region", { name: "Draft behind" }),
		).getByRole("button", { name: /^Move changes to/ }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: /^Move your changes to/ }),
	);
	const changes = within(
		await dialog.findByRole("list", { name: "Changes to move" }),
	);

	// Assert
	expect(changes.getByText("gas_cap")).toBeVisible();
	expect(changes.getByRole("button", { name: "Drop gas_cap" })).toBeVisible();
	expect(changes.getByRole("button", { name: "Drop coal_out" })).toBeVisible();
	const reapply = dialog.getByRole("button", { name: /^Move to/ });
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
		await screen.findByRole("region", { name: "Draft behind" }),
	).toHaveTextContent("Your 1 change is on v3.");
});

async function openReapply() {
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		within(
			await screen.findByRole("region", { name: "Draft behind" }),
		).getByRole("button", { name: /^Move changes to/ }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: /^Move your changes to/ }),
	);
	return {
		dialog,
		changes: within(
			await dialog.findByRole("list", { name: "Changes to move" }),
		),
	};
}

test("Re-apply takes an add whose name the new version holds in another case as taken, and Use stores the suggested name", async () => {
	// Arrange
	current = "v8";
	atCurrent = [WIND, GAS, { ...COAL, name: "coal_out" }];
	storeDraft([], [{ ...ADD_COAL, name: "Coal_Out" }]);
	const { dialog, changes } = await openReapply();

	// Act
	await userEvent.click(
		await changes.findByRole("button", { name: "Use Coal_Out 2 for Coal_Out" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: /^Move to/ }));

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			baseVersion: "v8",
			constraints: [{ op: "create", id: "c1", name: "Coal_Out 2" }],
		}),
	);
});

test("Re-apply takes a rename onto a name the new version holds in another case as taken", async () => {
	// Arrange
	current = "v8";
	storeDraft(
		[],
		[
			{
				op: "update",
				type: "custom_constraints",
				name: "gas_cap",
				patch: { name: "WIND_SHARE" },
				before: { name: "gas_cap" },
			},
		],
	);

	// Act
	const { changes } = await openReapply();

	// Assert
	expect(
		await changes.findByRole("button", {
			name: "Keep the old name of gas_cap",
		}),
	).toBeVisible();
});

test("after a save the grid shows the list the new version holds while the network is read again", async () => {
	// Arrange
	storeDraft([], [EDIT_GAS]);
	server.use(
		getGetNetworkMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null && current === "v8") await delay("infinite");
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
				constraints: [WIND, GAS],
			});
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
	const expression = screen.getByTestId(
		gridTestId.cell("gas_cap", "expression"),
	);
	await waitFor(() =>
		expect(expression).toHaveTextContent("sum(Generator.p_nom) <= 2500"),
	);
	expect(expression).not.toHaveTextContent("Edited in your draft");
});

async function refusedAtCoal() {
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
							location: "body.constraints.2.expression",
							message: "Expected an expression.",
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
}

test("Go to cell clears a filter that hides the refused constraint", async () => {
	// Arrange
	storeDraft([], [ADD_COAL]);
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"wind",
	);

	// Act
	await refusedAtCoal();

	// Assert
	expect(screen.getByRole("searchbox", { name: "Filter rows" })).toHaveValue(
		"",
	);
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("c:c1", "expression")),
		).toHaveFocus(),
	);
});

test("a refusal's mark goes once a stored write changes that field, and not for another field", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft([], [ADD_COAL]);
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: [],
		}),
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as { constraints: Constraint[] };
			return {
				constraints: body.constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			};
		}),
		getPreviewNetworkExpressionMockHandler({
			version_id: "v7",
			timesteps: [],
			matched: 0,
			components: [],
			value: null,
			problem: null,
		}),
	);
	await open();
	await refusedAtCoal();
	const expression = () =>
		screen.getByTestId(gridTestId.cell("c:c1", "expression"));
	expect(
		within(expression()).getByTitle("Expected an expression."),
	).toBeVisible();

	// Act
	await user.dblClick(
		screen.getByTestId(gridTestId.cell("c:c1", "description")),
	);
	const description = await screen.findByRole("textbox", {
		name: "Description of coal_out",
	});
	await user.clear(description);
	await user.type(description, "Coal{Enter}");
	await act(async () => draftsSettled());

	// Assert
	expect(
		within(expression()).getByTitle("Expected an expression."),
	).toBeVisible();
	await user.pointer({
		keys: "[MouseRight]",
		target: screen.getByTestId(gridTestId.cell("c:c1", "name")),
	});
	await user.click(await screen.findByRole("menuitem", { name: "Edit…" }));
	fireEvent.change(
		within(
			await screen.findByRole("form", { name: "Edit coal_out" }),
		).getByRole("textbox", { name: "expression" }),
		{ target: { value: "sum(Generator.p) <= 0" } },
	);
	const apply = screen.getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await user.click(apply);
	await waitFor(() =>
		expect(
			within(expression()).queryByTitle("Expected an expression."),
		).toBeNull(),
	);
});

test("Re-apply takes a description recorded as none as the API's empty one, and finds no clash", async () => {
	// Arrange
	current = "v8";
	storeDraft(
		[],
		[
			{
				op: "update",
				type: "custom_constraints",
				name: "gas_cap",
				patch: { description: "Cap" },
				before: { description: null },
			},
		],
	);

	// Act
	const { changes } = await openReapply();

	// Assert
	expect(await changes.findByText("gas_cap")).toBeVisible();
	expect(changes.queryByText(/ has /)).not.toBeInTheDocument();
});

test("a refusal's mark stays on its constraint through a rename, and no constraint added under the old name takes it", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft([], [ADD_COAL]);
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: [],
		}),
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as { constraints: Constraint[] };
			return {
				constraints: body.constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			};
		}),
		getPreviewNetworkExpressionMockHandler({
			version_id: "v7",
			timesteps: [],
			matched: 0,
			components: [],
			value: null,
			problem: null,
		}),
	);
	await open();
	await refusedAtCoal();

	// Act
	await user.dblClick(screen.getByTestId(gridTestId.cell("c:c1", "name")));
	const name = await screen.findByRole("textbox", { name: "Name" });
	await user.clear(name);
	await user.type(name, "coal_x{Enter}");
	await act(async () => draftsSettled());
	await user.click(
		screen.getByRole("button", { name: "More ways to add custom constraints" }),
	);
	await user.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
	const added = await screen.findByRole("form", {
		name: "Add custom constraints",
	});
	const addedName = within(added).getByLabelText("Name");
	await user.clear(addedName);
	await user.type(addedName, "coal_out");
	fireEvent.change(within(added).getByRole("textbox", { name: "expression" }), {
		target: { value: "sum(Generator.p) <= 0" },
	});
	const apply = within(added).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await user.click(apply);
	await act(async () => draftsSettled());

	// Assert
	expect(screen.getByTestId(gridTestId.cell("c:c1", "name"))).toHaveTextContent(
		"coal_x",
	);
	expect(
		within(
			screen.getByTestId(gridTestId.cell("c:c1", "expression")),
		).getByTitle("Expected an expression."),
	).toBeVisible();
	const second = await waitFor(() => {
		const row = screen
			.getAllByRole("gridcell")
			.find(
				(each) =>
					each.getAttribute("col-id") === "name" &&
					each.textContent?.includes("coal_out"),
			)
			?.closest("[row-id]")
			?.getAttribute("row-id");
		if (row === undefined || row === null || row === "c1")
			throw new Error("No added coal_out row");
		return row;
	});
	expect(
		within(
			screen.getByTestId(gridTestId.cell(second, "expression")),
		).queryByTitle("Expected an expression."),
	).toBeNull();
});

test("Re-apply suggests a free name for an add whose name lower-cases longer, İ_cap", async () => {
	// Arrange
	current = "v8";
	atCurrent = [WIND, GAS, { ...COAL, name: "İ_CAP" }];
	storeDraft([], [{ ...ADD_COAL, name: "İ_cap" }]);

	// Act
	const { changes } = await openReapply();

	// Assert
	expect(
		await changes.findByRole("button", { name: "Use İ_cap 2 for İ_cap" }),
	).toBeVisible();
});

test("Re-apply finds no clash in a rename of a constraint's own saved name to another case", async () => {
	// Arrange
	current = "v8";
	storeDraft(
		[],
		[
			{
				op: "update",
				type: "custom_constraints",
				name: "gas_cap",
				patch: { name: "GAS_CAP" },
				before: { name: "gas_cap" },
			},
		],
	);

	// Act
	const { dialog, changes } = await openReapply();

	// Assert
	expect(await changes.findByText("gas_cap")).toBeVisible();
	expect(
		changes.queryByRole("button", { name: "Keep the old name of gas_cap" }),
	).not.toBeInTheDocument();
	expect(dialog.getByRole("button", { name: /^Move to/ })).toBeEnabled();
});

test("Re-apply suggests a free name past a suffix too large for a number to hold exactly", async () => {
	// Arrange
	current = "v8";
	atCurrent = [
		WIND,
		GAS,
		{ ...COAL, name: "CAP" },
		{ ...COAL, name: "CAP 9007199254740992" },
	];
	storeDraft([], [{ ...ADD_COAL, name: "cap" }]);

	// Act
	const { changes } = await openReapply();

	// Assert
	expect(
		await changes.findByRole("button", {
			name: "Use cap 9007199254740993 for cap",
		}),
	).toBeVisible();
});

test("the stale band names constraint edits as such when they sit on another version than the series", async () => {
	// Arrange
	current = "v9";
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		constraints: [EDIT_GAS],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } } },
		seriesBaseVersion: "v8",
	});

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const band = await screen.findByRole("region", { name: "Draft behind" });
	expect(band).toHaveTextContent("Your constraint edits are on");
	expect(band).not.toHaveTextContent("component edits");
});

test("Re-apply carries an edit of a constraint the new version holds", async () => {
	// Arrange
	current = "v8";
	atCurrent = [
		WIND,
		GAS,
		{ name: "coal_out", expression: "sum(Generator.p) == 0", description: "" },
	];
	storeDraft(
		[],
		[
			{
				op: "update",
				type: "custom_constraints",
				name: "coal_out",
				patch: { expression: "sum(Generator.p) <= 1" },
				before: { expression: "sum(Generator.p) == 0" },
			},
		],
	);

	// Act
	const { dialog, changes } = await openReapply();
	await changes.findByText("coal_out");
	await userEvent.click(dialog.getByRole("button", { name: /^Move to/ }));

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			baseVersion: "v8",
			constraints: [
				{
					op: "update",
					name: "coal_out",
					patch: { expression: "sum(Generator.p) <= 1" },
				},
			],
		}),
	);
});

test("Re-apply takes an edited constraint's saved value from the new version", async () => {
	// Arrange
	current = "v8";
	atCurrent = [WIND, { ...GAS, description: "Theirs" }];
	storeDraft(
		[],
		[
			{
				op: "update",
				type: "custom_constraints",
				name: "gas_cap",
				patch: { description: "Mine" },
				before: { description: "" },
			},
		],
	);

	// Act
	const { dialog, changes } = await openReapply();
	await changes.findByText("gas_cap");
	await userEvent.click(dialog.getByRole("button", { name: /^Move to/ }));

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			baseVersion: "v8",
			constraints: [
				{
					op: "update",
					name: "gas_cap",
					patch: { description: "Mine" },
					before: { description: "Theirs" },
				},
			],
		}),
	);
});

test("a component save refused at a saved constraint lists it, and Go to cell opens it", async () => {
	// Arrange
	storeDraft([RAISE_Z1], []);
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/invalid-constraints",
					title: "Invalid constraints",
					status: 422,
					detail: "A constraint does not hold.",
					errors: [
						{
							location: "body.constraints.0.expression",
							message: "Nothing left to sum.",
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
	expect(refusals.getByText("wind_share")).toBeVisible();

	// Act
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("wind_share", "expression")),
		).toHaveFocus(),
	);
});

test("a save's cleanup takes nothing back from a draft another tab began while it was in flight", async () => {
	// Arrange
	storeDraft([], [EDIT_GAS]);
	server.use(
		getEditComponentsWithJsonMockHandler(async ({ request }) => {
			batches.push((await request.json()) as ComponentBatch);
			storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
				baseVersion: "v7",
				entries: [RAISE_Z1],
				series: {},
				life: "another",
				stamp: "another tab",
			});
			current = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	await waitFor(async () =>
		expect(await stored()).toMatchObject({ entries: [RAISE_Z1] }),
	);
	expect(
		((await stored()) as { constraints?: unknown } | undefined)?.constraints,
	).toBeUndefined();
});

const settle = () =>
	act(() => new Promise((resolve) => setTimeout(resolve, 50)));

test("a save of component and constraint changes sends version_saved counting the constraint changes, not the list", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([RAISE_Z1], [EDIT_GAS, DROP_WIND, ADD_COAL]);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(batches).toHaveLength(1));
	await settle();
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("version_saved", {
		components_added: 0,
		components_edited: 1,
		components_deleted: 0,
		component_types: 1,
		series_changed: 0,
		constraints: 3,
	});
});

test("a save refused at a component and a constraint sends one version_save_refused listing both", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([RAISE_Z1], [ADD_COAL]);
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/invalid-component-attributes",
					title: "Invalid",
					status: 422,
					detail: "Invalid.",
					errors: [
						{ location: "operations[0].p_nom", message: "Too large." },
						{
							location: "constraints.2.expression",
							message: "Expected an expression.",
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await dialog.findByRole("list", { name: "Refused changes" });
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"version_save_refused",
			{
				what: "components,constraints",
				reason: "invalid-component-attributes",
			},
		],
	]);
});

test("a multipart save refused at a constraint sends version_save_refused for constraints alone", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([], [ADD_COAL], {
		generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } },
	});
	server.use(
		getEditComponentsWithFormDataMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/invalid-constraints",
					title: "Invalid constraints",
					status: 422,
					detail: "A constraint does not parse.",
					errors: [
						{
							location: "body.constraints.2.expression",
							message: "Expected an expression.",
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
	await open();
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await dialog.findByRole("list", { name: "Refused changes" });
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"version_save_refused",
			{ what: "constraints", reason: "invalid-constraints" },
		],
	]);
});

test("a constraint refusal whose type list cannot be read sends version_save_refused for constraints alone", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([RAISE_Z1], [ADD_COAL]);
	let typesDown = false;
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			if (typesDown) {
				throw HttpResponse.json(
					{ type: "/problems/unavailable", title: "Down", status: 503 },
					{ status: 503 },
				);
			}
			return { items: [] };
		}),
		getEditComponentsWithJsonMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/invalid-constraints",
					title: "Invalid constraints",
					status: 422,
					detail: "A constraint does not parse.",
					errors: [
						{
							location: "constraints.2.expression",
							message: "Expected an expression.",
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByTestId(gridTestId.cell("gas_cap", "name"));
	const dialog = await openSave();
	typesDown = true;
	queryClient.removeQueries({
		queryKey: getListFrameworkComponentTypesQueryKey("pypsa"),
	});

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await dialog.findByText("Expected an expression.");
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"version_save_refused",
			{ what: "constraints", reason: "invalid-constraints" },
		],
	]);
});

test("a constraint added with no expression keeps Save off, listed with the required fields left empty, and Go to cell reaches it", async () => {
	// Arrange
	storeDraft(
		[],
		[
			{
				op: "create",
				type: "custom_constraints",
				name: "New custom constraint 1",
				id: "n1",
				body: { expression: "" },
			},
		],
	);
	await open();
	const dialog = await openSave();
	const empty = within(
		dialog.getByRole("list", { name: "Required fields left empty" }),
	);
	expect(empty.getByText("New custom constraint 1")).toBeVisible();
	expect(dialog.getByRole("button", { name: /^Save v/ })).toBeDisabled();

	// Act
	await userEvent.click(empty.getByRole("button", { name: "Go to cell" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("c:n1", "expression")),
		).toHaveFocus(),
	);
	expect(batches).toEqual([]);
});

test("a constraint added with no expression while Save waits for the draft to be stored is not sent", async () => {
	// Arrange
	storeDraft([], [EDIT_GAS]);
	await open();
	const dialog = await openSave();
	const release = holdIndexedDbWrites();
	act(() => {
		updateConstraints("gb", "zonal", "v7", (part) => ({
			...part,
			entries: part.entries.map((entry) =>
				entry.op === "update"
					? { ...entry, patch: { expression: "sum(Generator.p_nom) <= 2600" } }
					: entry,
			),
		}));
	});
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Act
	act(() => {
		updateConstraints("gb", "zonal", "v7", (part) => ({
			...part,
			entries: [
				...part.entries,
				{
					op: "create",
					type: "custom_constraints",
					name: "New custom constraint 1",
					id: "n1",
					body: { expression: "" },
				},
			],
		}));
	});
	release();

	// Assert
	await waitFor(() => expect(dialog.getByLabelText("Title")).toBeEnabled());
	expect(
		dialog.getByRole("list", { name: "Required fields left empty" }),
	).toBeVisible();
	expect(batches).toEqual([]);
});

test("a constraint added with an expression of spaces alone keeps Save off, listed with the required fields left empty", async () => {
	// Arrange
	storeDraft(
		[],
		[
			{
				op: "create",
				type: "custom_constraints",
				name: "New custom constraint 1",
				id: "n1",
				body: { expression: "   " },
			},
		],
	);
	await open();

	// Act
	const dialog = await openSave();

	// Assert
	expect(
		within(
			dialog.getByRole("list", { name: "Required fields left empty" }),
		).getByText("New custom constraint 1"),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: /^Save v/ })).toBeDisabled();
	expect(batches).toEqual([]);
});
