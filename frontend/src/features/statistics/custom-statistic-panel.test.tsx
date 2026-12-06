import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	ConstraintCheckProblem,
	DerivedValue,
	DerivedValueResult,
	MeasureQuery,
	NetworkDerivedValues,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkDerivedValuesMockHandler,
	getGetNetworkDerivedValueResultsMockHandler,
	getGetNetworkMockHandler,
	getWriteNetworkDerivedValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getCalculateRunDerivedValuesMockHandler,
	getGetRunMockHandler,
	getGetRunResponseMock,
	getQueryRunMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import { expect, test } from "vitest";
import { arrange, NETWORK } from "@/test/components";
import { gridText } from "@/test/grid-text";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const WIND_SHARE: DerivedValue = {
	name: "Wind share",
	expression: 'sum(supply(Generator[carrier="wind"])) / sum(supply(Generator))',
	unit: "%",
	description: "",
};

const SOLAR = {
	name: "Solar output",
	expression: "sum(supply(Generator))",
	unit: "MWh",
	description: "Supply from every generator.",
};

const VALUES: Record<string, number> = {
	"Wind share": 42.5,
	"Solar output": 1250,
};

const figure = (total: number): DerivedValueResult["value"] => ({
	dimensions: [],
	rows: [{ component_type: null, component: null, total, values: null }],
});

const version = (number: number): NetworkVersion => ({
	version_id: `v${number}`,
	version_number: number,
	title: `Edit ${number}`,
	created_at: "2026-11-01T09:30:00Z",
	copied_from: null,
	parent_version_id: null,
	status: "succeeded",
});

const problem = (status: number, type: string, detail: string) =>
	HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

interface SetUp {
	solved?: boolean;
	live?: boolean;
	check?: ConstraintCheckProblem[];
	preview?: Pick<DerivedValueResult, "value" | "problem">;
	refuseWrite?: () => Response | undefined;
	unversioned?: boolean;
}

function setUp({
	solved = true,
	live = true,
	check = [],
	preview = { value: figure(1250), problem: null },
	refuseWrite,
	unversioned = false,
}: SetUp = {}) {
	const network = arrange({
		counts: {},
		versionCounts: {},
		resultsRunId: solved ? "run-1" : null,
		status: solved ? "succeeded" : "not_run",
		derivedValues: [WIND_SHARE],
		versions: [version(6), version(7)],
	});
	const state = { version: "v7", derived: [WIND_SHARE] };
	const calls = {
		checks: [] as NetworkDerivedValues[],
		previews: [] as { run: string; body: NetworkDerivedValues }[],
		writes: [] as { ifMatch: string | null; body: NetworkDerivedValues }[],
	};
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: ["carrier"],
		}),
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null
				? {
						...network,
						version_id: unversioned ? null : state.version,
						derived_values: state.derived,
					}
				: { ...network, version_id: asked, derived_values: [WIND_SHARE] };
		}),
		getQueryRunMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			const keys = query.group_by ?? [];
			return {
				run_id: "run-1",
				timesteps: [],
				group_by: keys,
				measures: [
					{
						name: "supply",
						unit: "MWh",
						dimensions: ["components"],
						rows: [
							{
								group: Object.fromEntries(keys.map((key) => [key, "wind"])),
								total: 4000,
								values: null,
							},
						],
					},
				],
				measures_computing: [],
				measures_unavailable: [],
			};
		}),
		getGetNetworkDerivedValueResultsMockHandler(() => ({
			version_id: state.version,
			authoring_run_id: "run-1",
			timesteps: [],
			derived_values: state.derived.map((each) => ({
				name: each.name,
				expression: each.expression,
				unit: each.unit ?? "",
				description: each.description ?? "",
				value: figure(VALUES[each.name] ?? 0),
				problem: null,
			})),
			measures_computing: [],
			measures_unavailable: [],
			is_live: live,
		})),
		getGetRunMockHandler(
			getGetRunResponseMock({
				id: "run-1",
				status: "succeeded",
				output_version_id: "v7",
				started_at: "2026-12-06T14:00:00Z",
				finished_at: "2026-12-06T14:05:00Z",
			}),
		),
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const body = (await request.json()) as NetworkDerivedValues;
			calls.checks.push(body);
			return {
				derived_values: body.derived_values.map(({ name }) => ({
					name,
					problems: check,
				})),
			};
		}),
		getCalculateRunDerivedValuesMockHandler(async ({ params, request }) => {
			const body = (await request.json()) as NetworkDerivedValues;
			calls.previews.push({ run: String(params.id), body });
			return {
				version_id: "v7",
				authoring_run_id: "run-1",
				timesteps: [],
				derived_values: body.derived_values.map((each) => ({
					name: each.name,
					expression: each.expression,
					unit: each.unit ?? "",
					description: each.description ?? "",
					...preview,
				})),
				measures_computing: [],
				measures_unavailable: [],
				is_live: live,
			};
		}),
		getWriteNetworkDerivedValuesMockHandler(async ({ request }) => {
			const body = (await request.json()) as NetworkDerivedValues;
			calls.writes.push({ ifMatch: request.headers.get("If-Match"), body });
			const refusal = refuseWrite?.();
			if (refusal !== undefined) throw refusal;
			state.version = "v8";
			state.derived = body.derived_values;
			return version(8);
		}),
	);
	return { calls, state };
}

