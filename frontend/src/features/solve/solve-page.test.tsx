import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getEditComponentsWithJsonMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	Run,
	RunCreate,
	RunMethod,
	SolveOption,
	SolveOptionGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkMethodsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListNetworkMethodsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handoverRefusal } from "@/features/drafts/draft-lock";
import { DRAFT_STORE, draftAccess, draftKey } from "@/features/drafts/store";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { frameworkMethodsQueryOptions } from "@/features/runs/utils";
import { storeInIndexedDb } from "@/test/indexed-db";
import { takeOverElsewhere } from "@/test/other-tabs";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { anotherTab, holdElsewhere } from "@/test/web-locks";

const SOLVE = "/projects/gb/networks/zonal/solve";
const HIGHS: SolveOptionGroup = { slug: "highs", label: "HiGHS" };
const PYPSA: SolveOptionGroup = { slug: "pypsa", label: "PyPSA" };
const CALLIOPE: SolveOptionGroup = { slug: "calliope", label: "Calliope" };
const WITH_HIGHS = [{ option: "solver", values: ["highs"] }];

function option(
	name: string,
	label: string,
	value_type: SolveOption["value_type"],
	group: SolveOptionGroup,
	extra: Partial<SolveOption> = {},
): SolveOption {
	return {
		name,
		label,
		value_type,
		default: null,
		group,
		writes_inputs: false,
		...extra,
	};
}

function method(name: string, label: string, options: SolveOption[]) {
	return {
		name,
		label,
		description: `${label} the network.`,
		preconditions: [],
		writes: "results",
		has_objective: true,
		is_offered: true,
		options,
	} as RunMethod;
}

const PYPSA_METHODS = [
	method("optimize", "Optimise", [
		option("solver", "Solver", "string", PYPSA, {
			default: "highs",
			allowed_values: [
				{ value: "highs", label: "HiGHS" },
				{ value: "gurobi", label: "Gurobi" },
			],
		}),
		option("algorithm", "Algorithm", "string", HIGHS, {
			allowed_values: [
				{ value: "simplex", label: "Simplex" },
				{ value: "ipm", label: "Interior point (ipm)" },
			],
			applies_when: WITH_HIGHS,
		}),
		option("threads", "Threads", "integer", HIGHS, {
			minimum: 1,
			applies_when: WITH_HIGHS,
		}),
		option(
			"include_objective_constant",
			"Keep the objective constant out of the solver's objective",
			"boolean",
			PYPSA,
			{
				default: true,
			},
		),
	]),
	method("pf", "Power flow", [
		option("x_tol", "Tolerance", "number", PYPSA, { default: 1e-6 }),
	]),
];

const CALLIOPE_METHODS = [
	method("plan", "Plan", [
		option("backend", "Backend", "string", CALLIOPE, {
			default: "pyomo",
			allowed_values: [{ value: "pyomo" }, { value: "gurobi" }],
		}),
		option("zero_threshold", "Zero threshold", "number", CALLIOPE),
		option("postprocessing_active", "Postprocessing", "boolean", CALLIOPE, {
			default: true,
		}),
	]),
	method("operate", "Operate", []),
];

let framework: string;
let versionId: string;
let allRunsReads: number;
let listed: Run[];
let sent: {
	body: RunCreate | null;
	ifMatch: string | null;
	key: string | null;
}[];

beforeEach(() => {
	framework = "PyPSA";
	versionId = "id5";
	allRunsReads = 0;
	listed = [];
	sent = [];
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				framework,
				version_id: versionId,
				results_run_id: null,
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: Number(String(params.versionId).slice(2)),
			}),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetCapabilitiesMockHandler(),
		getListRunsMockHandler(({ request }) => {
			const network = new URL(request.url).searchParams.get("network");
			if (new URL(request.url).searchParams.get("limit") === "200")
				allRunsReads += 1;
			const items = listed.filter((run) => run.network?.name === network);
			return { items, total: items.length, limit: 1, offset: 0 };
		}),
		getListFrameworkMethodsMockHandler(({ params }) => ({
			items: params.framework === "Calliope" ? CALLIOPE_METHODS : PYPSA_METHODS,
		})),
		getListNetworkMethodsMockHandler(() => ({
			version_id: versionId,
			items: [...PYPSA_METHODS, ...CALLIOPE_METHODS].map(({ name }) => ({
				name,
				is_available: true,
				reason: null,
				detail: "This method can run on this version.",
				warnings: [],
			})),
		})),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

function runOn(
	id: string,
	status: Run["status"],
	on: string,
	extra: Partial<Run> = {},
) {
	return getGetRunResponseMock({
		id,
		status,
		method: "optimize",
		solve_params: {},
		output_version_id: null,
		...extra,
		network: { project: "gb", name: "zonal", version_id: on },
	}) as Run;
}

function runsAnswer(...answers: (() => Response)[]) {
	server.use(
		http.post(
			"*/projects/:project/networks/:name/runs",
			async ({ request }) => {
				const text = await request.text();
				sent.push({
					body: text === "" ? null : (JSON.parse(text) as RunCreate),
					ifMatch: request.headers.get("If-Match"),
					key: request.headers.get("Idempotency-Key"),
				});
				const answer = answers[Math.min(sent.length, answers.length) - 1];
				return (answer as () => Response)();
			},
		),
	);
}

function queued() {
	const run = runOn("r1", "queued", versionId);
	listed = [run];
	return HttpResponse.json(run, { status: 202 });
}

async function openPage() {
	const rendered = await renderWithRouter({ initialLocation: SOLVE });
	const panel = within(await screen.findByRole("region", { name: "Solver" }));
	await panel.findByRole("combobox", { name: "Method" });
	return { ...rendered, panel };
}

const runCard = () => within(screen.getByRole("region", { name: "Run" }));

const runRegion = () => screen.getByRole("region", { name: "Run" });

async function pick(
	panel: ReturnType<typeof within>,
	field: string,
	value: string,
) {
	await userEvent.click(panel.getByRole("combobox", { name: field }));
	await userEvent.click(await screen.findByRole("option", { name: value }));
}

