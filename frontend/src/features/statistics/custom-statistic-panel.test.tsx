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
	getGetNetworkDerivedValueResultsQueryKey,
	getGetNetworkQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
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
import { useDeleteCustomStatistic } from "@/features/statistics/use-delete-custom-statistic";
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
	"Wind part": 42.5,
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
	// A read naming any version but the current one answers 404, as a warehouse that keeps
	// one version does.
	onlyCurrent?: boolean;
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
	// The version's derived-values read answers once the promise this returns settles.
	holdResults?: () => Promise<void> | undefined;
	// The current network's read answers once the promise this returns settles.
	holdNetwork?: () => Promise<void> | undefined;
}

type Outcome = Pick<DerivedValueResult, "value" | "problem">;

function setUp({
	solved = true,
	live = true,
	check = [],
	held = {},
	derived = [WIND_SHARE],
	refuseSaved,
	onlyCurrent = false,
	refuseCheck,
	preview = { value: figure(1250), problem: null },
	refuseWrite,
	unversioned = false,
	calculate,
	savedHold,
	writeHold,
	writeHolds = [],
	otherHold,
	holdResults,
	holdNetwork,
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
			if (asked === null) await holdNetwork?.();
			if (asked === null) calls.networkReads += 1;
			if (asked === null && state.networkFails)
				throw problem(
					500,
					"/problems/internal",
					"The warehouse did not answer.",
				);
			const named = { ...network, name: String(params.name) };
			return asked === null
				? {
						...named,
						version_id: unversioned ? null : state.version,
						derived_values: state.derived,
						results_run_id: state.run,
					}
				: { ...named, version_id: asked, derived_values: [WIND_SHARE] };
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
			if (onlyCurrent && named !== null && named !== state.version)
				throw problem(
					404,
					"/problems/version-not-found",
					"No such version of the network.",
				);
			await savedHold;
			await holdResults?.();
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

test("on a warehouse that holds one version, a save does not wait on the version it replaced, and the new statistic shows", async () => {
	// Arrange
	const { calls } = setUp({ onlyCurrent: true });
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(await screen.findByText("Custom statistic saved")).toBeVisible();
	expect(
		screen.queryByText(
			"Saved the custom statistic, but couldn't refresh the page.",
		),
	).toBeNull();
	await closed();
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

function watchForAlerts() {
	let appeared = false;
	const observer = new MutationObserver(() => {
		if (screen.queryByRole("alert") !== null) appeared = true;
	});
	observer.observe(document.body, { childList: true, subtree: true });
	return {
		appeared: () => appeared,
		stop: () => observer.disconnect(),
	};
}

test("a successful Add shows no notice that the network changed", async () => {
	// Arrange
	setUp();
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);
	const alerts = watchForAlerts();

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await closed();
	alerts.stop();
	expect(alerts.appeared()).toBe(false);
});

test("a successful Edit shows no notice that the network changed", async () => {
	// Arrange
	setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	const alerts = watchForAlerts();

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: /Edit custom statistic/ }),
		).toBeNull(),
	);
	alerts.stop();
	expect(alerts.appeared()).toBe(false);
});

test("an edit that only adds trailing space to a field leaves Save off, and leaving still asks first", async () => {
	// Arrange
	setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();

	// Act
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		" ",
	);

	// Assert
	expect(save(dialog)).toBeDisabled();
	await userEvent.keyboard("{Escape}");
	expect(
		await screen.findByRole("dialog", { name: "Discard your input?" }),
	).toBeVisible();
});

test("a save keeps the card's grouping", async () => {
	// Arrange
	setUp();
	await openOverview();
	await userEvent.click(
		within(await card()).getByRole("button", { name: "Component type" }),
	);
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await closed();
	await within(
		within(await card()).getByRole("list", { name: "Custom statistics" }),
	).findByText(SOLAR.expression);
	expect(
		within(await card()).getByRole("button", { name: "Component type" }),
	).toHaveAttribute("aria-pressed", "true");
});

test("a save keeps the tab's filters", async () => {
	// Arrange
	setUp();
	await openTab();
	await userEvent.click(
		await screen.findByRole("combobox", { name: "Carrier" }),
	);
	await userEvent.click(await screen.findByRole("option", { name: "wind" }));
	await userEvent.keyboard("{Escape}");
	const dialog = await addFromTab();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await closed();
	await within(
		screen.getByRole("region", { name: "Custom statistics" }),
	).findByRole("article", { name: "Solar output" });
	expect(screen.getByRole("combobox", { name: "Carrier" })).toHaveTextContent(
		"wind",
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

const TWO: DerivedValue[] = [WIND_SHARE, SOLAR];

const PEAK: DerivedValue = {
	name: "Peak supply",
	expression: "max(supply(Generator))",
	unit: "MW",
	description: "",
};

const editor = () =>
	screen.findByRole("dialog", { name: "Edit custom statistic" });
const cardList = async () =>
	within(
		await within(await card()).findByRole("list", {
			name: "Custom statistics",
		}),
	);
const tabSection = () =>
	within(screen.getByRole("region", { name: "Custom statistics" }));
const actions = (name: string) =>
	screen.findByRole("button", { name: `Actions for ${name}` });

async function choose(name: string, item: "Edit" | "Delete") {
	await userEvent.click(await actions(name));
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

const confirm = () =>
	screen.findByRole("dialog", { name: "Delete custom statistic Wind share?" });

test("Edit opens the panel filled in and saves the changed statistic in place with If-Match", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	await openOverview();
	await (await cardList()).findByText(WIND_SHARE.expression);

	// Act
	await choose("Wind share", "Edit");
	const dialog = await editor();

	// Assert
	const at = within(dialog);
	expect(at.getByRole("textbox", { name: "name" })).toHaveValue("Wind share");
	expect(at.getByRole("textbox", { name: "expression" })).toHaveTextContent(
		WIND_SHARE.expression,
	);
	expect(at.getByRole("textbox", { name: "unit" })).toHaveValue("%");
	await userEvent.clear(at.getByRole("textbox", { name: "unit" }));
	await userEvent.type(at.getByRole("textbox", { name: "unit" }), "pct");
	await checked(dialog);
	await userEvent.click(save(dialog));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).toBeNull(),
	);
	expect(calls.writes).toEqual([
		{
			ifMatch: '"v7"',
			body: {
				derived_values: [{ ...WIND_SHARE, unit: "pct" }, SOLAR],
				title: "Edit custom statistic Wind share",
			},
		},
	]);
	await waitFor(async () =>
		expect(
			(await cardList())
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual([
			`Wind share${WIND_SHARE.expression}42.5pct`,
			`Solar output${SOLAR.expression}1,250MWh`,
		]),
	);
});

test("renaming a statistic keeps its place in the list and titles the version with the new name", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	const name = within(dialog).getByRole("textbox", { name: "name" });

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "Wind part");
	await checked(dialog);
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]?.body).toEqual({
		derived_values: [{ ...WIND_SHARE, name: "Wind part" }, SOLAR],
		title: "Edit custom statistic Wind part",
	});
});