const card = () => screen.findByRole("region", { name: "Statistics" });
const panel = () =>
	screen.findByRole("dialog", { name: "Add custom statistic" });
const builtInRows = () =>
	gridText(screen.getByRole("grid", { name: "Built-in statistics" }));

async function openOverview(location = NETWORK) {
	await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
}

async function openTab(location = `${NETWORK}/statistics`) {
	await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1, name: "Statistics" });
}

async function addFromCard() {
	await userEvent.click(
		await within(await card()).findByRole("button", {
			name: "Add custom statistic",
		}),
	);
	return panel();
}

async function addFromTab() {
	await userEvent.click(
		await within(
			screen.getByRole("region", { name: "Custom statistics" }),
		).findByRole("button", { name: "Add custom statistic" }),
	);
	return panel();
}

async function fill(
	dialog: HTMLElement,
	{ name, expression, unit, description }: Partial<typeof SOLAR>,
) {
	const at = within(dialog);
	if (name !== undefined)
		await userEvent.type(at.getByRole("textbox", { name: "name" }), name);
	if (expression !== undefined)
		await userEvent.type(
			at.getByRole("textbox", { name: "expression" }),
			expression,
		);
	if (unit !== undefined)
		await userEvent.type(at.getByRole("textbox", { name: "unit" }), unit);
	if (description !== undefined)
		await userEvent.type(
			at.getByRole("textbox", { name: "description" }),
			description,
		);
}

const save = (dialog: HTMLElement) =>
	within(dialog).getByRole("button", { name: "Save" });

const checked = (dialog: HTMLElement) =>
	within(dialog).findByText("Checks out");

test("a check error keeps Save off and says what is wrong", async () => {
	// Arrange
	setUp({
		check: [
			{
				severity: "error",
				message: "Generator has no attribute supplyy.",
				position: 4,
				end: 11,
			},
		],
	});
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await fill(dialog, { name: "Solar output", expression: "sum(supplyy" });

	// Assert
	expect(
		await within(dialog).findByText("Generator has no attribute supplyy."),
	).toBeVisible();
	expect(save(dialog)).toBeDisabled();
});

test("a valid statistic saves with If-Match and the whole new list, closes, and shows its value on the card beside the built-in statistics", async () => {
	// Arrange
	const { calls } = setUp();
	await openOverview();
	await waitFor(() => expect(builtInRows()).toHaveLength(2));
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Add custom statistic" }),
		).toBeNull(),
	);
	expect(calls.writes).toEqual([
		{
			ifMatch: '"v7"',
			body: {
				derived_values: [WIND_SHARE, SOLAR],
				title: "Add custom statistic Solar output",
			},
		},
	]);
	const list = within(
		within(await card()).getByRole("list", { name: "Custom statistics" }),
	);
	await waitFor(() =>
		expect(
			list.getAllByRole("listitem").map((item) => item.textContent),
		).toEqual([
			`Wind share${WIND_SHARE.expression}42.5%`,
			`Solar output${SOLAR.expression}1,250MWh`,
		]),
	);
	expect(builtInRows()).toHaveLength(2);
});

test("a valid statistic saved from the tab shows there with its value", async () => {
	// Arrange
	setUp();
	await openTab();
	const dialog = await addFromTab();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	const article = await within(
		screen.getByRole("region", { name: "Custom statistics" }),
	).findByRole("article", { name: "Solar output" });
	await waitFor(() => expect(article).toHaveTextContent("1,250"));
	await waitFor(() => expect(builtInRows()).toHaveLength(2));
});

test("on a warehouse that keeps no versions, a saved statistic shows its value on the card", async () => {
	// Arrange
	const { calls } = setUp({ unversioned: true });
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	const list = within(
		within(await card()).getByRole("list", { name: "Custom statistics" }),
	);
	await waitFor(() =>
		expect(list.getAllByRole("listitem").at(-1)).toHaveTextContent(
			`Solar output${SOLAR.expression}1,250MWh`,
		),
	);
});

test("an unsolved network saves a checked statistic, previews nothing and says its value shows after a solve", async () => {
	// Arrange
	const { calls } = setUp({ solved: false });
	await openTab();
	const dialog = await addFromTab();

	// Act
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Assert
	expect(
		within(dialog).getByText("The value shows after a solve."),
	).toBeVisible();
	expect(within(dialog).getByText("Saves v8")).toBeVisible();
	await userEvent.click(save(dialog));
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.previews).toEqual([]);
	expect(
		await within(
			screen.getByRole("region", { name: "Custom statistics" }),
		).findByRole("article", { name: "Solar output" }),
	).toBeVisible();
});

