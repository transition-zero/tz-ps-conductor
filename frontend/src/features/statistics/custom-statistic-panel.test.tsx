import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	ConstraintCheckProblem,
	DerivedValue,
	DerivedValueResult,
	MeasureQuery,
	NetworkDerivedValues,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getCheckNetworkDerivedValuesMockHandler,
	getGetNetworkDerivedValueResultsMockHandler,
	getGetNetworkMockHandler,
	getListNetworkVersionsMockHandler,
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
import { afterEach, expect, test, vi } from "vitest";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { useCustomStatisticPanel } from "@/features/statistics/use-custom-statistic-panel";
import { arrange, NETWORK } from "@/test/components";
import { gridText } from "@/test/grid-text";
import { storeInIndexedDb } from "@/test/indexed-db";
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

const OTHER_TAB: DerivedValue = {
	name: "Gas share",
	expression: 'sum(supply(Generator[carrier="gas"])) / sum(supply(Generator))',
	unit: "%",
	description: "",
};

const BROKEN: DerivedValue = {
	name: "Broken",
	expression: "sum(Generator.p_nomm)",
	unit: "",
	description: "",
};

const BROKEN_PROBLEM: ConstraintCheckProblem = {
	severity: "error",
	message: "Generator has no attribute p_nomm.",
	position: 4,
	end: 20,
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
	// The problems the check finds in the statistic being added.
	check?: ConstraintCheckProblem[];
	// The problems the check finds in a statistic the network holds, by its name.
	held?: Record<string, ConstraintCheckProblem[]>;
	// The statistics the network holds.
	derived?: DerivedValue[];
	// Answers the version's derived-values read in place of its values.
	refuseSaved?: () => Response | undefined;
	// Answers the check's `call`th request (from 0) in place of its problems.
	refuseCheck?: (call: number) => Response | undefined;
	preview?: Pick<DerivedValueResult, "value" | "problem">;
	refuseWrite?: () => Response | undefined;
	unversioned?: boolean;
	// Answers the calculation's `call`th request (from 0) in place of `preview`.
	calculate?: (
		expression: string,
		call: number,
	) => Response | (Outcome & { measures_computing?: string[] });
	// The version's derived-values read answers once this settles.
	savedHold?: Promise<void>;
	// A write answers once this settles.
	writeHold?: Promise<void>;
	// The write numbered `call` (from 0) answers once its entry settles.
	writeHolds?: Promise<void>[];
	// The current read of a network named "other" answers once this settles.
	otherHold?: Promise<void>;
}

type Outcome = Pick<DerivedValueResult, "value" | "problem">;