test("an edit leaves out its own name when it checks the name, in any case, but refuses another statistic's", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	const name = within(dialog).getByRole("textbox", { name: "name" });
	await checked(dialog);

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "WIND share");

	// Assert
	expect(within(dialog).queryByText(/already exists/)).toBeNull();
	expect(save(dialog)).toBeEnabled();
	await userEvent.clear(name);
	await userEvent.type(name, "solar OUTPUT");
	expect(
		within(dialog).getByText(
			"A custom statistic named Solar output already exists.",
		),
	).toBeVisible();
	expect(save(dialog)).toBeDisabled();
	expect(calls.writes).toEqual([]);
});

test("Cancel on an edit with nothing changed closes at once", async () => {
	// Arrange
	setUp({ derived: TWO });
	await openOverview();
	await choose("Solar output", "Edit");
	const dialog = await editor();
	await waitFor(() =>
		expect(within(dialog).getByRole("textbox", { name: "name" })).toHaveFocus(),
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).toBeNull(),
	);
	expect(
		screen.queryByRole("dialog", { name: "Discard your input?" }),
	).toBeNull();
});

test("an edit saved from the tab shows its change there", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	await openTab();
	const article = await tabSection().findByRole("article", {
		name: "Solar output",
	});
	await userEvent.click(
		within(article).getByRole("button", { name: "Actions for Solar output" }),
	);
	await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
	const dialog = await editor();

	// Act
	await userEvent.clear(within(dialog).getByRole("textbox", { name: "unit" }));
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"GWh",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]?.body.derived_values).toEqual([
		WIND_SHARE,
		{ ...SOLAR, unit: "GWh" },
	]);
	await waitFor(async () =>
		expect(
			await tabSection().findByRole("article", { name: "Solar output" }),
		).toHaveTextContent("GWh"),
	);
});