test("the page is titled Solve and starts a run at once on the version shown, with If-Match and a key", async () => {
	// Arrange
	runsAnswer(queued);
	const { panel } = await openPage();
	expect(
		screen.getByRole("heading", { level: 1, name: "Solve" }),
	).toBeVisible();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Queued"),
	);
	expect(panel.getByRole("button", { name: "Solving…" })).toBeDisabled();
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(sent).toHaveLength(1);
	expect(sent[0]?.body).toBeNull();
	expect(sent[0]?.ifMatch).toBe('"id5"');
	expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
});

test("a reader's page cannot solve", async () => {
	// Arrange
	runsAnswer(queued);
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	const { panel } = await openPage();
	await screen.findByText("Editing in another tab");

	// Assert
	expect(panel.getByRole("button", { name: "Solve" })).toBeDisabled();
	expect(panel.getByRole("combobox", { name: "Method" })).toBeDisabled();
});

test("a reader's page cannot save and solve its draft", async () => {
	// Arrange
	storeDraft();
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	const { panel } = await openPage();
	await screen.findByText("Editing in another tab");

	// Assert
	expect(await saveAndSolveOn(panel)).toBeDisabled();
});

test("a solve whose runs read lands after another tab took the network over is not sent", async () => {
	// Arrange
	runsAnswer(queued);
	const { panel } = await openPage();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let asked = false;
	server.use(
		getListRunsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("limit") === "200") {
				asked = true;
				await answered;
			}
			return { items: [], total: 0, limit: 200, offset: 0 };
		}),
	);
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await waitFor(() => expect(asked).toBe(true));

	// Act
	await act(async () => {
		void anotherTab()
			.locks.request(
				"conductor.draft/gb/zonal",
				{ steal: true },
				() => new Promise<void>(() => {}),
			)
			.catch(() => undefined);
	});
	await screen.findByText("Editing in another tab");
	await act(async () => answer());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(sent).toEqual([]);
});

test("a solve whose runs read lands after the tab left the network is not sent", async () => {
	// Arrange
	runsAnswer(queued);
	const { panel, router } = await openPage();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let asked = false;
	server.use(
		getListRunsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("limit") === "200") {
				asked = true;
				await answered;
			}
			return { items: [], total: 0, limit: 200, offset: 0 };
		}),
	);
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await waitFor(() => expect(asked).toBe(true));

	// Act
	await act(async () => router.navigate({ to: "/" }));
	await waitFor(() => expect(draftAccess("gb", "zonal")).toBeUndefined());
	await act(async () => answer());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(sent).toEqual([]);
});

test("a solve confirmed while another tab takes the network over is not sent, and says why", async () => {
	// Arrange
	runsAnswer(queued);
	const { panel } = await openPage();
	takeOverElsewhere("gb", "zonal");
	await waitFor(() =>
		expect(handoverRefusal("gb", "zonal")).toBe(
			"Another tab is taking over editing.",
		),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await panel.findByRole("alert")).toHaveTextContent(
		"Another tab is taking over editing.",
	);
	expect(sent).toEqual([]);
});

test("the page solves the network's current version once a newer one is saved", async () => {
	// Arrange
	runsAnswer(queued);
	const { panel, queryClient } = await openPage();
	versionId = "id6";
	await act(async () => queryClient.refetchQueries());

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.ifMatch).toBe('"id6"');
});

test("a repeat of a run is refused with a line under Solve", async () => {
	// Arrange
	listed = [runOn("aaaaaaaa-0000", "succeeded", "id5")];

	// Act
	const { panel } = await openPage();

	// Assert
	const solve = panel.getByRole("button", { name: "Solve" });
	const line = await panel.findByText(
		"Run aaaaaaaa already solved v5 with these options.",
	);
	expect(solve).toBeDisabled();
	expect(solve).toHaveAccessibleDescription(line.textContent ?? "");
	expect(
		solve.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
});

test("a run started on the page that succeeds puts the repeat line under Solve without a click", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	runsAnswer(queued);
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Queued"),
	);

	// Act
	listed = [runOn("r1", "succeeded", "id5")];
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

	// Assert
	expect(
		await panel.findByText("Run r1 already solved v5 with these options."),
	).toBeVisible();
	expect(panel.getByRole("button", { name: "Solve" })).toBeDisabled();
});