function setUp({
	solved = true,
	live = true,
	check = [],
	held = {},
	derived = [WIND_SHARE],
	refuseSaved,
	refuseCheck,
	preview = { value: figure(1250), problem: null },
	refuseWrite,
	unversioned = false,
	calculate,
	savedHold,
	writeHold,
	writeHolds = [],
	otherHold,
}: SetUp = {}) {
	const network = arrange({
		counts: {},
		versionCounts: {},
		resultsRunId: solved ? "run-1" : null,
		status: solved ? "succeeded" : "not_run",
		derivedValues: derived,
		versions: [version(6), version(7)],
	});
	const state = {
		version: "v7",
		derived,
		run: solved ? "run-1" : (null as string | null),
		// The current network's read fails while this is set.
		networkFails: false,
		// The version's derived-values read fails while this is set.
		savedFails: false,
		check,
		held,
	};
	// Each version's statistics, as a read naming one answers them.
	const snapshots = new Map<string, DerivedValue[]>([["v7", derived]]);
	const calls = {
		checks: [] as NetworkDerivedValues[],
		previews: [] as { run: string; body: NetworkDerivedValues }[],
		writes: [] as { ifMatch: string | null; body: NetworkDerivedValues }[],
		// Reads of the current network, and how many there were when the last write landed.
		networkReads: 0,
		networkReadsAtWrite: 0,
	};
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: ["carrier"],
		}),
		getGetNetworkMockHandler(async ({ request, params }) => {
			if (params.name === "other") await otherHold;
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null) calls.networkReads += 1;
			if (asked === null && state.networkFails)
				throw problem(
					500,
					"/problems/internal",
					"The warehouse did not answer.",
				);
			return asked === null
				? {
						...network,
						version_id: unversioned ? null : state.version,
						derived_values: state.derived,
						results_run_id: state.run,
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
		getGetNetworkDerivedValueResultsMockHandler(async ({ request }) => {
			// What the version holds when the read is asked, which a later write leaves as it was.
			const named = new URL(request.url).searchParams.get("version");
			const asked =
				named === null || named === state.version
					? { version: state.version, derived: state.derived }
					: // An earlier version the test does not name holds what the network read says.
						{ version: named, derived: snapshots.get(named) ?? [WIND_SHARE] };
			await savedHold;
			const refusal = refuseSaved?.();
			if (refusal !== undefined) throw refusal;
			if (state.savedFails)
				throw problem(
					500,
					"/problems/internal",
					"The warehouse did not answer.",
				);
			return {
				version_id: asked.version,
				authoring_run_id: "run-1",
				timesteps: [],
				derived_values: asked.derived.map((each) => ({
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
			};
		}),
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
			const refusal = refuseCheck?.(calls.checks.length - 1);
			if (refusal !== undefined) throw refusal;
			const last = body.derived_values.length - 1;
			return {
				derived_values: body.derived_values.map(({ name }, at) => ({
					name,
					problems: at === last ? state.check : (state.held[name] ?? []),
				})),
			};
		}),
		getCalculateRunDerivedValuesMockHandler(async ({ params, request }) => {
			const body = (await request.json()) as NetworkDerivedValues;
			calls.previews.push({ run: String(params.id), body });
			const answered = calculate?.(
				body.derived_values[0]?.expression ?? "",
				calls.previews.length - 1,
			);
			if (answered instanceof Response) throw answered;
			const {
				measures_computing = [],
				...outcome
			}: Outcome & { measures_computing?: string[] } = answered ?? preview;
			return {
				version_id: "v7",
				authoring_run_id: "run-1",
				timesteps: [],
				derived_values: body.derived_values.map((each) => ({
					name: each.name,
					expression: each.expression,
					unit: each.unit ?? "",
					description: each.description ?? "",
					...outcome,
				})),
				measures_computing,
				measures_unavailable: [],
				is_live: live,
			};
		}),
		getWriteNetworkDerivedValuesMockHandler(async ({ request }) => {
			const body = (await request.json()) as NetworkDerivedValues;
			calls.writes.push({ ifMatch: request.headers.get("If-Match"), body });
			await writeHold;
			await writeHolds[calls.writes.length - 1];
			const refusal = refuseWrite?.();
			if (refusal !== undefined) throw refusal;
			snapshots.set(state.version, state.derived);
			state.version = "v8";
			state.derived = body.derived_values;
			snapshots.set("v8", body.derived_values);
			calls.networkReadsAtWrite = calls.networkReads;
			return version(8);
		}),
	);
	return { calls, state };
}

afterEach(() => {
	vi.useRealTimers();
});

const card = () => screen.findByRole("region", { name: "Statistics" });
const panel = () =>
	screen.findByRole("dialog", { name: "Add custom statistic" });
const builtInRows = () =>
	gridText(screen.getByRole("grid", { name: "Built-in statistics" }));

async function openOverview(location = NETWORK) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	return rendered;
}

async function openTab(location = `${NETWORK}/statistics`, browser = false) {
	const rendered = await renderWithRouter({
		initialLocation: location,
		browser,
	});
	await screen.findByRole("heading", { level: 1, name: "Statistics" });
	return rendered;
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

const valueBox = (dialog: HTMLElement) =>
	within(within(dialog).getByRole("region", { name: "Value" }));

const closed = () =>
	waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Add custom statistic" }),
		).toBeNull(),
	);

const cardAdd = async () =>
	within(await card()).getByRole("button", { name: "Add custom statistic" });