test("an edit refused because the network changed asks to reload, and the next save names the version Reload read", async () => {
	// Arrange
	let refuse = true;
	const { calls, state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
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

test("an edit whose statistic is gone once Reload reads the network says so and cannot save", async () => {
	// Arrange
	const { calls, state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [SOLAR];

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await within(dialog).findByText(
			"Wind share is no longer in this network under that name.",
		),
	).toBeVisible();
	await checked(dialog);
	expect(save(dialog)).toBeDisabled();
	expect(calls.writes).toHaveLength(1);
});

test("Delete asks first, and Cancel keeps the statistic", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await waitFor(() =>
		expect(
			within(dialog).getByRole("button", { name: "Cancel" }),
		).toHaveFocus(),
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
	expect(calls.writes).toEqual([]);
	expect(await (await cardList()).findAllByRole("listitem")).toHaveLength(2);
});

test("confirming Delete saves the list without the statistic with If-Match, removes it from the card and moves focus to Add custom statistic", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Delete");

	// Act
	await userEvent.click(
		within(await confirm()).getByRole("button", { name: "Delete" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
	expect(calls.writes).toEqual([
		{
			ifMatch: '"v7"',
			body: {
				derived_values: [SOLAR],
				title: "Delete custom statistic Wind share",
			},
		},
	]);
	await waitFor(async () =>
		expect(
			(await cardList())
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual([`Solar output${SOLAR.expression}1,250MWh`]),
	);
	await waitFor(async () =>
		expect(
			within(await card()).getByRole("button", {
				name: "Add custom statistic",
			}),
		).toHaveFocus(),
	);
});

test("a statistic deleted from the tab is gone from the tab", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	await openTab();
	const article = await tabSection().findByRole("article", {
		name: "Wind share",
	});
	await userEvent.click(
		within(article).getByRole("button", { name: "Actions for Wind share" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete" }),
	);

	// Act
	await userEvent.click(
		within(await confirm()).getByRole("button", { name: "Delete" }),
	);

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	await waitFor(() =>
		expect(
			tabSection().queryByRole("article", { name: "Wind share" }),
		).toBeNull(),
	);
	expect(
		await tabSection().findByRole("article", { name: "Solar output" }),
	).toBeVisible();
	await waitFor(() =>
		expect(
			tabSection().getByRole("button", { name: "Add custom statistic" }),
		).toHaveFocus(),
	);
});

test("a delete refused because the network changed asks to reload, and the next attempt names the version Reload read", async () => {
	// Arrange
	let refuse = true;
	const { calls, state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await within(dialog).findByText("zonal changed since you opened it."),
	).toBeVisible();
	expect(within(dialog).getByRole("button", { name: "Delete" })).toBeDisabled();
	refuse = false;
	state.version = "v9";
	state.derived = [WIND_SHARE, SOLAR, PEAK];
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			within(dialog).queryByText(/changed since you opened it/),
		).toBeNull(),
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await waitFor(() => expect(calls.writes).toHaveLength(2));
	expect(calls.writes[1]).toEqual({
		ifMatch: '"v9"',
		body: {
			derived_values: [SOLAR, PEAK],
			title: "Delete custom statistic Wind share",
		},
	});
});

test("an earlier version's card offers no actions on a statistic", async () => {
	// Arrange
	setUp({ derived: TWO });

	// Act
	await openOverview(`${NETWORK}/versions/v6`);

	// Assert
	await (await cardList()).findByText(WIND_SHARE.expression);
	expect(screen.queryByRole("button", { name: /^Actions for / })).toBeNull();
});

test("an earlier version's tab offers no actions on a statistic", async () => {
	// Arrange
	setUp({ derived: TWO });

	// Act
	await openTab(`${NETWORK}/versions/v6/statistics`);

	// Assert
	await tabSection().findByRole("article", { name: "Wind share" });
	expect(screen.queryByRole("button", { name: /^Actions for / })).toBeNull();
});

test("an edit reloaded after another change to the same statistic shows its new fields, keeps the person's own, and saves both", async () => {
	// Arrange
	let refuse = true;
	const { calls, state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	const elsewhere = 'sum(supply(Generator[carrier="diesel"]))';
	refuse = false;
	state.version = "v9";
	state.derived = [{ ...WIND_SHARE, expression: elsewhere }, SOLAR];

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await within(dialog).findByText(
			"Wind share changed in the saved network. Fields you have not edited now show its saved values.",
		),
	).toBeVisible();
	await waitFor(() =>
		expect(
			within(dialog).getByRole("textbox", { name: "expression" }),
		).toHaveTextContent(elsewhere),
	);
	expect(within(dialog).getByRole("textbox", { name: "unit" })).toHaveValue(
		"%!",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	await userEvent.click(save(dialog));
	await waitFor(() => expect(calls.writes).toHaveLength(2));
	expect(calls.writes[1]).toEqual({
		ifMatch: '"v9"',
		body: {
			derived_values: [
				{ ...WIND_SHARE, expression: elsewhere, unit: "%!" },
				SOLAR,
			],
			title: "Edit custom statistic Wind share",
		},
	});
});

test("a delete whose statistic is gone once Reload reads the network says so and cannot delete", async () => {
	// Arrange
	const { calls, state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [SOLAR];

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await within(dialog).findByText(
			"Wind share is no longer in this network under that name.",
		),
	).toBeVisible();
	expect(within(dialog).getByRole("button", { name: "Delete" })).toBeDisabled();
	expect(calls.writes).toHaveLength(1);
});

test("saving an edit returns focus to the statistic's actions, with its new name after a rename", async () => {
	// Arrange
	setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	const name = within(dialog).getByRole("textbox", { name: "name" });
	await userEvent.clear(name);
	await userEvent.type(name, "Wind part");
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(async () => expect(await actions("Wind part")).toHaveFocus());
});

test("saving an edit with the name unchanged returns focus to the statistic's actions", async () => {
	// Arrange
	setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(async () => expect(await actions("Wind share")).toHaveFocus());
});

test("Escape on the delete confirm keeps the statistic", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await waitFor(() =>
		expect(
			within(dialog).getByRole("button", { name: "Cancel" }),
		).toHaveFocus(),
	);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
	expect(calls.writes).toEqual([]);
});

test("Cancel on the tab's delete confirm after Reload focuses the statistic's current actions button", async () => {
	// Arrange
	let refuse = true;
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openTab();
	await tabSection().findByRole("article", { name: "Wind share" });
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await within(dialog).findByText("zonal changed since you opened it.");
	refuse = false;
	state.version = "v9";
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			within(dialog).queryByText(/changed since you opened it/),
		).toBeNull(),
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(async () => {
		const trigger = await actions("Wind share");
		expect(trigger).toBeInTheDocument();
		expect(trigger).toHaveFocus();
	});
});

test("Escape and Cancel are blocked while a delete is saving", async () => {
	// Arrange
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const { calls } = setUp({ derived: TWO, writeHold: gate });
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(await confirm()).toBeVisible();
	expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
	release();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
});

test("an edit discarded and opened again starts from the saved statistic", async () => {
	// Arrange
	setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).toBeNull(),
	);

	// Act
	await choose("Wind share", "Edit");

	// Assert
	expect(
		within(await editor()).getByRole("textbox", { name: "unit" }),
	).toHaveValue("%");
});

const addButton = async () =>
	within(await card()).findByRole("button", { name: "Add custom statistic" });

async function chooseByKeyboard(name: string, item: "Edit" | "Delete") {
	(await actions(name)).focus();
	await userEvent.keyboard("{Enter}");
	const target = await screen.findByRole("menuitem", { name: item });
	await waitFor(() =>
		expect(screen.getByRole("menu")).toContainElement(
			document.activeElement as HTMLElement,
		),
	);
	for (let at = 0; at < 3 && document.activeElement !== target; at++)
		await userEvent.keyboard("{ArrowDown}");
	expect(target).toHaveFocus();
	await userEvent.keyboard("{Enter}");
}

test("a delete reloaded after another tab replaced the statistic under the same name shows the new definition and needs a fresh confirm", async () => {
	// Arrange
	let refuse = true;
	const { calls, state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await within(dialog).findByText("zonal changed since you opened it.");
	refuse = false;
	state.version = "v9";
	state.derived = [
		{
			name: "Wind share",
			expression: "sum(supply(Generator))",
			unit: "MWh",
			description: "",
		},
		SOLAR,
	];

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await within(dialog).findByText(
			"Wind share changed in the saved network. Expression is now: sum(supply(Generator)). Unit is now: MWh.",
		),
	).toBeVisible();
	expect(within(dialog).queryByRole("button", { name: "Delete" })).toBeNull();
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Delete anyway" }),
	);
	await waitFor(() => expect(calls.writes).toHaveLength(2));
	expect(calls.writes[1]?.body.derived_values).toEqual([SOLAR]);
});

test("a failed results read keeps the tab's rows and their actions, and says so with Try again", async () => {
	// Arrange
	setUp({
		derived: TWO,
		refuseSaved: () =>
			problem(500, "/problems/internal", "The warehouse did not answer."),
	});

	// Act
	await openTab();

	// Assert
	const alert = await tabSection().findByRole("alert");
	expect(alert).toHaveTextContent("Couldn't read the custom statistics.");
	expect(
		within(alert).getByRole("button", { name: "Try again" }),
	).toBeVisible();
	expect(await actions("Wind share")).toBeVisible();
	expect(await actions("Solar output")).toBeVisible();
});

test("a failed results read keeps the card's rows and their actions, and says so with Try again", async () => {
	// Arrange
	setUp({
		derived: TWO,
		refuseSaved: () =>
			problem(500, "/problems/internal", "The warehouse did not answer."),
	});

	// Act
	await openOverview();

	// Assert
	const alert = await within(await card()).findByRole("alert", {
		name: "",
	});
	expect(alert).toHaveTextContent("Couldn't read the custom statistics.");
	expect(await actions("Wind share")).toBeVisible();
	expect(await actions("Solar output")).toBeVisible();
});

test("Cancel on a delete confirm whose statistic is gone once Reload reads the network returns focus to Add custom statistic", async () => {
	// Arrange
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [SOLAR];
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await within(dialog).findByText(
		"Wind share is no longer in this network under that name.",
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(async () => expect(await addButton()).toHaveFocus());
});

test("Discarding an edit whose statistic is gone once Reload reads the network returns focus to Add custom statistic", async () => {
	// Arrange
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [SOLAR];
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await within(dialog).findByText(
		"Wind share is no longer in this network under that name.",
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);

	// Assert
	await waitFor(async () => expect(await addButton()).toHaveFocus());
});

test("the tab keeps its rows and their actions while the version's values are first read", async () => {
	// Arrange
	const values = deferred();
	setUp({ derived: TWO, savedHold: values.held });

	// Act
	await openTab();

	// Assert
	expect(await actions("Wind share")).toBeVisible();
	expect(await actions("Solar output")).toBeVisible();
	expect(
		await tabSection().findByRole("status", {
			name: "Loading custom statistics",
		}),
	).toBeVisible();
	values.release();
	await waitFor(() =>
		expect(
			tabSection().getByRole("article", { name: "Wind share" }),
		).toHaveTextContent("42.5"),
	);
});

test("saving an added statistic returns focus to Add custom statistic", async () => {
	// Arrange
	setUp();
	await openOverview();
	const dialog = await addFromCard();
	await fill(dialog, SOLAR);
	await checked(dialog);

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(async () => expect(await addButton()).toHaveFocus());
});

test("Escape on the tab's delete confirm after Reload focuses the statistic's current actions button", async () => {
	// Arrange
	let refuse = true;
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openTab();
	await tabSection().findByRole("article", { name: "Wind share" });
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await within(dialog).findByText("zonal changed since you opened it.");
	refuse = false;
	state.version = "v9";
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			within(dialog).queryByText(/changed since you opened it/),
		).toBeNull(),
	);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(async () => {
		const trigger = await actions("Wind share");
		expect(trigger).toBeInTheDocument();
		expect(trigger).toHaveFocus();
	});
});

test("Discarding an edit on the tab after Reload focuses the statistic's current actions button", async () => {
	// Arrange
	let refuse = true;
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openTab();
	await tabSection().findByRole("article", { name: "Wind share" });
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	refuse = false;
	state.version = "v9";
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			within(dialog).queryByText(/changed since you opened it/),
		).toBeNull(),
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);

	// Assert
	await waitFor(async () => {
		const trigger = await actions("Wind share");
		expect(trigger).toBeInTheDocument();
		expect(trigger).toHaveFocus();
	});
});