test("the server's refusal of an option opens Advanced on that option's group", async () => {
	// Arrange
	runsAnswer(() =>
		HttpResponse.json(
			{
				type: "/problems/invalid-solve-params",
				title: "Refused",
				status: 422,
				detail: "Refused.",
				errors: [
					{
						location: "body.solve_params.include_objective_constant",
						message: "Not with this network.",
					},
				],
			},
			{ status: 422 },
		),
	);
	const { panel } = await openPage();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await panel.findByText("Not with this network.")).toBeVisible();
	expect(panel.getByRole("button", { name: "PyPSA" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(
		panel.getByRole("switch", {
			name: "Keep the objective constant out of the solver's objective",
		}),
	).toBeVisible();
});

test("a solve whose answer was lost, refused on retry as the network moved on, claims the run it started", async () => {
	// Arrange
	runsAnswer(
		() => {
			versionId = "id6";
			return HttpResponse.error();
		},
		() => {
			listed = [runOn("r1", "cancelled", "id5")];
			return HttpResponse.json(
				{
					type: "/problems/precondition-failed",
					title: "Precondition failed",
					status: 412,
					detail: "The network has a newer version.",
				},
				{ status: 412 },
			);
		},
	);
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	await waitFor(() =>
		expect(panel.getByRole("button", { name: "Solve" })).toBeEnabled(),
	);
	expect(panel.queryByRole("alert")).toBeNull();
	expect(runRegion()).toHaveAccessibleDescription("Cancelled");
	expect(sent[1]?.key).toBe(sent[0]?.key);
});

test("a Calliope network is offered Calliope's methods, with its backend on top and Advanced in one group", async () => {
	// Arrange
	framework = "Calliope";
	const { panel } = await openPage();

	// Act
	await userEvent.click(panel.getByRole("combobox", { name: "Method" }));
	const methods = await screen.findAllByRole("option");
	await userEvent.keyboard("{Escape}");
	await userEvent.click(panel.getByRole("button", { name: /^Advanced/ }));

	// Assert
	expect(methods.map((each) => each.textContent)).toEqual(["Plan", "Operate"]);
	expect(panel.getByRole("combobox", { name: "Backend" })).toHaveTextContent(
		"pyomo",
	);
	expect(panel.getByRole("textbox", { name: "Zero threshold" })).toBeVisible();
	expect(panel.queryByRole("button", { name: "Calliope" })).toBeNull();
});

test("the form starts from the latest run's options and keeps an edit when a newer run lands", async () => {
	// Arrange
	listed = [
		runOn("r0", "succeeded", "id4", { solve_params: { algorithm: "ipm" } }),
	];
	const { panel, queryClient } = await openPage();
	const algorithm = () => panel.getByRole("combobox", { name: "Algorithm" });
	expect(algorithm()).toHaveTextContent("Interior point (ipm)");

	// Act
	await pick(panel, "Algorithm", "Simplex");
	listed = [runOn("r2", "failed", "id5", { solve_params: { threads: 2 } })];
	await act(async () => queryClient.refetchQueries());

	// Assert
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription(/^Failed/),
	);
	expect(algorithm()).toHaveTextContent("Simplex");
});

test("the latest run's card offers View visualisations on the version it wrote once it succeeded", async () => {
	// Arrange
	listed = [runOn("r0", "succeeded", "id4", { output_version_id: "id5" })];

	// Act
	await openPage();

	// Assert
	expect(
		runCard().getByRole("link", { name: "View visualisations" }),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5/visualisation",
	);
});

test("a live run's card offers Cancel solve", async () => {
	// Arrange
	listed = [runOn("r1", "running", "id5")];
	await openPage();

	// Act
	await userEvent.click(
		runCard().getByRole("button", { name: "Cancel solve" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	).toBeVisible();
});

test("a reader's live run card cannot cancel it", async () => {
	// Arrange
	listed = [runOn("r1", "running", "id5")];
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	await openPage();
	await screen.findByText("Editing in another tab");

	// Assert
	expect(
		runCard().getByRole("button", { name: "Cancel solve" }),
	).toBeDisabled();
});

const edit = (name: string) => ({
	op: "update",
	type: "generators",
	name,
	patch: { p_nom: 2000 },
	before: { p_nom: 1600 },
});

function storeDraft(baseVersion = "id5") {
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion,
		entries: [edit("Z1 gas"), edit("Z2 wind")],
		series: {},
	});
}

function saves(written: string) {
	const batches: (string | null)[] = [];
	server.use(
		getEditComponentsWithJsonMockHandler(({ request }) => {
			batches.push(request.headers.get("If-Match"));
			versionId = written;
			return {
				version_id: written,
				components: [],
				warnings: [],
				removed: [],
			};
		}),
	);
	return batches;
}

async function saveAndSolveOn(panel: ReturnType<typeof within>) {
	return await panel.findByRole("button", { name: "Save and solve" });
}

test("with a draft open, the page's button reads Save and solve, and says the draft is saved as the next version first", async () => {
	// Arrange
	storeDraft();

	// Act
	const { panel } = await openPage();

	// Assert
	const button = await saveAndSolveOn(panel);
	const line = await panel.findByText(
		"Your 2 changes are saved as v6 first, then v6 is solved.",
	);
	expect(button).toBeEnabled();
	expect(button).toHaveAccessibleDescription(line.textContent ?? "");
	expect(panel.queryByRole("button", { name: "Solve" })).toBeNull();
});

test("with a series cell in the draft that is not a number, the page's Save and solve is off", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "id5",
		entries: [edit("Z1 gas")],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "x" } } } },
	});

	// Act
	const { panel } = await openPage();

	// Assert
	expect(await saveAndSolveOn(panel)).toBeDisabled();
});

test("the page's Save and solve shows the page's options as a summary, saves the draft, then solves the saved version with them", async () => {
	// Arrange
	storeDraft();
	const batches = saves("id6");
	runsAnswer(queued);
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: /^Advanced/ }));
	await userEvent.type(panel.getByRole("textbox", { name: "Threads" }), "4");
	await userEvent.click(await saveAndSolveOn(panel));
	const shown = await screen.findByRole("dialog", { name: "Save and solve" });
	const dialog = within(shown);
	const summary = within(dialog.getByRole("group", { name: "Solve options" }));
	expect(shown).toHaveAccessibleDescription(
		"Saves your changes as v6, then solves v6.",
	);
	expect(summary.getByText("Optimise")).toBeVisible();
	expect(summary.getByText("HiGHS")).toBeVisible();
	expect(summary.getByRole("listitem")).toHaveTextContent("threads 4");
	expect(
		summary.getByText("The options set on the Solve page. Change them there."),
	).toBeVisible();
	expect(dialog.queryByRole("combobox", { name: "Method" })).toBeNull();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(batches).toEqual(['"id5"']);
	expect(sent).toHaveLength(1);
	expect(sent[0]?.ifMatch).toBe('"id6"');
	expect(sent[0]?.body).toEqual({ solve_params: { threads: 4 } });
});

test("the Save and solve summary names the solver the server named", async () => {
	// Arrange
	storeDraft();
	saves("id6");
	runsAnswer(queued);
	const [optimise, ...others] = PYPSA_METHODS as [RunMethod, ...RunMethod[]];
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				{
					...optimise,
					options: optimise.options.map((each) =>
						each.name === "solver"
							? {
									...each,
									allowed_values: [
										{ value: "highs", label: "TZ-HiGHS" },
										{ value: "gurobi", label: "Gurobi" },
									],
								}
							: each,
					),
				},
				...others,
			],
		}),
	);
	const { panel } = await openPage();

	// Act
	await userEvent.click(await saveAndSolveOn(panel));

	// Assert
	const shown = await screen.findByRole("dialog", { name: "Save and solve" });
	const summary = within(
		within(shown).getByRole("group", { name: "Solve options" }),
	);
	expect(summary.getByText("TZ-HiGHS")).toBeVisible();
});