const tabAdd = () =>
	within(screen.getByRole("region", { name: "Custom statistics" })).getByRole(
		"button",
		{ name: "Add custom statistic" },
	);

function deferred() {
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	return { held, release };
}

function capabilities({ history = true, runValues = true } = {}) {
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: history
				? { is_available: true, reason: "configured", detail: "" }
				: {
						is_available: false,
						reason: "configured",
						detail:
							"This storage keeps only the current version of each network.",
					},
			run_measures: runValues
				? { is_available: true, reason: "configured", detail: "" }
				: {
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
}

const noRunValues = () => capabilities({ runValues: false });

// A Safari click leaves the focus where it was, so the drawer cannot take its trigger
// from the focus: the Export CSV button holds it here instead.
async function addFromCardUnfocused() {
	const body = within(await card());
	const elsewhere = await body.findByRole("button", { name: "Export CSV" });
	await waitFor(() => expect(elsewhere).toBeEnabled());
	act(() => elsewhere.focus());
	fireEvent.click(body.getByRole("button", { name: "Add custom statistic" }));
	return panel();
}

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
	// The section is drawn again for the new version, so each try finds it afresh.
	await waitFor(() =>
		expect(
			within(
				screen.getByRole("region", { name: "Custom statistics" }),
			).getByRole("article", { name: "Solar output" }),
		).toHaveTextContent("1,250"),
	);
	await waitFor(() => expect(builtInRows()).toHaveLength(2));
});

test("on a warehouse that keeps no versions, a saved statistic shows its value on the card", async () => {
	// Arrange
	const { calls } = setUp({ unversioned: true });
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	expect(
		within(dialog).getByText("Saves the network; the solve's results are kept"),
	).toBeVisible();

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]?.ifMatch).toBeNull();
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
	const { calls, state } = setUp({ solved: false });
	const { queryClient } = await openTab();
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
	const article = await within(
		screen.getByRole("region", { name: "Custom statistics" }),
	).findByRole("article", { name: "Solar output" });
	expect(article).not.toHaveTextContent("1,250");
	state.run = "run-1";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	await waitFor(() =>
		expect(
			within(
				screen.getByRole("region", { name: "Custom statistics" }),
			).getByRole("article", { name: "Solar output" }),
		).toHaveTextContent("1,250"),
	);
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
	expect(value.getByRole("status")).toHaveTextContent("1,250");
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

test("a server that keeps no run values still works out an expression that reads no stored measure", async () => {
	// Arrange
	const { calls } = setUp({
		calculate: () => ({ value: figure(3), problem: null }),
	});
	noRunValues();
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await fill(dialog, { name: "Three", expression: "1 + 2" });

	// Assert
	expect(await valueBox(dialog).findByText("3")).toBeVisible();
	expect(calls.previews).toHaveLength(1);
	expect(save(dialog)).toBeEnabled();
});

test("a server that keeps no run values shows the calculation's problem for an expression that needs one, and still saves", async () => {
	// Arrange
	const { calls } = setUp({
		calculate: () => ({
			value: null,
			problem: {
				severity: "error",
				message: "supply needs run values, which this server does not keep.",
				position: null,
				end: null,
			},
		}),
	});
	noRunValues();
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await fill(dialog, SOLAR);

	// Assert
	expect(
		await valueBox(dialog).findByText(
			"supply needs run values, which this server does not keep.",
		),
	).toBeVisible();
	await userEvent.click(save(dialog));
	await waitFor(() => expect(calls.writes).toHaveLength(1));
});

test("a value read while its measure is still worked out is worked out again until it is done", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { calls } = setUp({
		calculate: (_, call) =>
			call === 0
				? {
						value: { dimensions: [], rows: [] },
						problem: null,
						measures_computing: ["supply"],
					}
				: { value: figure(1250), problem: null },
	});
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await fill(dialog, SOLAR);

	// Assert
	expect(
		await valueBox(dialog).findByText("Still being worked out"),
	).toBeVisible();
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
	expect(await valueBox(dialog).findByText("1,250")).toBeVisible();
	expect(calls.previews).toHaveLength(2);
});