test("Edit chosen from the keyboard moves focus into the panel, and Escape closes it", async () => {
	// Arrange
	setUp({ derived: TWO });
	await openOverview();
	await (await cardList()).findByText(WIND_SHARE.expression);

	// Act
	await chooseByKeyboard("Wind share", "Edit");

	// Assert
	const dialog = await editor();
	await waitFor(() =>
		expect(within(dialog).getByRole("textbox", { name: "name" })).toHaveFocus(),
	);
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).toBeNull(),
	);
});

test("Delete chosen from the keyboard moves focus into the confirm, and Escape closes it", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	await openOverview();
	await (await cardList()).findByText(WIND_SHARE.expression);

	// Act
	await chooseByKeyboard("Wind share", "Delete");

	// Assert
	const dialog = await confirm();
	await waitFor(() =>
		expect(
			within(dialog).getByRole("button", { name: "Cancel" }),
		).toHaveFocus(),
	);
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
	expect(calls.writes).toEqual([]);
});

test("Save stays off on an edit until something differs from the statistic, and goes off again when it is typed back", async () => {
	// Arrange
	setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await checked(dialog);
	expect(save(dialog)).toBeDisabled();
	const unit = within(dialog).getByRole("textbox", { name: "unit" });

	// Act
	await userEvent.type(unit, "!");

	// Assert
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	await userEvent.type(unit, "{Backspace}");
	await waitFor(() => expect(save(dialog)).toBeDisabled());
});

test("a later Reload that finds the statistic gone shows only that notice, not the earlier change notice", async () => {
	// Arrange
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [
		{ ...WIND_SHARE, expression: "sum(supply(Generator))" },
		SOLAR,
	];
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await within(dialog).findByText(/changed in the saved network/);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v10";
	state.derived = [SOLAR];

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	await within(dialog).findByText(
		"Wind share is no longer in this network under that name.",
	);
	expect(within(dialog).queryByText(/changed in the saved network/)).toBeNull();
});