test("the dialog summarises and sends the request the page built, although the methods it reads have changed since", async () => {
	// Arrange
	storeDraft();
	saves("id6");
	runsAnswer(queued);
	const { panel, queryClient } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: /^Advanced/ }));
	await userEvent.type(panel.getByRole("textbox", { name: "Threads" }), "4");
	const [optimise, ...others] = PYPSA_METHODS as [RunMethod, ...RunMethod[]];
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				{
					...optimise,
					options: optimise.options.filter((each) => each.name !== "threads"),
				},
				...others,
			],
		}),
	);
	await act(async () => queryClient.refetchQueries());
	await userEvent.click(await saveAndSolveOn(panel));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	const summary = within(dialog.getByRole("group", { name: "Solve options" }));
	expect(summary.getByRole("listitem")).toHaveTextContent("threads 4");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.body).toEqual({ solve_params: { threads: 4 } });
});

function solveRefused() {
	runsAnswer(() =>
		HttpResponse.json(
			{
				type: "/problems/validation-failed",
				title: "Refused",
				status: 422,
				detail: "The solver is busy.",
			},
			{ status: 422 },
		),
	);
}

test("once the save landed and only the solve is left to try again, the dialog says it solves the saved version", async () => {
	// Arrange
	storeDraft();
	saves("id6");
	solveRefused();
	const { panel } = await openPage();
	await userEvent.click(await saveAndSolveOn(panel));
	const shown = await screen.findByRole("dialog", { name: "Save and solve" });

	// Act
	await userEvent.click(
		within(shown).getByRole("button", { name: "Save and solve" }),
	);

	// Assert
	await within(shown).findByText("The solver is busy.");
	expect(shown).toHaveAccessibleDescription("Solves v6.");
});

test("once the save landed on a version whose number skipped ahead, the dialog says it solves the version written, not the one predicted", async () => {
	// Arrange
	storeDraft();
	saves("id8");
	solveRefused();
	const { panel } = await openPage();
	await userEvent.click(await saveAndSolveOn(panel));
	const shown = await screen.findByRole("dialog", { name: "Save and solve" });
	expect(shown).toHaveAccessibleDescription(
		"Saves your changes as v6, then solves v6.",
	);

	// Act
	await userEvent.click(
		within(shown).getByRole("button", { name: "Save and solve" }),
	);

	// Assert
	await within(shown).findByText("The solver is busy.");
	await waitFor(() => expect(shown).toHaveAccessibleDescription("Solves v8."));
});

test("once a save found nothing changed and only the solve is left to try again, the dialog says it solves the version the draft was on", async () => {
	// Arrange
	storeDraft();
	saves("id5");
	solveRefused();
	const { panel } = await openPage();
	await userEvent.click(await saveAndSolveOn(panel));
	const shown = await screen.findByRole("dialog", { name: "Save and solve" });

	// Act
	await userEvent.click(
		within(shown).getByRole("button", { name: "Save and solve" }),
	);

	// Assert
	await within(shown).findByText("The solver is busy.");
	expect(shown).toHaveAccessibleDescription("Solves v5.");
});

test("a mapping option in the summary reads as its keys and values", async () => {
	// Arrange
	const [optimise, ...others] = PYPSA_METHODS as [RunMethod, ...RunMethod[]];
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				{
					...optimise,
					options: [
						...optimise.options,
						option("solver_options", "Solver options", "mapping", HIGHS, {
							applies_when: WITH_HIGHS,
						}),
					],
				},
				...others,
			],
		}),
	);
	listed = [
		runOn("r0", "succeeded", "id5", {
			solve_params: { solver_options: { presolve: "off", random_seed: 1000 } },
		}),
	];
	storeDraft();
	const { panel } = await openPage();

	// Act
	await userEvent.click(await saveAndSolveOn(panel));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	const summary = within(dialog.getByRole("group", { name: "Solve options" }));
	expect(summary.getByRole("listitem")).toHaveTextContent(
		"solver_options presolve=off, random_seed=1,000",
	);
});

test("a page that could not read the methods opens Save and solve on its full form, not on a summary of another method", async () => {
	// Arrange
	let failing = true;
	server.use(
		getListFrameworkMethodsMockHandler(() => {
			if (failing)
				throw HttpResponse.json(
					{ type: "/problems/unavailable", title: "Unavailable", status: 503 },
					{ status: 503 },
				);
			return { items: PYPSA_METHODS };
		}),
	);
	listed = [runOn("r0", "succeeded", "id5", { method: "pf" })];
	storeDraft();
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const panel = within(await screen.findByRole("region", { name: "Solver" }));
	await panel.findByText(
		"Could not read the solve options. Solve with the defaults.",
	);
	failing = false;
	await act(async () => queryClient.refetchQueries());

	// Act
	await userEvent.click(await saveAndSolveOn(panel));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	expect(
		await dialog.findByRole("combobox", { name: "Method" }),
	).toHaveTextContent("Power flow");
	expect(dialog.queryByRole("group", { name: "Solve options" })).toBeNull();
});

test("an invalid option on the page stops Save and solve before the dialog opens", async () => {
	// Arrange
	storeDraft();
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: /^Advanced/ }));
	await userEvent.type(panel.getByRole("textbox", { name: "Threads" }), "0");

	// Act
	await userEvent.click(await saveAndSolveOn(panel));

	// Assert
	expect(await panel.findByText("At least 1.")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull();
});

test("a stale draft blocks the page's Save and solve with a line saying to re-apply or discard it", async () => {
	// Arrange
	storeDraft("id4");

	// Act
	const { panel } = await openPage();

	// Assert
	const line = await panel.findByText(
		"Move your changes to the latest version, or discard them, before you solve.",
	);
	const button = await saveAndSolveOn(panel);
	expect(button).toBeDisabled();
	expect(button).toHaveAccessibleDescription(line.textContent ?? "");
	expect(panel.queryByText(/^Your 2 changes/)).toBeNull();
});

test("with a draft open, a run that already solved the current version with these options does not block Save and solve", async () => {
	// Arrange
	listed = [runOn("aaaaaaaa-0000", "succeeded", "id5")];
	storeDraft();

	// Act
	const { panel } = await openPage();

	// Assert
	await panel.findByText(/^Your 2 changes/);
	expect(await saveAndSolveOn(panel)).toBeEnabled();
	expect(panel.queryByText(/already solved/)).toBeNull();
});