test("a Preview that failed can be asked again", async () => {
	// Arrange
	setUp({
		live: false,
		calculate: (_, call) =>
			call === 0
				? problem(503, "/problems/storage-unavailable", "The server is busy.")
				: { value: figure(1250), problem: null },
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	const preview = () =>
		valueBox(dialog).getByRole("button", { name: "Preview" });
	await userEvent.click(preview());
	expect(
		await valueBox(dialog).findByText("The server is busy."),
	).toBeVisible();

	// Act
	await userEvent.click(preview());

	// Assert
	expect(await valueBox(dialog).findByText("1,250")).toBeVisible();
});

test("an edit after a live value hides it until the new text checks, then works the new text out", async () => {
	// Arrange
	const { calls } = setUp({ live: true });
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await valueBox(dialog).findByText("1,250");

	// Act
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "expression" }),
		" + 1",
	);

	// Assert
	expect(valueBox(dialog).queryByText("1,250")).toBeNull();
	expect(await valueBox(dialog).findByText("1,250")).toBeVisible();
	expect(calls.previews.at(-1)?.body.derived_values[0]?.expression).toBe(
		`${SOLAR.expression} + 1`,
	);
});

test("an edit after a Preview turns Preview back on once the new text checks", async () => {
	// Arrange
	setUp({ live: false });
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	const preview = () =>
		valueBox(dialog).getByRole("button", { name: "Preview" });
	await userEvent.click(preview());
	await valueBox(dialog).findByText("1,250");
	expect(preview()).toBeDisabled();

	// Act
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "expression" }),
		" + 1",
	);

	// Assert
	expect(valueBox(dialog).queryByText("1,250")).toBeNull();
	await waitFor(() => expect(preview()).toBeEnabled());
});

test("until the saved values say whether the network is small enough, the panel neither works a value out nor offers Preview", async () => {
	// Arrange
	const saved = deferred();
	const { calls } = setUp({ live: true, savedHold: saved.held });
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	const before = {
		preview: valueBox(dialog).queryByRole("button", { name: "Preview" }),
		live: valueBox(dialog).queryByText("Updates as you type"),
		previews: calls.previews.length,
	};
	saved.release();

	// Assert
	expect(before).toEqual({ preview: null, live: null, previews: 0 });
	expect(
		await valueBox(dialog).findByText("Updates as you type"),
	).toBeVisible();
	expect(await valueBox(dialog).findByText("1,250")).toBeVisible();
});

test("the fields are read only while the save is sent", async () => {
	// Arrange
	const write = deferred();
	setUp({ writeHold: write.held });
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	const at = within(dialog);
	await waitFor(() =>
		expect(at.getByRole("textbox", { name: "name" })).toBeDisabled(),
	);
	expect(at.getByRole("textbox", { name: "unit" })).toBeDisabled();
	expect(at.getByRole("textbox", { name: "description" })).toBeDisabled();
	expect(at.getByRole("textbox", { name: "expression" })).toHaveAttribute(
		"readonly",
	);
	write.release();
	await closed();
});

test("the panel opens with the name field focused", async () => {
	// Arrange
	setUp();
	await openOverview();

	// Act
	const dialog = await addFromCard();

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByRole("textbox", { name: "name" })).toHaveFocus(),
	);
});