test("a delete reloaded after only the unit changed shows that field as it is now", async () => {
	// Arrange
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [{ ...WIND_SHARE, unit: "MWh" }, SOLAR];

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await within(dialog).findByText(
			"Wind share changed in the saved network. Unit is now: MWh.",
		),
	).toBeVisible();
	expect(
		within(dialog).getByRole("button", { name: "Delete anyway" }),
	).toBeVisible();
});

test("a field the person edited that the saved statistic also changed shows the saved value, and keeps the person's own", async () => {
	// Arrange
	let refuse = true;
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			refuse
				? problem(412, "/problems/precondition-failed", "Changed.")
				: undefined,
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	refuse = false;
	state.version = "v9";
	state.derived = [{ ...WIND_SHARE, unit: "pct" }, SOLAR];

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await within(dialog).findByText("Saved unit is now: pct"),
	).toBeVisible();
	expect(within(dialog).getByRole("textbox", { name: "unit" })).toHaveValue(
		"%!",
	);
});

test("Escape while Reload is still reading a version without the statistic returns focus to Add custom statistic once it settles", async () => {
	// Arrange
	let gate: Promise<void> | undefined;
	let release = () => {};
	const { state } = setUp({
		derived: TWO,
		holdNetwork: () => gate,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [SOLAR];
	gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Act
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
	release();

	// Assert
	await waitFor(async () => expect(await addButton()).toHaveFocus());
});

test("after an edit on a warehouse that keeps no versions the card hides the old outcome until the values are read again", async () => {
	// Arrange
	let gate: Promise<void> | undefined;
	let release = () => {};
	setUp({ unversioned: true, derived: TWO, holdResults: () => gate });
	await openOverview();
	await waitFor(async () =>
		expect(
			(await cardList()).getAllByRole("listitem")[0]?.textContent,
		).toContain("42.5"),
	);
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "expression" }),
		"+0",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	// The panel holds the page inert until the values are read.
	const firstRow = () =>
		screen
			.getByRole("list", { name: "Custom statistics", hidden: true })
			.querySelectorAll("li")[0]?.textContent;

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(firstRow()).toContain("+0"));
	expect(firstRow()).not.toContain("42.5");
	release();
	await waitFor(async () =>
		expect(
			(await cardList()).getAllByRole("listitem")[0]?.textContent,
		).toContain("42.5"),
	);
});

test("after an edit on a warehouse that keeps no versions the tab hides the old outcome until the values are read again", async () => {
	// Arrange
	let gate: Promise<void> | undefined;
	let release = () => {};
	setUp({ unversioned: true, derived: TWO, holdResults: () => gate });
	await openTab();
	await waitFor(() =>
		expect(
			tabSection().getByRole("article", { name: "Wind share" }),
		).toHaveTextContent("42.5"),
	);
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "expression" }),
		"+0",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	// The panel holds the page inert until the values are read.
	const article = () =>
		screen.getByRole("article", { name: "Wind share", hidden: true });

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(article()).toHaveTextContent("+0"));
	expect(article()).not.toHaveTextContent("42.5");
	release();
	await waitFor(() =>
		expect(
			tabSection().getByRole("article", { name: "Wind share" }),
		).toHaveTextContent("42.5"),
	);
});

test("after an edit on a warehouse that keeps no versions a failed read of the values shows no outcome beside the new expression", async () => {
	// Arrange
	let failing = false;
	setUp({
		unversioned: true,
		derived: TWO,
		refuseSaved: () =>
			failing
				? problem(500, "/problems/internal", "The warehouse did not answer.")
				: undefined,
	});
	await openOverview();
	await waitFor(async () =>
		expect(
			(await cardList()).getAllByRole("listitem")[0]?.textContent,
		).toContain("42.5"),
	);
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "expression" }),
		"+0",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	failing = true;

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(async () =>
		expect(
			(await cardList()).getAllByRole("listitem")[0]?.textContent,
		).toContain("+0"),
	);
	expect(await within(await card()).findByRole("alert")).toHaveTextContent(
		"Couldn't read the custom statistics.",
	);
	expect(
		(await cardList()).getAllByRole("listitem")[0]?.textContent,
	).not.toContain("42.5");
});

test("a focus request for a statistic does not move focus to the same statistic name on another network", async () => {
	// Arrange
	setUp({ derived: TWO });
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	await choose("Wind share", "Delete");
	await userEvent.click(
		within(await confirm()).getByRole("button", { name: "Cancel" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);

	// Act
	await router.navigate({
		to: "/projects/$project/networks/$name",
		params: { project: "gb", name: "other" },
	});
	await screen.findByRole("heading", { level: 1, name: "other" });

	// Assert
	const trigger = await actions("Wind share");
	await new Promise((resolve) => setTimeout(resolve, 300));
	expect(trigger).not.toHaveFocus();
});

const MULTILINE: DerivedValue = { ...WIND_SHARE, name: "Wind\nshare" };
const multilineActions = () =>
	screen.findByRole("button", { name: /^Actions for Wind\s+share$/ });

test("a statistic whose saved name holds a line break edits with a one-line version title", async () => {
	// Arrange
	const { calls } = setUp({ derived: [MULTILINE, SOLAR] });
	await openOverview();
	await userEvent.click(await multilineActions());
	await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]?.body.title).toBe("Edit custom statistic Wind share");
});

test("a statistic whose saved name holds a line break deletes with a one-line version title", async () => {
	// Arrange
	const { calls } = setUp({ derived: [MULTILINE, SOLAR] });
	await openOverview();
	await userEvent.click(await multilineActions());
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: /^Delete custom statistic Wind\s+share\?$/,
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]?.body.title).toBe(
		"Delete custom statistic Wind share",
	);
});