test("with a draft open, a live run does not block Save and solve", async () => {
	// Arrange
	listed = [runOn("r1", "running", "id5")];
	storeDraft();

	// Act
	const { panel } = await openPage();

	// Assert
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription(/^Running/),
	);
	expect(await saveAndSolveOn(panel)).toBeEnabled();
	expect(panel.queryByRole("button", { name: "Solving…" })).toBeNull();
});

test("with a draft open, a method the current version cannot run does not block Save and solve", async () => {
	// Arrange
	server.use(
		getListNetworkMethodsMockHandler(() => ({
			version_id: versionId,
			items: [
				{
					name: "optimize",
					is_available: false,
					reason: "has_results",
					warnings: [],
					detail: "This version cannot be optimised.",
				},
			],
		})),
	);
	storeDraft();

	// Act
	const { panel } = await openPage();

	// Assert
	await panel.findByText(/^Your 2 changes/);
	expect(await saveAndSolveOn(panel)).toBeEnabled();
	expect(panel.queryByText("This version cannot be optimised.")).toBeNull();
});

const SET_POINTS =
	"This version holds dispatch set points (p_set), and an optimise keeps them.";

function holdsSetPoints() {
	server.use(
		getListNetworkMethodsMockHandler(() => ({
			version_id: versionId,
			items: PYPSA_METHODS.map(({ name }) => ({
				name,
				is_available: true,
				reason: null,
				detail: "This method can run on this version.",
				warnings:
					name === "optimize"
						? [{ type: "dispatch_fixed", detail: SET_POINTS }]
						: [],
			})),
		})),
	);
}

test("Optimise on a version holding set points warns under Method, and Solve stays live", async () => {
	// Arrange
	holdsSetPoints();

	// Act
	const { panel } = await openPage();

	// Assert
	expect(await panel.findByText(SET_POINTS)).toBeVisible();
	expect(
		panel.getByRole("combobox", { name: "Method" }),
	).toHaveAccessibleDescription(SET_POINTS);
	await waitFor(() =>
		expect(panel.getByRole("button", { name: "Solve" })).toBeEnabled(),
	);
});

test("a method the version holds no warning for shows none", async () => {
	// Arrange
	holdsSetPoints();
	const { panel } = await openPage();
	await panel.findByText(SET_POINTS);

	// Act
	await pick(panel, "Method", "Power flow");

	// Assert
	expect(panel.queryByText(SET_POINTS)).toBeNull();
});

test("a page that could not read the solve options warns of set points on the server's default method", async () => {
	// Arrange
	holdsSetPoints();
	server.use(
		http.get("*/frameworks/:framework/methods", () =>
			HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: SOLVE });
	const panel = within(await screen.findByRole("region", { name: "Solver" }));

	// Assert
	await panel.findByText(
		"Could not read the solve options. Solve with the defaults.",
	);
	expect(await panel.findByText(SET_POINTS)).toBeVisible();
});

test("with a draft open, the current version's warning is not shown, as Save and solve solves the version it saves", async () => {
	// Arrange
	holdsSetPoints();
	storeDraft();

	// Act
	const { panel } = await openPage();

	// Assert
	await panel.findByText(/^Your 2 changes/);
	expect(panel.queryByText(SET_POINTS)).toBeNull();
});

test("Solve reads the network's runs once before it posts", async () => {
	// Arrange
	let readsBeforePost = -1;
	let before = 0;
	runsAnswer(() => {
		readsBeforePost = allRunsReads - before;
		return queued();
	});
	const { panel } = await openPage();
	await waitFor(() => expect(allRunsReads).toBeGreaterThan(0));
	before = allRunsReads;

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(readsBeforePost).toBe(1);
});

test("a solve whose answer was lost is claimed, not posted again, once the form has moved to a newer version", async () => {
	// Arrange
	runsAnswer(() => {
		listed = [runOn("r1", "cancelled", "id5")];
		versionId = "id6";
		return HttpResponse.error();
	}, queued);
	const { panel, queryClient } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");
	await act(async () => queryClient.refetchQueries());

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	const solve = () => panel.getByRole("button", { name: /^Solv/ });
	await waitFor(() =>
		expect(sent.length > 1 || !solve().hasAttribute("disabled")).toBe(true),
	);
	expect(sent).toHaveLength(1);
	expect(panel.queryByRole("alert")).toBeNull();
});

test("a method the server refused on one version can be solved once a newer version allows it", async () => {
	// Arrange
	runsAnswer(() =>
		HttpResponse.json(
			{
				type: "/problems/method-not-applicable",
				title: "Not applicable",
				status: 409,
				detail: "This version holds no results.",
			},
			{ status: 409 },
		),
	);
	const { panel, queryClient } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByText("This version holds no results.");

	// Act
	versionId = "id6";
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
			exact: true,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(panel.queryByText("This version holds no results.")).toBeNull(),
	);
	expect(panel.getByRole("button", { name: "Solve" })).toBeEnabled();
});

test("another network's Solve page opens on that network's latest run, read before it is drawn", async () => {
	// Arrange
	listed = [
		runOn("r0", "succeeded", "id4", { solve_params: { algorithm: "ipm" } }),
		getGetRunResponseMock({
			id: "o1",
			status: "failed",
			method: "optimize",
			solve_params: {},
			output_version_id: null,
			network: { project: "gb", name: "other", version_id: "id5" },
		}) as Run,
	];
	const { panel, router } = await openPage();
	await pick(panel, "Algorithm", "Simplex");

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/solve",
			params: { project: "gb", name: "other" },
		}),
	);

	// Assert
	const solver = within(screen.getByRole("region", { name: "Solver" }));
	expect(solver.getByRole("combobox", { name: "Algorithm" })).toHaveTextContent(
		"Default",
	);
	expect(runRegion()).toHaveAccessibleDescription(/^Failed/);
});