test("a preview problem shows but keeps Save on", async () => {
	// Arrange
	const { calls } = setUp({
		preview: {
			value: null,
			problem: {
				severity: "error",
				message: "supply(Generator) is zero everywhere.",
				position: null,
				end: null,
			},
		},
	});
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await fill(dialog, SOLAR);

	// Assert
	expect(
		await within(dialog).findByText("supply(Generator) is zero everywhere."),
	).toBeVisible();
	expect(save(dialog)).toBeEnabled();
	await userEvent.click(save(dialog));
	await waitFor(() => expect(calls.writes).toHaveLength(1));
});

test("a network small enough to work out live previews the value as typing pauses, from the solve's run", async () => {
	// Arrange
	const { calls } = setUp({ live: true });
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await fill(dialog, SOLAR);

	// Assert
	const value = within(within(dialog).getByRole("region", { name: "Value" }));
	expect(await value.findByText("1,250")).toBeVisible();
	expect(value.getByText("Value from the solve of v7")).toBeVisible();
	expect(value.getByText("Updates as you type")).toBeVisible();
	expect(value.queryByRole("button", { name: "Preview" })).toBeNull();
	expect(
		calls.previews.map(({ run, body }) => [
			run,
			body.derived_values.map(({ expression }) => expression),
		]),
	).toEqual([["run-1", [SOLAR.expression]]]);
	expect(
		within(dialog).getByText("Saves v8; the solve's results are kept"),
	).toBeVisible();
});

test("a network too big to work out live waits for Preview", async () => {
	// Arrange
	const { calls } = setUp({ live: false });
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	const value = within(within(dialog).getByRole("region", { name: "Value" }));
	expect(calls.previews).toEqual([]);
	expect(value.queryByText("1,250")).toBeNull();

	// Act
	await userEvent.click(value.getByRole("button", { name: "Preview" }));

	// Assert
	expect(await value.findByText("1,250")).toBeVisible();
	expect(calls.previews).toHaveLength(1);
});

test("a server that keeps no run values previews nothing, says why, and still saves", async () => {
	// Arrange
	const { calls } = setUp();
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "This warehouse keeps no run measures.",
			},
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		}),
	);
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Assert
	const value = within(within(dialog).getByRole("region", { name: "Value" }));
	expect(
		value.getByText("This warehouse keeps no run measures."),
	).toBeVisible();
	expect(value.queryByRole("button", { name: "Preview" })).toBeNull();
	await userEvent.click(save(dialog));
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.previews).toEqual([]);
});

test("a save refused because the network changed asks to reload, and the next save names the version Reload read", async () => {
	// Arrange
	let refuse = true;
	const { calls, state } = setUp({
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	expect(
		await within(dialog).findByText("zonal changed since you opened it."),
	).toBeVisible();
	refuse = false;
	state.version = "v9";
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			within(dialog).queryByText(/changed since you opened it/),
		).toBeNull(),
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await waitFor(() => expect(calls.writes).toHaveLength(2));
	expect(calls.writes[1]?.ifMatch).toBe('"v9"');
});

test("a name another custom statistic holds, in any case, is refused before saving", async () => {
	// Arrange
	const { calls } = setUp();
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await fill(dialog, { name: "wind SHARE ", expression: SOLAR.expression });
	await checked(dialog);

	// Assert
	expect(
		within(dialog).getByText(
			"A custom statistic named Wind share already exists.",
		),
	).toBeVisible();
	expect(save(dialog)).toBeDisabled();
	expect(calls.writes).toEqual([]);
});

test("Cancel with input asks first, and Keep editing keeps it", async () => {
	// Arrange
	setUp();
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, { unit: "MWh" });

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	const asking = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	await userEvent.click(
		within(asking).getByRole("button", { name: "Keep editing" }),
	);
	expect(
		within(await panel()).getByRole("textbox", { name: "unit" }),
	).toHaveValue("MWh");
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Add custom statistic" }),
		).toBeNull(),
	);
});

test("Cancel with no input closes at once", async () => {
	// Arrange
	setUp();
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Add custom statistic" }),
		).toBeNull(),
	);
	expect(
		screen.queryByRole("dialog", { name: "Discard your input?" }),
	).toBeNull();
});

test("an earlier version's card offers no Add", async () => {
	// Arrange
	setUp();

	// Act
	await openOverview(`${NETWORK}/versions/v6`);

	// Assert
	const body = within(await card());
	await body.findByRole("list", { name: "Custom statistics" });
	expect(
		body.queryByRole("button", { name: "Add custom statistic" }),
	).toBeNull();
});

test("an earlier version's tab offers no Add", async () => {
	// Arrange
	setUp();

	// Act
	await openTab(`${NETWORK}/versions/v6/statistics`);

	// Assert
	await within(
		screen.getByRole("region", { name: "Custom statistics" }),
	).findByRole("article", { name: "Wind share" });
	expect(
		screen.queryByRole("button", { name: "Add custom statistic" }),
	).toBeNull();
});