test("an edit saved while the first read of the values is still going gets a fresh read that follows it", async () => {
	// Arrange
	const first = deferred();
	const second = deferred();
	let reads = 0;
	setUp({
		unversioned: true,
		derived: TWO,
		holdResults: () => (++reads === 1 ? first.held : second.held),
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "expression" }),
		"+0",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	const firstRow = () =>
		screen
			.getByRole("list", { name: "Custom statistics", hidden: true })
			.querySelectorAll("li")[0]?.textContent;

	try {
		// Act
		await userEvent.click(save(dialog));
		// The refresh asks for its own read; only then does the first answer come.
		await waitFor(() => expect(reads).toBeGreaterThan(1));
		first.release();

		// Assert
		await waitFor(() => expect(firstRow()).toContain("+0"));
		expect(firstRow()).not.toContain("42.5");
		second.release();
		await waitFor(async () =>
			expect(
				(await cardList()).getAllByRole("listitem")[0]?.textContent,
			).toContain("42.5"),
		);
	} finally {
		// A failed assertion must not leave the held reads, and the save behind them, hanging.
		first.release();
		second.release();
	}
});

async function reloadWithUnitClash(refuseAgain: boolean) {
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [{ ...WIND_SHARE, unit: "pct" }, SOLAR];
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await within(dialog).findByText("Saved unit is now: pct");
	if (refuseAgain) {
		await waitFor(() => expect(save(dialog)).toBeEnabled());
		await userEvent.click(save(dialog));
		await within(dialog).findByText("zonal changed since you opened it.");
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Reload" }),
		);
		await waitFor(() =>
			expect(
				within(dialog).queryByText("zonal changed since you opened it."),
			).toBeNull(),
		);
	}
	return dialog;
}

test("a second Reload keeps a field clash the person has not resolved", async () => {
	// Arrange
	const dialog = await reloadWithUnitClash(true);

	// Assert
	expect(within(dialog).getByText("Saved unit is now: pct")).toBeVisible();
});

test("a field clash notice goes once the person types the saved value", async () => {
	// Arrange
	const dialog = await reloadWithUnitClash(false);
	const unit = within(dialog).getByRole("textbox", { name: "unit" });

	// Act
	await userEvent.clear(unit);
	await userEvent.type(unit, "pct");

	// Assert
	expect(within(dialog).queryByText("Saved unit is now: pct")).toBeNull();
});

test("Tabbing away after closing during a slow Reload keeps the settled Reload from pulling focus back", async () => {
	// Arrange
	let gate: Promise<void> | undefined;
	let release = () => {};
	const { state } = setUp({
		derived: TWO,
		holdNetwork: () => gate,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [SOLAR];
	gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);

	// Act
	await userEvent.keyboard("{Tab}");
	release();

	// Assert
	await waitFor(async () =>
		expect((await cardList()).getAllByRole("listitem")).toHaveLength(1),
	);
	await new Promise((resolve) => setTimeout(resolve, 300));
	expect(await addButton()).not.toHaveFocus();
});

test("Discarding an edit while Reload is still reading a version without the statistic returns focus to Add custom statistic once it settles", async () => {
	// Arrange
	let gate: Promise<void> | undefined;
	let release = () => {};
	const { state } = setUp({
		derived: TWO,
		holdNetwork: () => gate,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [SOLAR];
	gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).toBeNull(),
	);
	release();

	// Assert
	await waitFor(async () => expect(await addButton()).toHaveFocus());
});

test("an edit whose page could not be read again says it was saved, and closes", async () => {
	// Arrange
	const { calls, state } = setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	state.networkFails = true;

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(
		await screen.findByText(
			"Saved the custom statistic, but couldn't refresh the page.",
		),
	).toBeVisible();
	expect(screen.queryByText("Custom statistic saved")).toBeNull();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).toBeNull(),
	);
});

test("a delete whose page could not be read again says it was saved, and closes", async () => {
	// Arrange
	const { calls, state } = setUp({ derived: TWO });
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	state.networkFails = true;

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(
		await screen.findByText(
			"Saved the custom statistic, but couldn't refresh the page.",
		),
	).toBeVisible();
	expect(screen.queryByText("Custom statistic deleted")).toBeNull();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
});

test("an edit of a statistic that holds an error is checked with its repaired text and not the old one, so fixing it can save", async () => {
	// Arrange
	setUp({
		derived: [WIND_SHARE, BROKEN],
		held: { Broken: [BROKEN_PROBLEM] },
	});
	const sent: NetworkDerivedValues[] = [];
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const body = (await request.json()) as NetworkDerivedValues;
			sent.push(body);
			return {
				derived_values: body.derived_values.map(({ name, expression }) => ({
					name,
					problems: expression.includes("p_nomm") ? [BROKEN_PROBLEM] : [],
				})),
			};
		}),
	);
	await openOverview();
	await choose("Broken", "Edit");
	const dialog = await editor();
	const expression = within(dialog).getByRole("textbox", {
		name: "expression",
	});

	// Act
	await userEvent.clear(expression);
	await userEvent.type(expression, "sum(Generator.p_nom)");

	// Assert
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	expect(within(dialog).queryByRole("alert")).toBeNull();
	const last = sent.at(-1)?.derived_values ?? [];
	expect(last.map(({ expression: text }) => text)).toEqual([
		WIND_SHARE.expression,
		"sum(Generator.p_nom)",
	]);
});

test("an edit is blocked while another statistic holds an error", async () => {
	// Arrange
	setUp({
		derived: [WIND_SHARE, BROKEN],
		held: { Broken: [BROKEN_PROBLEM] },
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();

	// Act
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);

	// Assert
	expect(
		await within(dialog).findByText(
			"Broken holds an error: Generator has no attribute p_nomm.",
		),
	).toBeVisible();
	expect(save(dialog)).toBeDisabled();
});

test("on a warehouse that keeps no versions, an edit whose values cannot be read again says it was saved, and closes", async () => {
	// Arrange
	const { calls, state } = setUp({ unversioned: true, derived: TWO });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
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
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).toBeNull(),
	);
});