test("an invalid option in the group not shown stops Solve and is shown", async () => {
	// Arrange
	runsAnswer(queued);
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: /^Advanced/ }));
	await userEvent.type(panel.getByRole("textbox", { name: "Threads" }), "0");
	await userEvent.click(panel.getByRole("button", { name: "PyPSA" }));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await panel.findByText("At least 1.")).toBeVisible();
	expect(panel.getByRole("button", { name: "HiGHS" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(sent).toHaveLength(0);
});

test("an option's error is kept while another group is shown", async () => {
	// Arrange
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: /^Advanced/ }));
	await userEvent.type(panel.getByRole("textbox", { name: "Threads" }), "0");
	await panel.findByText("At least 1.");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "PyPSA" }));
	await userEvent.click(panel.getByRole("button", { name: "HiGHS" }));

	// Assert
	expect(panel.getByText("At least 1.")).toBeVisible();
	expect(panel.getByRole("textbox", { name: "Threads" })).toBeInvalid();
});

test("a solve refused as the network gained a version says so, and names the version Solve now solves", async () => {
	// Arrange
	runsAnswer(() => {
		versionId = "id6";
		return HttpResponse.json(
			{
				type: "/problems/precondition-failed",
				title: "Precondition failed",
				status: 412,
				detail: "The network has a newer version.",
			},
			{ status: 412 },
		);
	});
	const { panel } = await openPage();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await panel.findByRole("alert")).toHaveTextContent(
		"zonal gained a version just now, so nothing was solved. Solve again to solve v6.",
	);
});

test("a solve whose answer was lost is not posted again on a newer version while the runs cannot be read", async () => {
	// Arrange
	let runsDown = false;
	runsAnswer(() => {
		versionId = "id6";
		runsDown = true;
		return HttpResponse.error();
	}, queued);
	server.use(
		http.get("*/runs", ({ request }) =>
			runsDown && new URL(request.url).searchParams.get("limit") === "200"
				? HttpResponse.json(
						{ type: "/problems/unavailable", title: "Down", status: 503 },
						{ status: 503 },
					)
				: undefined,
		),
	);
	const { panel, queryClient } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
			exact: true,
		}),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(
		await panel.findByText("Whether the solve started could not be confirmed."),
	).toBeVisible();
	expect(sent).toHaveLength(1);
});

function runsDownWhile(down: () => boolean) {
	server.use(
		http.get("*/runs", ({ request }) =>
			down() && new URL(request.url).searchParams.get("limit") === "200"
				? HttpResponse.json(
						{ type: "/problems/unavailable", title: "Down", status: 503 },
						{ status: 503 },
					)
				: undefined,
		),
	);
}

test("a lost solve whose runs could not be read before it was sent is sent again under the same key on the same version", async () => {
	// Arrange
	let runsDown = true;
	runsDownWhile(() => runsDown);
	runsAnswer(() => {
		runsDown = false;
		listed = [
			runOn("r1", "cancelled", "id5", {
				submitted_at: new Date().toISOString(),
			}),
		];
		return HttpResponse.error();
	}, queued);
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]?.ifMatch).toBe('"id5"');
	expect(sent[1]?.key).toBe(sent[0]?.key);
});

test("a lost solve whose runs could not be read before it was sent is reported once as not confirmed once the version has moved, and the next Solve goes ahead", async () => {
	// Arrange
	let runsDown = true;
	runsDownWhile(() => runsDown);
	runsAnswer(() => {
		runsDown = false;
		listed = [
			runOn("r1", "cancelled", "id5", {
				submitted_at: new Date().toISOString(),
			}),
		];
		versionId = "id6";
		return HttpResponse.error();
	}, queued);
	const { panel, queryClient } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
			exact: true,
		}),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(
		await panel.findByText("Whether the solve started could not be confirmed."),
	).toBeVisible();
	expect(sent).toHaveLength(1);
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]?.ifMatch).toBe('"id6"');
	expect(sent[1]?.key).not.toBe(sent[0]?.key);
});

test("a lost solve whose runs could not be read before it was sent does not claim an earlier run with the same options", async () => {
	// Arrange
	let runsDown = true;
	runsDownWhile(() => runsDown);
	listed = [
		runOn("r0", "cancelled", "id5", {
			submitted_at: new Date().toISOString(),
		}),
	];
	runsAnswer(() => {
		runsDown = false;
		return HttpResponse.error();
	}, queued);
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]?.key).toBe(sent[0]?.key);
});

test("a lost solve does not claim another method's run on the version it was sent to", async () => {
	// Arrange
	runsAnswer(() => {
		listed = [runOn("r9", "cancelled", "id5", { method: "pf" })];
		versionId = "id6";
		return HttpResponse.error();
	}, queued);
	const { panel, queryClient } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
			exact: true,
		}),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]?.ifMatch).toBe('"id6"');
	expect(sent[1]?.key).not.toBe(sent[0]?.key);
});

test("a retry refused as stale after a lost answer, whose runs cannot then be read, is reported once and the next Solve solves the newer version", async () => {
	// Arrange
	let runsDown = false;
	runsDownWhile(() => runsDown);
	runsAnswer(
		() => HttpResponse.error(),
		() => {
			runsDown = true;
			versionId = "id6";
			return HttpResponse.json(
				{
					type: "/problems/precondition-failed",
					title: "Precondition failed",
					status: 412,
					detail: "The network has a newer version.",
				},
				{ status: 412 },
			);
		},
		queued,
	);
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(await panel.findByRole("alert")).toHaveTextContent(
		"Whether the solve started could not be confirmed.",
	);

	// Act
	runsDown = false;
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(3));
	expect(sent[2]?.ifMatch).toBe('"id6"');
	expect(sent[2]?.key).not.toBe(sent[0]?.key);
});

test("switching method and back takes the options of the run the page opened on, not of a newer one", async () => {
	// Arrange
	listed = [
		runOn("r0", "succeeded", "id4", { solve_params: { algorithm: "ipm" } }),
	];
	const { panel, queryClient } = await openPage();
	await pick(panel, "Method", "Power flow");
	listed = [
		runOn("r2", "failed", "id5", { solve_params: { algorithm: "simplex" } }),
	];
	await act(async () => queryClient.refetchQueries());
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription(/^Failed/),
	);

	// Act
	await pick(panel, "Method", "Optimise");

	// Assert
	expect(panel.getByRole("combobox", { name: "Algorithm" })).toHaveTextContent(
		"Interior point (ipm)",
	);
});