test("Escape with input asks before discarding, and Discard returns focus to the card's Add", async () => {
	// Arrange
	setUp();
	await openOverview();
	const dialog = await addFromCardUnfocused();
	await fill(dialog, { unit: "MWh" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	const asking = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	await userEvent.click(
		within(asking).getByRole("button", { name: "Discard" }),
	);
	await closed();
	await waitFor(async () => expect(await cardAdd()).toHaveFocus());
});

test("the close button with input asks before discarding", async () => {
	// Arrange
	setUp();
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, { unit: "MWh" });

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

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
});

test("Cancel returns focus to the card's Add", async () => {
	// Arrange
	setUp();
	await openOverview();
	const dialog = await addFromCardUnfocused();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	await closed();
	await waitFor(async () => expect(await cardAdd()).toHaveFocus());
});

test("a save from the card returns focus to the card's Add", async () => {
	// Arrange
	setUp();
	await openOverview();
	const dialog = await addFromCardUnfocused();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await closed();
	await waitFor(async () => expect(await cardAdd()).toHaveFocus());
});

test("a save from the tab returns focus to the tab's Add, drawn again for the new version", async () => {
	// Arrange
	setUp();
	await openTab();
	const opener = await waitFor(tabAdd);
	const dialog = await addFromTab();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await closed();
	await waitFor(() => expect(tabAdd()).toHaveFocus());
	expect(opener.isConnected).toBe(false);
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
	state.derived = [WIND_SHARE, OTHER_TAB];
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
	expect(calls.writes[1]?.body.derived_values).toEqual([
		WIND_SHARE,
		OTHER_TAB,
		SOLAR,
	]);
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

test("a statistic the network already holds that the check refuses is named, and keeps Save off, as the save sends every one", async () => {
	// Arrange
	const { calls } = setUp({
		derived: [WIND_SHARE, BROKEN],
		held: {
			Broken: [
				{
					severity: "error",
					message: "Generator has no attribute p_nomm.",
					position: 4,
					end: 20,
				},
			],
		},
	});
	await openOverview();
	const dialog = await addFromCard();

	// Act
	await fill(dialog, { name: "Three", expression: "1 + 2" });

	// Assert
	expect(
		await within(dialog).findByText(
			"Broken holds an error: Generator has no attribute p_nomm.",
		),
	).toBeVisible();
	expect(save(dialog)).toBeDisabled();
	expect(
		calls.checks.at(-1)?.derived_values.map(({ expression }) => expression),
	).toEqual([WIND_SHARE.expression, BROKEN.expression, "1 + 2"]);
});

test("a server that keeps only the current version names no version in the footer", async () => {
	// Arrange
	setUp();
	capabilities({ history: false });
	await openOverview();

	// Act
	const dialog = await addFromCard();

	// Assert
	expect(
		await within(dialog).findByText(
			"Saves the network; the solve's results are kept",
		),
	).toBeVisible();
});

test("a Preview asked before a Reload onto another solve is not worked out for that solve until it is asked again", async () => {
	// Arrange
	let refuse = true;
	const { calls, state } = setUp({
		live: false,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	const preview = () =>
		valueBox(dialog).getByRole("button", { name: "Preview" });
	await userEvent.click(preview());
	await valueBox(dialog).findByText("1,250");
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	refuse = false;
	state.version = "v9";
	state.run = "run-2";

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	await waitFor(() => expect(preview()).toBeEnabled());
	expect(calls.previews.map(({ run }) => run)).toEqual(["run-1"]);
	await userEvent.click(preview());
	await waitFor(() =>
		expect(calls.previews.map(({ run }) => run)).toEqual(["run-1", "run-2"]),
	);
});

test("a live value that failed can be asked again", async () => {
	// Arrange
	setUp({
		live: true,
		calculate: (_, call) =>
			call === 0
				? problem(503, "/problems/storage-unavailable", "The server is busy.")
				: { value: figure(1250), problem: null },
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	expect(
		await valueBox(dialog).findByText("The server is busy."),
	).toBeVisible();

	// Act
	await userEvent.click(
		valueBox(dialog).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(await valueBox(dialog).findByText("1,250")).toBeVisible();
});

test("when the saved values cannot be read, Preview is offered and works", async () => {
	// Arrange
	const { calls } = setUp({
		live: true,
		refuseSaved: () =>
			problem(409, "/problems/results-expired", "The results expired."),
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	const preview = await valueBox(dialog).findByRole("button", {
		name: "Preview",
	});
	expect(calls.previews).toEqual([]);

	// Act
	await userEvent.click(preview);

	// Assert
	expect(await valueBox(dialog).findByText("1,250")).toBeVisible();
});

test("when a statistic the network holds keeps Save off, Reload reads the list again and checks against it", async () => {
	// Arrange
	const { calls, state } = setUp({
		derived: [WIND_SHARE, BROKEN],
		held: { Broken: [BROKEN_PROBLEM] },
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await within(dialog).findByText(
		"Broken holds an error: Generator has no attribute p_nomm.",
	);
	state.version = "v9";
	state.derived = [WIND_SHARE];

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	expect(within(dialog).queryByText(/Broken holds an error/)).toBeNull();
	await userEvent.click(save(dialog));
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]).toMatchObject({
		ifMatch: '"v9"',
		body: { derived_values: [WIND_SHARE, SOLAR] },
	});
});

test("a check that failed can be asked again", async () => {
	// Arrange
	setUp({
		refuseCheck: (call) =>
			call === 0
				? problem(503, "/problems/storage-unavailable", "The server is busy.")
				: undefined,
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	expect(
		await within(dialog).findByText("Couldn't check: The server is busy."),
	).toBeVisible();
	expect(save(dialog)).toBeDisabled();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Check again" }),
	);

	// Assert
	await waitFor(() => expect(save(dialog)).toBeEnabled());
});

test("a save whose page could not be read again says it was saved, and Reload reads it again", async () => {
	// Arrange
	const { calls, state } = setUp();
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	state.networkFails = true;

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	const toast = await screen.findByText(
		"Saved the custom statistic, but couldn't refresh the page.",
	);
	expect(toast).toBeVisible();
	expect(screen.queryByText("Custom statistic saved")).toBeNull();
	await closed();
	state.networkFails = false;
	await userEvent.click(screen.getByRole("button", { name: "Reload" }));
	await waitFor(async () =>
		expect(
			within(
				within(await card()).getByRole("list", { name: "Custom statistics" }),
			)
				.getAllByRole("listitem")
				.at(-1),
		).toHaveTextContent(`Solar output${SOLAR.expression}1,250MWh`),
	);
});

test("going back with input asks first: Keep editing stays, and Discard leaves and closes the panel", async () => {
	// Arrange
	setUp();
	const { router } = await openTab(`${NETWORK}/statistics`, true);
	await act(async () => router.navigate({ href: NETWORK }));
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	const dialog = await addFromCard();
	await fill(dialog, { unit: "MWh" });

	// Act
	await act(async () => router.history.back());

	// Assert
	const asking = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	expect(router.state.location.pathname).toBe(NETWORK);
	await userEvent.click(
		within(asking).getByRole("button", { name: "Keep editing" }),
	);
	expect(
		within(await panel()).getByRole("textbox", { name: "unit" }),
	).toHaveValue("MWh");
	// A blocked Back puts the window's history back with a step forward, which must land
	// before the next Back.
	await waitFor(() => expect(window.location.pathname).toBe(NETWORK));
	await act(async () => router.history.back());
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/statistics`),
	);
	await closed();
});

test("an open draft is behind the network once a statistic is saved", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		constraints: [
			{
				op: "update",
				type: "custom_constraints",
				name: "gas_cap",
				patch: { expression: "sum(Generator.p_nom) <= 2500" },
				before: { expression: "sum(Generator.p_nom) <= 2000" },
			},
		],
		series: {},
	});
	setUp();
	await openOverview();
	await screen.findByRole("button", {
		name: /· Draft · 1 change, open versions$/,
	});
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await closed();
	expect(
		await screen.findByRole("button", { name: /Draft behind, open versions$/ }),
	).toBeVisible();
});

test("an edit after the check passed keeps Save off until the new text is checked", async () => {
	// Arrange
	setUp();
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	await waitFor(() => expect(save(dialog)).toBeEnabled());

	// Act
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "expression" }),
		" +",
	);

	// Assert
	expect(save(dialog)).toBeDisabled();
});

test("the held statistics' errors stay listed while the edited text is checked again", async () => {
	// Arrange
	const { calls } = setUp({
		derived: [WIND_SHARE, BROKEN],
		held: { Broken: [BROKEN_PROBLEM] },
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await within(dialog).findByText(
		"Broken holds an error: Generator has no attribute p_nomm.",
	);
	const listed = within(dialog).getByRole("alert");
	const asked = calls.checks.length;

	// Act
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "expression" }),
		" + 1",
	);

	// Assert
	expect(within(dialog).getByRole("alert")).toBe(listed);
	await waitFor(() => expect(calls.checks.length).toBeGreaterThan(asked));
	await waitFor(() =>
		expect(
			within(dialog).getByRole("textbox", { name: "expression" }),
		).toHaveValue(`${SOLAR.expression} + 1`),
	);
	expect(within(dialog).getByRole("alert")).toBe(listed);
});

test("a save still being sent when Back discards the panel finishes without closing or unlocking a panel opened since", async () => {
	// Arrange
	const first = deferred();
	const second = deferred();
	const { calls } = setUp({ writeHolds: [first.held, second.held] });
	const { router } = await openTab(`${NETWORK}/statistics`, true);
	await act(async () => router.navigate({ href: NETWORK }));
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	const before = await addFromCard();
	await fill(before, SOLAR);
	await checked(before);
	await userEvent.click(save(before));
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	await act(async () => router.history.back());
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/statistics`),
	);
	await closed();
	const after = await addFromTab();
	await fill(after, { name: "Gas output", expression: "sum(Generator.p)" });
	await checked(after);
	await userEvent.click(save(after));
	await waitFor(() => expect(calls.writes).toHaveLength(2));

	// Act
	first.release();

	// Assert
	expect(await screen.findByText("Custom statistic saved")).toBeVisible();
	const open = await panel();
	expect(within(open).getByRole("textbox", { name: "name" })).toHaveValue(
		"Gas output",
	);
	expect(within(open).getByRole("textbox", { name: "name" })).toBeDisabled();
	expect(within(open).getByRole("button", { name: "Close" })).toBeDisabled();
	second.release();
	await closed();
});

test("a check that refuses the text after the network moved on offers Reload, as the check reads the newest version", async () => {
	// Arrange
	const { calls, state } = setUp({
		check: [
			{
				severity: "error",
				message: "TechNode has no attribute flow_cap_max.",
				position: 4,
				end: 22,
			},
		],
	});
	await openOverview();
	const dialog = await addFromCard();
	state.version = "v8";
	state.derived = [WIND_SHARE, OTHER_TAB];

	// Act
	await fill(dialog, SOLAR);

	// Assert
	expect(
		await within(dialog).findByText("zonal changed since you opened it."),
	).toBeVisible();
	expect(save(dialog)).toBeDisabled();
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			within(dialog).queryByText(/changed since you opened it/),
		).toBeNull(),
	);
	await waitFor(() =>
		expect(
			calls.checks.at(-1)?.derived_values.map(({ name }) => name),
		).toContain("Gas share"),
	);
});

test("the name field takes the focus once the network is read, when the panel opened before it was", async () => {
	// Arrange
	const read = deferred();
	setUp({ otherHold: read.held });
	await openOverview();
	act(() =>
		useCustomStatisticPanel
			.getState()
			.open({ project: "gb", name: "other" }, "card"),
	);
	const dialog = await panel();
	expect(within(dialog).queryByRole("textbox", { name: "name" })).toBeNull();

	// Act
	read.release();

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByRole("textbox", { name: "name" })).toHaveFocus(),
	);
});

test("on a warehouse that keeps no versions, a save whose values cannot be read again says so, and Reload reads them", async () => {
	// Arrange
	const { calls, state } = setUp({ unversioned: true });
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	state.savedFails = true;

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(
		await screen.findByText(
			"Saved the custom statistic, but couldn't refresh the page.",
		),
	).toBeVisible();
	await closed();
	state.savedFails = false;
	await userEvent.click(screen.getByRole("button", { name: "Reload" }));
	await waitFor(async () =>
		expect(
			within(
				within(await card()).getByRole("list", { name: "Custom statistics" }),
			)
				.getAllByRole("listitem")
				.at(-1),
		).toHaveTextContent(`Solar output${SOLAR.expression}1,250MWh`),
	);
});

test("on a warehouse that keeps no versions, a values read still in flight when the save lands is asked again, so the new statistic shows", async () => {
	// Arrange
	const saved = deferred();
	const { calls } = setUp({ unversioned: true, savedHold: saved.held });
	await openTab();
	const dialog = await addFromTab();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	// The refresh reads the network once it has dealt with the values read in flight.
	await waitFor(() =>
		expect(calls.networkReads).toBeGreaterThan(calls.networkReadsAtWrite),
	);
	saved.release();

	// Assert
	await closed();
	const article = await within(
		screen.getByRole("region", { name: "Custom statistics" }),
	).findByRole("article", { name: "Solar output" });
	await waitFor(() => expect(article).toHaveTextContent("1,250"));
});

test("a Preview asked before a Reload onto another version of the same solve is not worked out again until it is asked", async () => {
	// Arrange
	let refuse = true;
	const { calls, state } = setUp({
		live: false,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	const preview = () =>
		valueBox(dialog).getByRole("button", { name: "Preview" });
	await userEvent.click(preview());
	await valueBox(dialog).findByText("1,250");
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	refuse = false;
	state.version = "v9";

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	await waitFor(() => expect(preview()).toBeEnabled());
	expect(calls.previews).toHaveLength(1);
});

test("a panel with nothing typed closes when the page it opened on is left", async () => {
	// Arrange
	setUp();
	const { router } = await openOverview();
	await addFromCard();

	// Act
	await act(async () => router.navigate({ href: `${NETWORK}/versions/v6` }));

	// Assert
	await closed();
	expect(router.state.location.pathname).toBe(`${NETWORK}/versions/v6`);
});

test("on a warehouse that keeps no versions, a panel opened again checks the text afresh", async () => {
	// Arrange
	const refusal: ConstraintCheckProblem = {
		severity: "error",
		message: "Generator has no value for ramp_limit_up.",
		position: null,
		end: null,
	};
	const { state } = setUp({ unversioned: true, check: [refusal] });
	await openOverview();
	const first = await addFromCard();
	await fill(first, SOLAR);
	await within(first).findByText("Generator has no value for ramp_limit_up.");
	await userEvent.click(within(first).getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);
	await closed();
	state.check = [];

	// Act
	const again = await addFromCard();
	await fill(again, SOLAR);

	// Assert
	await waitFor(() => expect(save(again)).toBeEnabled());
	expect(
		within(again).queryByText("Generator has no value for ramp_limit_up."),
	).toBeNull();
});

test("on a warehouse that keeps no versions, Reload checks a held statistic again after another editor fixed it", async () => {
	// Arrange
	const { state } = setUp({
		unversioned: true,
		derived: [WIND_SHARE, BROKEN],
		held: { Broken: [BROKEN_PROBLEM] },
	});
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await within(dialog).findByText(
		"Broken holds an error: Generator has no attribute p_nomm.",
	);
	state.held = {};

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	expect(within(dialog).queryByText(/Broken holds an error/)).toBeNull();
});

test("a network deleted while the panel is open leaves the app usable: the next page closes the panel and says so", async () => {
	// Arrange
	setUp();
	const { router, queryClient } = await openOverview();
	await addFromCard();
	const gone = () =>
		problem(404, "/problems/network-not-found", "No network zonal.");
	server.use(
		getGetNetworkMockHandler(() => {
			throw gone();
		}),
		getListNetworkVersionsMockHandler(() => {
			throw gone();
		}),
	);
	await act(async () => queryClient.invalidateQueries());
	// The network's own page is gone too, which the shell says.
	expect(await screen.findByText("Page not found")).toBeVisible();

	// Act
	await act(async () => router.navigate({ href: "/projects" }));

	// Assert
	expect(await screen.findByText("zonal no longer exists.")).toBeVisible();
	await waitFor(() => expect(screen.queryByText("Page not found")).toBeNull());
	expect(router.state.location.pathname).toBe("/projects");
	await closed();
});