test("on a warehouse that keeps no versions, a delete whose values cannot be read again says it was saved, and closes", async () => {
	// Arrange
	const { calls, state } = setUp({ unversioned: true, derived: TWO });
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	state.savedFails = true;

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(
		await screen.findByText(
			"Saved the custom statistic, but couldn't refresh the page.",
		),
	).toBeVisible();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
});

test("a delete that ends after its confirm was replaced leaves the newer confirm open", async () => {
	// Arrange
	const hold = deferred();
	setUp({ derived: TWO, writeHold: hold.held });
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await act(async () =>
		useDeleteCustomStatistic.getState().open({
			project: "gb",
			name: "zonal",
			statistic: "Solar output",
			path: NETWORK,
		}),
	);
	await screen.findByRole("dialog", {
		name: "Delete custom statistic Solar output?",
	});

	// Act
	hold.release();

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("Custom statistic deleted")).not.toBeNull(),
	);
	expect(
		screen.getByRole("dialog", {
			name: "Delete custom statistic Solar output?",
		}),
	).toBeVisible();
});

test("a network deleted while the delete confirm is open closes it and says so", async () => {
	// Arrange
	setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await within(dialog).findByText("zonal changed since you opened it.");
	// Only Reload's read finds it gone; the page behind keeps its own.
	server.use(
		getGetNetworkMockHandler(
			() => {
				throw problem(404, "/problems/network-not-found", "No network zonal.");
			},
			{ once: true },
		),
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	expect(await screen.findByText("zonal no longer exists.")).toBeVisible();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
});

test("browser Back from the page a delete confirm opened on dismisses it without deleting", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	const { router } = await openTab(`${NETWORK}/statistics`, true);
	await act(async () => router.navigate({ href: NETWORK }));
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	await choose("Wind share", "Delete");
	await confirm();

	// Act
	await act(async () => router.history.back());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/statistics`),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", {
				name: "Delete custom statistic Wind share?",
			}),
		).toBeNull(),
	);
	expect(calls.writes).toEqual([]);
});

test("an edit of the unit alone saves the untouched fields as they were stored", async () => {
	// Arrange
	const stored = { ...WIND_SHARE, description: "  Model notes" };
	const { calls } = setUp({ derived: [stored, SOLAR] });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]?.body.derived_values[0]).toEqual({
		...stored,
		unit: "%!",
	});
});

test("a clash notice stays when a later Reload reads the value the panel opened with", async () => {
	// Arrange
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [{ ...WIND_SHARE, unit: "pct" }, SOLAR];
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await within(dialog).findByText("Saved unit is now: pct");
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v10";
	state.derived = [WIND_SHARE, SOLAR];

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	expect(await within(dialog).findByText("Saved unit is now: %")).toBeVisible();
});

test("a refetch that says the network is not solved leaves no outcome on the tab", async () => {
	// Arrange
	let unsolved = false;
	setUp({
		derived: TWO,
		refuseSaved: () =>
			unsolved
				? problem(409, "/problems/network-not-solved", "Not solved.")
				: undefined,
	});
	const { queryClient } = await openTab();
	await waitFor(() =>
		expect(
			tabSection().getByRole("article", { name: "Wind share" }),
		).toHaveTextContent("42.5"),
	);
	unsolved = true;

	// Act
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkDerivedValueResultsQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	expect(
		await tabSection().findByText("Solve the network to see its value."),
	).toBeVisible();
	expect(
		tabSection().getByRole("article", { name: "Wind share" }),
	).not.toHaveTextContent("42.5");
});

test("a refetch that says the network is not solved leaves no outcome on the card", async () => {
	// Arrange
	let unsolved = false;
	setUp({
		derived: TWO,
		refuseSaved: () =>
			unsolved
				? problem(409, "/problems/network-not-solved", "Not solved.")
				: undefined,
	});
	const { queryClient } = await openOverview();
	await waitFor(async () =>
		expect(
			(await cardList()).getAllByRole("listitem")[0]?.textContent,
		).toContain("42.5"),
	);
	unsolved = true;

	// Act
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkDerivedValueResultsQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	expect(
		await within(await card()).findByText(
			"Solve the network to see its value.",
		),
	).toBeVisible();
	expect(
		(await cardList()).getAllByRole("listitem")[0]?.textContent,
	).not.toContain("42.5");
});

test("once Reload has found the statistic missing, a statistic of that name read later stays blocked", async () => {
	// Arrange
	const { state } = setUp({
		derived: TWO,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	const { queryClient } = await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(dialog);
	await userEvent.click(save(dialog));
	await within(dialog).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [SOLAR];
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await within(dialog).findByText(
		"Wind share is no longer in this network under that name.",
	);
	// Someone creates another statistic under the name.
	state.version = "v10";
	state.derived = [{ ...WIND_SHARE, unit: "pct" }, SOLAR];
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Act
	await userEvent.click(
		await within(dialog).findByRole("button", { name: "Reload" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(dialog).queryByText("zonal changed since you opened it."),
		).toBeNull(),
	);
	expect(
		within(dialog).getByText(
			"Wind share is no longer in this network under that name.",
		),
	).toBeVisible();
	await checked(dialog);
	expect(save(dialog)).toBeDisabled();
});

test("a Reload from an editor that was closed does not send the next editor's close to Add custom statistic", async () => {
	// Arrange
	let gate: Promise<void> | undefined;
	let release = () => {};
	const { calls, state } = setUp({
		derived: TWO,
		holdNetwork: () => gate,
		refuseWrite: () =>
			problem(412, "/problems/precondition-failed", "Changed."),
	});
	await openOverview();
	await choose("Wind share", "Edit");
	const first = await editor();
	await userEvent.type(
		within(first).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await checked(first);
	await userEvent.click(save(first));
	await within(first).findByText("zonal changed since you opened it.");
	state.version = "v9";
	state.derived = [SOLAR];
	gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await userEvent.click(within(first).getByRole("button", { name: "Reload" }));
	await userEvent.click(within(first).getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).toBeNull(),
	);
	await choose("Solar output", "Edit");
	const second = await editor();
	await waitFor(() =>
		expect(within(second).getByRole("textbox", { name: "name" })).toHaveFocus(),
	);

	// Act
	const readsBefore = calls.networkReads;
	release();
	await waitFor(() => expect(calls.networkReads).toBeGreaterThan(readsBefore));
	await userEvent.click(within(second).getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Edit custom statistic" }),
		).toBeNull(),
	);
	await waitFor(async () =>
		expect(await actions("Solar output")).toHaveFocus(),
	);
});

test("editing stored whitespace away is a change: Save is on and the text is written as typed", async () => {
	// Arrange
	const stored = { ...WIND_SHARE, description: "  Model notes" };
	const { calls } = setUp({ derived: [stored, SOLAR] });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	const description = within(dialog).getByRole("textbox", {
		name: "description",
	});
	await userEvent.clear(description);
	await userEvent.type(description, "Model notes");

	// Act
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]?.body.derived_values[0]).toEqual({
		...stored,
		description: "Model notes",
	});
});

test("an earlier version's tab shows no statistic while its values are first read", async () => {
	// Arrange
	const values = deferred();
	setUp({ derived: TWO, savedHold: values.held });

	// Act
	await openTab(`${NETWORK}/versions/v6/statistics`);

	// Assert
	expect(
		await tabSection().findByRole("status", {
			name: "Loading custom statistics",
		}),
	).toBeVisible();
	expect(tabSection().queryByRole("article")).toBeNull();
	values.release();
	await tabSection().findByRole("article", { name: "Wind share" });
});

async function backToTabAndForwardToCard() {
	const { router } = await openTab(`${NETWORK}/statistics`, true);
	await act(async () => router.navigate({ href: NETWORK }));
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	return router;
}

async function backAndForward(
	router: Awaited<ReturnType<typeof openTab>>["router"],
) {
	await act(async () => router.history.back());
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/statistics`),
	);
	await act(async () => router.navigate({ href: NETWORK }));
	await screen.findByRole("heading", { level: 1, name: "zonal" });
}