test("a solve whose answer was lost but which the server queued shows in the card with Cancel solve", async () => {
	// Arrange
	runsAnswer(() => {
		listed = [runOn("r1", "queued", versionId)];
		return HttpResponse.error();
	});
	const { panel } = await openPage();
	await screen.findByText("No runs yet");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(
			runCard().getByRole("button", { name: "Cancel solve" }),
		).toBeVisible(),
	);
	expect(runRegion()).toHaveAccessibleDescription("Queued");
});

test("a lost solve whose run did start is claimed as the page reads it, without another click", async () => {
	// Arrange
	runsAnswer(() => {
		listed = [runOn("r1", "queued", "id5")];
		return HttpResponse.error();
	});
	const { panel } = await openPage();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Queued"),
	);
	await waitFor(() => expect(panel.queryByRole("alert")).toBeNull());
	expect(panel.getByRole("button", { name: "Solving…" })).toBeDisabled();
	expect(sent).toHaveLength(1);
});

test("a lost solve sent with the server's defaults, while the methods cannot be read, claims the run the server started", async () => {
	// Arrange
	server.use(
		http.get("*/frameworks/:framework/methods", () =>
			HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			),
		),
	);
	runsAnswer(() => {
		listed = [runOn("r1", "cancelled", "id5")];
		versionId = "id6";
		return HttpResponse.error();
	}, queued);
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const panel = within(await screen.findByRole("region", { name: "Solver" }));
	await panel.findByText(
		"Could not read the solve options. Solve with the defaults.",
	);
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
			exact: true,
		}),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(panel.queryByRole("alert")).toBeNull());
	expect(sent).toHaveLength(1);
});

test("a lost solve's alert stays while the solve options that could not be read are read again", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let holding = false;
	let rereads = 0;
	server.use(
		http.get("*/frameworks/:framework/methods", async () => {
			if (holding) {
				rereads += 1;
				await held;
			}
			return HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			);
		}),
	);
	runsAnswer(() => HttpResponse.error());
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const panel = within(await screen.findByRole("region", { name: "Solver" }));
	await panel.findByText(
		"Could not read the solve options. Solve with the defaults.",
	);
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");

	// Act
	holding = true;
	const reread = queryClient.refetchQueries({
		queryKey: frameworkMethodsQueryOptions("PyPSA").queryKey,
	});
	await waitFor(() => expect(rereads).toBe(1));
	await act(async () => {
		release();
		await reread;
	});

	// Assert
	expect(panel.getByRole("alert")).toBeVisible();
});

test("a lost solve that started nothing does not repeat a solve of the newer version", async () => {
	// Arrange
	runsAnswer(() => {
		versionId = "id6";
		listed = [runOn("x1", "succeeded", "id6")];
		return HttpResponse.error();
	}, queued);
	const { panel, queryClient } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
			exact: true,
		}),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(
		await panel.findByText("Run x1 already solved v6 with these options."),
	).toBeVisible();
	expect(sent).toHaveLength(1);
});

test("a lost solve is claimed although its method cannot run on the newer version", async () => {
	// Arrange
	let optimiseOn: string | undefined;
	server.use(
		getListNetworkMethodsMockHandler(() => ({
			version_id: versionId,
			items: PYPSA_METHODS.map(({ name }) => {
				const available = !(name === "optimize" && optimiseOn === versionId);
				return {
					name,
					is_available: available,
					reason: available ? null : "has_results",
					warnings: [],
					detail: available
						? "This method can run on this version."
						: "This version holds no results.",
				};
			}),
		})),
		getListRunsMockHandler(({ request }) => {
			const all = new URL(request.url).searchParams.get("limit") === "200";
			const items = all ? listed : [];
			return { items, total: items.length, limit: 1, offset: 0 };
		}),
	);
	runsAnswer(() => {
		listed = [runOn("r1", "cancelled", "id5")];
		versionId = "id6";
		optimiseOn = "id6";
		return HttpResponse.error();
	});
	const { panel, queryClient } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");
	await act(async () => {
		await queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
			exact: true,
		});
		await queryClient.refetchQueries({
			queryKey: getListNetworkMethodsQueryKey("gb", "zonal"),
		});
	});
	await panel.findByText("This version holds no results.");

	// Act
	const solve = panel.getByRole("button", { name: "Solve" });
	expect(solve).toBeEnabled();
	await userEvent.click(solve);

	// Assert
	await waitFor(() =>
		expect(panel.getByRole("button", { name: "Solve" })).toBeDisabled(),
	);
	expect(panel.queryByText("Could not start the solve. Try again.")).toBeNull();
	expect(sent).toHaveLength(1);
});

test("Advanced stays open while a refused option is put right", async () => {
	// Arrange
	runsAnswer(() =>
		HttpResponse.json(
			{
				type: "/problems/invalid-solve-params",
				title: "Refused",
				status: 422,
				detail: "Refused.",
				errors: [
					{ location: "body.solve_params.threads", message: "Too many." },
				],
			},
			{ status: 422 },
		),
	);
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByText("Too many.");

	// Act
	await userEvent.type(panel.getByRole("textbox", { name: "Threads" }), "4");

	// Assert
	expect(panel.getByRole("button", { name: /^Advanced/ })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	expect(panel.getByRole("textbox", { name: "Threads" })).toBeVisible();
});

test("a run the header started, then claimed by a page whose own solve was lost, is sent as run_started once", async () => {
	// Arrange
	const track = startUserpilot();
	runsAnswer(() => HttpResponse.error(), queued);
	const { panel } = await openPage();
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await panel.findByRole("alert");

	// Act
	const header = screen
		.getAllByRole("button", { name: "Solve" })
		.find(
			(button) =>
				!panel.queryAllByRole("button", { name: "Solve" }).includes(button),
		);
	await userEvent.click(header as HTMLElement);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Solve zonal?" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await waitFor(() => expect(panel.queryByRole("alert")).toBeNull());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
	expect(
		track.mock.calls.filter(([event]) => event === "run_started"),
	).toHaveLength(1);
});

const AFTER_THE_SOLVE: SolveOptionGroup = {
	slug: "after-solve",
	label: "After the solve",
};

function withFixTicks() {
	const [optimize, ...others] = PYPSA_METHODS as [RunMethod, ...RunMethod[]];
	const tick = (name: string, label: string) =>
		option(name, label, "boolean", AFTER_THE_SOLVE, {
			default: false,
			writes_inputs: true,
		});
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				{
					...optimize,
					options: [
						...optimize.options,
						tick("fix_optimal_capacities", "Fix optimal capacities"),
						tick("fix_optimal_dispatch", "Fix optimal dispatch"),
					],
				},
				...others,
			],
		}),
	);
}

test("a solve on the page clears its fix ticks once the run starts, keeps its other options, and the next Solve sends no tick", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	withFixTicks();
	runsAnswer(queued, () => {
		const run = runOn("r2", "queued", versionId);
		listed = [run];
		return HttpResponse.json(run, { status: 202 });
	});
	const { panel } = await openPage();
	const dispatch = () =>
		panel.getByRole("checkbox", { name: "Fix optimal dispatch" });
	await pick(panel, "Algorithm", "Interior point (ipm)");
	await userEvent.click(dispatch());
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Queued"),
	);

	// Act
	versionId = "id6";
	listed = [
		runOn("r1", "succeeded", "id5", {
			output_version_id: "id6",
			solve_params: { algorithm: "ipm", fix_optimal_dispatch: true },
		}),
	];
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
	await waitFor(() =>
		expect(panel.getByRole("button", { name: "Solve" })).toBeEnabled(),
	);
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(dispatch()).not.toBeChecked();
	expect(panel.getByRole("combobox", { name: "Algorithm" })).toHaveTextContent(
		"Interior point (ipm)",
	);
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[0]?.body).toEqual({
		solve_params: { algorithm: "ipm", fix_optimal_dispatch: true },
	});
	expect(sent[1]?.body).toEqual({ solve_params: { algorithm: "ipm" } });
});

test("the page's Save and solve clears its fix ticks once the run starts", async () => {
	// Arrange
	withFixTicks();
	storeDraft();
	saves("id6");
	runsAnswer(queued);
	const { panel } = await openPage();
	await userEvent.click(
		panel.getByRole("checkbox", { name: "Fix optimal capacities" }),
	);
	await userEvent.click(await saveAndSolveOn(panel));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(sent[0]?.body).toEqual({
		solve_params: { fix_optimal_capacities: true },
	});
	expect(
		panel.getByRole("checkbox", { name: "Fix optimal capacities" }),
	).not.toBeChecked();
});

test("the page's fix ticks stay set when Save and solve is closed without solving", async () => {
	// Arrange
	withFixTicks();
	storeDraft();
	const { panel } = await openPage();
	await userEvent.click(
		panel.getByRole("checkbox", { name: "Fix optimal capacities" }),
	);
	await userEvent.click(await saveAndSolveOn(panel));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(
		panel.getByRole("checkbox", { name: "Fix optimal capacities" }),
	).toBeChecked();
});

test("the page's fix ticks clear once Save and solve's answer was lost, though its run is never seen", async () => {
	// Arrange
	withFixTicks();
	storeDraft();
	saves("id6");
	runsAnswer(() => HttpResponse.error());
	const { panel } = await openPage();
	const capacities = () =>
		panel.getByRole("checkbox", { name: "Fix optimal capacities" });
	await userEvent.click(capacities());
	await userEvent.click(await saveAndSolveOn(panel));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await dialog.findByRole("alert");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(capacities()).not.toBeChecked();
});

test("the page's fix ticks stay set when Save and solve's POST was refused", async () => {
	// Arrange
	withFixTicks();
	storeDraft();
	saves("id6");
	runsAnswer(() =>
		HttpResponse.json(
			{ type: "/problems/unprocessable", title: "Refused", status: 422 },
			{ status: 422 },
		),
	);
	const { panel } = await openPage();
	const capacities = () =>
		panel.getByRole("checkbox", { name: "Fix optimal capacities" });
	await userEvent.click(capacities());
	await userEvent.click(await saveAndSolveOn(panel));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await dialog.findByRole("alert");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(capacities()).toBeChecked();
});

test("a ticked solve whose answer was lost clears its tick once its run is seen already succeeded, and the next Solve claims that run", async () => {
	// Arrange
	withFixTicks();
	runsAnswer(() => HttpResponse.error());
	const { panel, queryClient } = await openPage();
	const dispatch = () =>
		panel.getByRole("checkbox", { name: "Fix optimal dispatch" });
	await userEvent.click(dispatch());
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await waitFor(() => expect(sent).toHaveLength(1));
	await panel.findByRole("alert");

	// Act
	listed = [
		runOn("r1", "succeeded", "id5", {
			output_version_id: "id6",
			solve_params: { fix_optimal_dispatch: true },
		}),
	];
	await act(async () => queryClient.refetchQueries());

	// Assert
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Succeeded"),
	);
	await waitFor(() => expect(dispatch()).not.toBeChecked());
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await waitFor(() => expect(panel.queryByRole("alert")).toBeNull());
	expect(sent).toHaveLength(1);
});

test("the page's fix ticks clear when Save and solve's answer was lost and its run is seen already succeeded", async () => {
	// Arrange
	withFixTicks();
	storeDraft();
	saves("id6");
	runsAnswer(() => HttpResponse.error());
	const { panel, queryClient } = await openPage();
	const capacities = () =>
		panel.getByRole("checkbox", { name: "Fix optimal capacities" });
	await userEvent.click(capacities());
	await userEvent.click(await saveAndSolveOn(panel));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and solve" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save and solve" }));
	await dialog.findByRole("alert");

	// Act
	listed = [
		runOn("r1", "succeeded", "id6", {
			output_version_id: "id7",
			solve_params: { fix_optimal_capacities: true },
		}),
	];
	await act(async () => queryClient.refetchQueries());
	await userEvent.click(dialog.getByRole("button", { name: "Keep editing" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save and solve" })).toBeNull(),
	);
	expect(sent).toHaveLength(1);
	expect(capacities()).not.toBeChecked();
});