test("a delete still sending when Back closed its confirm leaves the next confirm free to dismiss", async () => {
	// Arrange
	const hold = deferred();
	const { calls } = setUp({ derived: TWO, writeHold: hold.held });
	const router = await backToTabAndForwardToCard();
	await choose("Wind share", "Delete");
	await userEvent.click(
		within(await confirm()).getByRole("button", { name: "Delete" }),
	);
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	await backAndForward(router);
	await choose("Solar output", "Delete");
	await screen.findByRole("dialog", {
		name: "Delete custom statistic Solar output?",
	});

	try {
		// Act
		await userEvent.keyboard("{Escape}");

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", {
					name: "Delete custom statistic Solar output?",
				}),
			).toBeNull(),
		);
	} finally {
		hold.release();
	}
});

test("an older delete finishing does not unlock a newer one that is still sending", async () => {
	// Arrange
	const older = deferred();
	const newer = deferred();
	const { calls } = setUp({
		derived: TWO,
		writeHolds: [older.held, newer.held],
	});
	const router = await backToTabAndForwardToCard();
	await choose("Wind share", "Delete");
	await userEvent.click(
		within(await confirm()).getByRole("button", { name: "Delete" }),
	);
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	await backAndForward(router);
	await choose("Solar output", "Delete");
	const dialog = await screen.findByRole("dialog", {
		name: "Delete custom statistic Solar output?",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	await waitFor(() => expect(calls.writes).toHaveLength(2));

	try {
		// Act
		older.release();
		await screen.findByText("Custom statistic deleted");
		await userEvent.keyboard("{Escape}");
		// A dismissal takes a moment to unmount.
		await new Promise((resolve) => setTimeout(resolve, 300));

		// Assert
		expect(
			screen.getByRole("dialog", {
				name: "Delete custom statistic Solar output?",
			}),
		).toBeVisible();
	} finally {
		older.release();
		newer.release();
	}
});

test("a delete that finishes after navigation closed its confirm does not send the next confirm's close to Add custom statistic", async () => {
	// Arrange
	const hold = deferred();
	const { calls } = setUp({ derived: TWO, writeHold: hold.held });
	const router = await backToTabAndForwardToCard();
	await choose("Wind share", "Delete");
	await userEvent.click(
		within(await confirm()).getByRole("button", { name: "Delete" }),
	);
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	await backAndForward(router);
	hold.release();
	await screen.findByText("Custom statistic deleted");
	await within(await card()).findByText("4,000");
	await choose("Solar output", "Delete");
	await screen.findByRole("dialog", {
		name: "Delete custom statistic Solar output?",
	});

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(async () =>
		expect(await actions("Solar output")).toHaveFocus(),
	);
});

test("on a server that keeps no history but numbers its versions, an edit names the version it read and says it saves the network", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	capabilities({ history: false });
	await openOverview();
	await choose("Wind share", "Edit");
	const dialog = await editor();
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "unit" }),
		"!",
	);
	await waitFor(() => expect(save(dialog)).toBeEnabled());
	expect(await within(dialog).findByText(/^Saves the network/)).toBeVisible();

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]?.ifMatch).toBe('"v7"');
	await waitFor(async () =>
		expect(
			(await cardList()).getAllByRole("listitem")[0]?.textContent,
		).toContain("%!"),
	);
});

test("on a server that keeps no history but numbers its versions, a delete names the version it read", async () => {
	// Arrange
	const { calls } = setUp({ derived: TWO });
	capabilities({ history: false });
	await openOverview();
	await choose("Wind share", "Delete");
	const dialog = await confirm();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(calls.writes).toHaveLength(1));
	expect(calls.writes[0]?.ifMatch).toBe('"v7"');
	await waitFor(async () =>
		expect(await (await cardList()).findAllByRole("listitem")).toHaveLength(1),
	);
});
