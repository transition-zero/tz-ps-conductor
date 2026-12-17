import type { QueryClient } from "@tanstack/react-query";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	Run,
	RunCreate,
	RunMethod,
	SolveOption,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkMethodsQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getListFrameworkMethodsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { overviewReads } from "@/test/overview-reads";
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

const NETWORK = "/projects/gb/networks/zonal";

function option(
	name: string,
	value_type: SolveOption["value_type"],
	extra: Partial<SolveOption> = {},
): SolveOption {
	return {
		name,
		value_type,
		default: null,
		group: { slug: "pypsa", label: "PyPSA" },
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
		has_objective: name === "optimize",
		is_offered: true,
		options,
	} as RunMethod;
}

const HIGHS = [{ option: "solver", values: ["highs"] }];
const IN_HIGHS = { group: { slug: "highs", label: "HiGHS" } } as const;
const METHODS = [
	method("optimize", "Optimize", [
		option("solver", "string", {
			label: "Solver",
			default: "highs",
			allowed_values: [
				{ value: "highs", label: "HiGHS" },
				{ value: "gurobi", label: "Gurobi" },
			],
			description: "The solver linopy hands the model to.",
		}),
		option("algorithm", "string", {
			label: "Algorithm",
			allowed_values: [
				{ value: "simplex", label: "Simplex" },
				{ value: "ipm", label: "Interior point (ipm)" },
				{ value: "pdlp", label: "First-order PDLP (pdlp)" },
			],
			applies_when: HIGHS,
			description: "The method HiGHS uses to solve the linear programme.",
			...IN_HIGHS,
		}),
		option("threads", "integer", {
			label: "Threads",
			minimum: 1,
			applies_when: HIGHS,
			description: "How many threads HiGHS may use.",
			...IN_HIGHS,
		}),
		option("crossover", "boolean", {
			label: "Crossover",
			applies_when: HIGHS,
			...IN_HIGHS,
		}),
		option("time_limit", "number", { applies_when: HIGHS, ...IN_HIGHS }),
		option("mip_gap", "number", {
			label: "MIP gap",
			applies_when: HIGHS,
			...IN_HIGHS,
		}),
		option("solver_options", "mapping", {
			label: "Solver options",
			applies_when: HIGHS,
			allowed_keys: ["presolve", "parallel"],
			...IN_HIGHS,
		}),
		option("pass_names_to_solver", "boolean", {
			label: "Pass names to solver",
			default: false,
			applies_when: HIGHS,
			...IN_HIGHS,
		}),
		option("include_objective_constant", "boolean", {
			label: "Keep the objective constant out of the solver's objective",
			default: true,
		}),
		option("transmission_losses", "integer", {
			label: "Transmission losses",
			default: 0,
		}),
	]),
	method("pf", "Power flow", [
		option("x_tol", "number", {
			label: "Tolerance",
			default: 1e-7,
		}),
		option("distribute_slack", "boolean", {
			label: "Distribute slack",
			default: false,
		}),
		option("slack_weights", "string", {
			label: "Slack weights",
			default: "p_set",
			allowed_values: [
				{ value: "p_set", label: "Set point (p_set)" },
				{ value: "p_nom", label: "Capacity (p_nom)" },
			],
			applies_when: [{ option: "distribute_slack", values: [true] }],
		}),
	]),
	method("fix_optimal_capacities", "Fix optimal capacities", []),
];

let versionId: string;
let resultsRunId: string | null;
let sent: {
	body: RunCreate | null;
	ifMatch: string | null;
	key: string | null;
}[];
let networkReads: number;
let runReads: number;
let listed: Run[];
let opened: QueryClient;
let route: Awaited<ReturnType<typeof renderWithRouter>>["router"];

beforeEach(() => {
	overviewReads();
	versionId = "id5";
	resultsRunId = null;
	sent = [];
	networkReads = 0;
	runReads = 0;
	listed = [];
	server.use(
		getGetNetworkMockHandler(({ params }) => {
			networkReads += 1;
			return getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				framework: "PyPSA",
				version_id: versionId,
				results_run_id: resultsRunId,
				component_counts: { generators: 1423, buses: 585 },
			});
		}),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: Number(String(params.versionId).slice(2)),
			}),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetCapabilitiesMockHandler(),
		getListRunsMockHandler(() => {
			runReads += 1;
			return { items: listed, total: listed.length, limit: 1, offset: 0 };
		}),
		getListFrameworkMethodsMockHandler({ items: METHODS }),
		getListNetworkMethodsMockHandler(() => ({
			version_id: versionId,
			items: METHODS.map(({ name }) => ({
				name,
				is_available: name !== "fix_optimal_capacities",
				reason: name === "fix_optimal_capacities" ? "has_results" : null,
				warnings: [],
				detail:
					name === "fix_optimal_capacities"
						? "This version holds no results. Run a method that writes results first."
						: "This method can run on this version.",
			})),
		})),
	);
});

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
	const run = getGetRunResponseMock({
		id: "r1",
		status: "queued",
		method: "optimize",
		solve_params: {},
		network: { project: "gb", name: "zonal", version_id: versionId },
	}) as Run;
	listed = [run];
	return HttpResponse.json(run, { status: 202 });
}

function refused(type: string, status: number, extra: object = {}) {
	return () =>
		HttpResponse.json(
			{ type, title: "Refused", status, detail: "Refused.", ...extra },
			{ status },
		);
}

async function openSolve() {
	const { queryClient, router } = await renderWithRouter({
		initialLocation: NETWORK,
	});
	opened = queryClient;
	route = router;
	await userEvent.click(await screen.findByRole("button", { name: "Solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Solve zonal?" }),
	);
	await dialog.findByRole("combobox", { name: "Solver" });
	return dialog;
}

async function openSolveWith(field: string) {
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await screen.findByRole("button", { name: "Solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Solve zonal?" }),
	);
	await dialog.findByRole("combobox", { name: field });
	return dialog;
}

async function pick(
	dialog: ReturnType<typeof within>,
	field: string,
	value: string,
) {
	await userEvent.click(dialog.getByRole("combobox", { name: field }));
	await userEvent.click(await screen.findByRole("option", { name: value }));
}

test("solving with the defaults sends no options and shows the run queued", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await screen.findByRole("link", { name: "Queued" })).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	await waitFor(() =>
		expect(document.activeElement).toHaveAccessibleName("Cancel solve"),
	);
	expect(sent).toHaveLength(1);
	expect(sent[0]?.body).toBeNull();
	expect(sent[0]?.ifMatch).toBe('"id5"');
	expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
});

test("a chosen method and options are sent, and only the ones changed from their default", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();

	// Act
	await pick(dialog, "Algorithm", "Interior point (ipm)");
	await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));
	await userEvent.type(dialog.getByRole("textbox", { name: "Threads" }), "4");
	const names = dialog.getByRole("switch", { name: "Pass names to solver" });
	await userEvent.click(names);
	await userEvent.click(names);
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.body).toEqual({
		solve_params: { algorithm: "ipm", threads: 4 },
	});
});

test("choosing another method shows its few options without Advanced, and sends them", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();

	// Act
	await pick(dialog, "Method", "Power flow");
	await userEvent.clear(dialog.getByRole("textbox", { name: "Tolerance" }));
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Tolerance" }),
		"0.001",
	);
	const advanced = dialog.queryByRole("button", { name: /^Advanced/ });
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(advanced).toBeNull();
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.body).toEqual({
		method: "pf",
		solve_params: { x_tol: 0.001 },
	});
});

test("the server's refusal of an option shows on that option, with Advanced opened", async () => {
	// Arrange
	runsAnswer(
		refused("/problems/invalid-solve-params", 422, {
			errors: [
				{
					location: "body.solve_params.mip_gap",
					message: "Must be below 1.",
				},
			],
		}),
	);
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await dialog.findByText("Must be below 1.")).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "MIP gap" })).toBeVisible();
	expect(screen.getByRole("dialog")).toBeVisible();
});

test("a method that cannot run on this version says why and cannot be solved", async () => {
	// Arrange
	const dialog = await openSolve();

	// Act
	await pick(dialog, "Method", "Fix optimal capacities");

	// Assert
	expect(
		await dialog.findByText(
			"This version holds no results. Run a method that writes results first.",
		),
	).toBeVisible();
	expect(
		dialog.getByRole("combobox", { name: "Method" }),
	).toHaveAccessibleDescription(
		"This version holds no results. Run a method that writes results first.",
	);
	expect(dialog.getByRole("button", { name: "Solve" })).toBeDisabled();
});

test("a network saved since the dialog opened is not solved, and Solve again solves the new version", async () => {
	// Arrange
	runsAnswer(() => {
		versionId = "id6";
		return refused("/problems/precondition-failed", 412)();
	}, queued);
	const dialog = await openSolve();
	const before = networkReads;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"zonal changed since you opened this, so nothing was solved.",
	);
	expect(networkReads).toBeGreaterThan(before);
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	expect(await screen.findByRole("link", { name: "Queued" })).toBeVisible();
	expect(sent.map(({ ifMatch }) => ifMatch)).toEqual(['"id5"', '"id6"']);
});

test("Optimise on a version holding set points warns under Method, and can still be solved", async () => {
	// Arrange
	const setPoints =
		"This version holds dispatch set points (p_set), and an optimise keeps them.";
	server.use(
		getListNetworkMethodsMockHandler(() => ({
			version_id: versionId,
			items: METHODS.map(({ name }) => ({
				name,
				is_available: true,
				reason: null,
				detail: "This method can run on this version.",
				warnings:
					name === "optimize"
						? [{ type: "dispatch_fixed", detail: setPoints }]
						: [],
			})),
		})),
	);

	// Act
	const dialog = await openSolve();

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("combobox", { name: "Method" }),
		).toHaveAccessibleDescription(setPoints),
	);
	expect(dialog.getByRole("button", { name: "Solve" })).toBeEnabled();
});

test("an option that applies only to another solver is disabled and is not sent", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();
	await pick(dialog, "Algorithm", "Interior point (ipm)");

	// Act
	await pick(dialog, "Solver", "Gurobi");
	await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));
	const algorithm = dialog.getByRole("combobox", { name: "Algorithm" });
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(algorithm).toHaveAttribute("data-disabled");
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.body).toEqual({ solve_params: { solver: "gurobi" } });
});

test("a method the server says cannot run shows its reason and cannot be solved", async () => {
	// Arrange
	runsAnswer(
		refused("/problems/method-not-applicable", 409, {
			detail: "Power flow needs buses.",
		}),
	);
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await dialog.findByText("Power flow needs buses.")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Solve" })).toBeDisabled();
});

test("a network refetched while the dialog is open still solves the version it opened on", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();

	// Act
	versionId = "id6";
	await act(async () => opened.refetchQueries());
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.ifMatch).toBe('"id5"');
});

test("Escape does not close the dialog while its run is being sent", async () => {
	// Arrange
	server.use(
		http.post("*/projects/:project/networks/:name/runs", async () => {
			await delay("infinite");
			return queued();
		}),
	);
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await userEvent.keyboard("{Escape}");
	await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));

	// Assert
	expect(screen.getByRole("dialog", { name: "Solve zonal?" })).toBeVisible();
});

test("Method cannot be changed while its run is being sent", async () => {
	// Arrange
	server.use(
		http.post("*/projects/:project/networks/:name/runs", async () => {
			await delay("infinite");
			return queued();
		}),
	);
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Method" })).toBeDisabled(),
	);
	expect(
		dialog
			.getByRole("combobox", { name: "Method" })
			.closest("[data-slot=field]"),
	).toHaveAttribute("data-disabled", "true");
});

test("a solver option is named from the server's list and sent with its value", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Add option" }));
	await pick(dialog, "Option name 1", "presolve");
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Option value 1" }),
		"off",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.body).toEqual({
		solve_params: { solver_options: { presolve: "off" } },
	});
});

test("a network that cannot be read again after it changed says so", async () => {
	// Arrange
	runsAnswer(() => {
		server.use(
			http.get("*/projects/:project/networks/:name", () =>
				HttpResponse.json(
					{
						type: "about:blank",
						title: "Gone",
						status: 404,
						detail: "No network zonal.",
					},
					{ status: 404 },
				),
			),
		);
		return refused("/problems/precondition-failed", 412)();
	});
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"No network zonal.",
	);
});

test("the solver control and the option group read the names the server sends", async () => {
	// Arrange
	const named = { group: { slug: "highs", label: "TZ-HiGHS" } } as const;
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				method("optimize", "Optimize", [
					option("solver", "string", {
						label: "Solver",
						default: "highs",
						allowed_values: [{ value: "highs", label: "TZ-HiGHS" }],
					}),
					option("threads", "integer", {
						label: "Threads",
						applies_when: HIGHS,
						...named,
					}),
					option("include_objective_constant", "boolean", {
						label: "Keep the objective constant out of the solver's objective",
						default: true,
					}),
				]),
			],
		}),
	);

	// Act
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));

	// Assert
	expect(dialog.getByRole("combobox", { name: "Solver" })).toHaveTextContent(
		"TZ-HiGHS",
	);
	expect(dialog.getByRole("button", { name: "TZ-HiGHS" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

test("Advanced holds every option but the solver's choices, HiGHS's first with its solver options last, and switches to PyPSA's", async () => {
	// Arrange
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));
	const highs = dialog.getByRole("button", { name: "HiGHS" });
	const threads = dialog.getByRole("textbox", { name: "Threads" });
	const add = dialog.getByRole("button", { name: "Add option" });
	const constant = () =>
		dialog.queryByRole("switch", {
			name: "Keep the objective constant out of the solver's objective",
		});
	expect(highs).toHaveAttribute("aria-pressed", "true");
	expect(
		threads.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(constant()).toBeNull();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "PyPSA" }));

	// Assert
	expect(constant()).toBeVisible();
	expect(dialog.queryByRole("textbox", { name: "Threads" })).toBeNull();
});

test("Advanced lists each group's boxes and menus first, then its switches, then its solver options", async () => {
	// Arrange
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));
	const follows = (first: HTMLElement, second: HTMLElement) =>
		first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING;

	// Act
	const gap = dialog.getByRole("textbox", { name: "MIP gap" });
	const names = dialog.getByRole("switch", { name: "Pass names to solver" });
	const add = dialog.getByRole("button", { name: "Add option" });
	await userEvent.click(dialog.getByRole("button", { name: "PyPSA" }));
	const losses = dialog.getByRole("textbox", { name: "Transmission losses" });
	const constant = dialog.getByRole("switch", {
		name: "Keep the objective constant out of the solver's objective",
	});

	// Assert
	expect(follows(gap, names)).toBeTruthy();
	expect(follows(names, add)).toBeTruthy();
	expect(follows(losses, constant)).toBeTruthy();
});

test("an option's help opens on click and shows its name, key and description", async () => {
	// Arrange
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "About Algorithm" }),
	);
	const top = await screen.findByRole("dialog", { name: "Algorithm" });
	await userEvent.keyboard("{Escape}");
	dialog.getByRole("button", { name: "About Threads" }).focus();
	await userEvent.keyboard("{Enter}");
	const row = await screen.findByRole("dialog", { name: "Threads" });

	// Assert
	expect(top).toHaveTextContent("algorithm");
	expect(top).toHaveTextContent(
		"The method HiGHS uses to solve the linear programme.",
	);
	expect(row).toHaveTextContent("threads");
	expect(row).toHaveTextContent("How many threads HiGHS may use.");
	expect(screen.getByRole("dialog", { name: "Solve zonal?" })).toBeVisible();
});

test("a number left at its default shows the default as its placeholder", async () => {
	// Arrange
	const dialog = await openSolve();

	// Act
	await pick(dialog, "Method", "Power flow");

	// Assert
	const tolerance = dialog.getByRole("textbox", { name: "Tolerance" });
	expect(tolerance).toHaveValue("");
	expect(tolerance).toHaveAttribute("placeholder", "default 0.0000001");
});

test("the dialog's Solve opens the Solve page once the run starts", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();
	const at = route;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	// The pending page's panel can give way to the loaded page's between a find and
	// its assertion, so each attempt queries the page as it stands.
	await waitFor(() =>
		expect(screen.getByRole("region", { name: "Solver" })).toBeInTheDocument(),
	);
	expect(at.state.location.pathname).toBe(`${NETWORK}/solve`);
});

test("a solve whose answer was lost, refused on retry as the network moved on, closes on the run it started", async () => {
	// Arrange
	runsAnswer(
		() => {
			versionId = "id6";
			return HttpResponse.error();
		},
		() => {
			listed = [
				getGetRunResponseMock({
					id: "r1",
					status: "queued",
					method: "optimize",
					solve_params: {},
					network: { project: "gb", name: "zonal", version_id: "id5" },
				}) as Run,
			];
			return refused("/problems/precondition-failed", 412)();
		},
	);
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await dialog.findByRole("alert");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	expect(sent).toHaveLength(2);
	expect(sent[1]?.key).toBe(sent[0]?.key);
});

test("an option shows the label the server gave it, and its name where it gave none", async () => {
	// Arrange
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));

	// Assert
	expect(dialog.getByRole("textbox", { name: "MIP gap" })).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "time_limit" })).toBeVisible();
});

test("the dialog opens on the last run's options, and solving sends them again", async () => {
	// Arrange
	runsAnswer(queued);
	server.use(
		getListRunsMockHandler({
			items: [
				getGetRunResponseMock({
					id: "r0",
					status: "succeeded",
					method: "optimize",
					solve_params: { algorithm: "ipm", threads: 4 },
				}) as Run,
			],
			total: 1,
			limit: 1,
			offset: 0,
		}),
	);
	const dialog = await openSolve();
	const algorithm = dialog.getByRole("combobox", { name: "Algorithm" });
	const advanced = dialog.getByRole("button", { name: /^Advanced/ });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(algorithm).toHaveTextContent("Interior point (ipm)");
	expect(advanced).toHaveAccessibleName("Advanced 1 set");
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.body).toEqual({
		solve_params: { algorithm: "ipm", threads: 4 },
	});
});

test("the server's refusal of an option under Advanced opens it", async () => {
	// Arrange
	runsAnswer(
		refused("/problems/invalid-solve-params", 422, {
			errors: [
				{
					location: "body.solve_params.include_objective_constant",
					message: "Not with this network.",
				},
			],
		}),
	);
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await dialog.findByText("Not with this network.")).toBeVisible();
	expect(dialog.getByRole("button", { name: /^Advanced/ })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
});

test("the dialog opened before the last run is read waits for it, and opens on its options", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler(async () => {
			await delay(200);
			return {
				items: [
					getGetRunResponseMock({
						id: "r0",
						status: "succeeded",
						method: "optimize",
						solve_params: { algorithm: "ipm" },
					}),
				],
				total: 1,
				limit: 1,
				offset: 0,
			};
		}),
	);

	// Act
	const dialog = await openSolve();

	// Assert
	expect(dialog.getByRole("combobox", { name: "Algorithm" })).toHaveTextContent(
		"Interior point (ipm)",
	);
});

test("the dialog opens on the last run's method when that method has no options", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler({
			items: [
				getGetRunResponseMock({
					id: "r0",
					status: "succeeded",
					method: "fix_optimal_capacities",
					solve_params: {},
				}),
			],
			total: 1,
			limit: 1,
			offset: 0,
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Solve" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Solve zonal?" }),
	);
	expect(
		await dialog.findByRole("combobox", { name: "Method" }),
	).toHaveTextContent("Fix optimal capacities");
});

test("a run started elsewhere while the dialog is open leaves it open", async () => {
	// Arrange
	const dialog = await openSolve();
	listed = [
		getGetRunResponseMock({
			id: "r9",
			status: "queued",
			network: { project: "gb", name: "zonal", version_id: versionId },
		}) as Run,
	];

	// Act
	await act(async () =>
		opened.invalidateQueries({ queryKey: getListRunsQueryKey() }),
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Cancel solve", hidden: true }),
	).toBeInTheDocument();
	expect(screen.getByRole("dialog", { name: "Solve zonal?" })).toBeVisible();
	expect(dialog.getByRole("combobox", { name: "Solver" })).toBeVisible();
});

test("a run that is answered already finished refreshes the network", async () => {
	// Arrange
	runsAnswer(() =>
		HttpResponse.json(
			getGetRunResponseMock({
				id: "r1",
				status: "succeeded",
				network: { project: "gb", name: "zonal", version_id: versionId },
			}) as Run,
			{ status: 202 },
		),
	);
	const dialog = await openSolve();
	const before = networkReads;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(networkReads).toBeGreaterThan(before));
});

test("why an option is disabled shows under it", async () => {
	// Arrange
	const dialog = await openSolve();

	// Act
	await pick(dialog, "Solver", "Gurobi");
	await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));

	// Assert
	expect(
		dialog.getByRole("combobox", { name: "Algorithm" }),
	).toHaveAccessibleDescription("Applies only when Solver is HiGHS.");
	expect(
		dialog.getByRole("combobox", { name: "Crossover" }),
	).toHaveAccessibleDescription("Applies only when Solver is HiGHS.");
});

test("Enter on an option's ⓘ opens its help card", async () => {
	// Arrange
	const dialog = await openSolve();
	dialog.getByRole("button", { name: "About Optimize" }).focus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	const help = within(await screen.findByRole("dialog", { name: "Optimize" }));
	expect(help.getByText("Optimize the network.")).toBeVisible();
});

test("the ⓘ in the Method box describes the method chosen", async () => {
	// Arrange
	const dialog = await openSolve();
	await pick(dialog, "Method", "Power flow");

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "About Power flow" }),
	);

	// Assert
	const help = within(
		await screen.findByRole("dialog", { name: "Power flow" }),
	);
	expect(help.getByText("Power flow the network.")).toBeVisible();
	expect(help.getByText("pf")).toBeVisible();
});

test.each([
	["1.5", "Enter a whole number."],
	["0", "At least 1."],
	["0x10", "Enter a number."],
	["1e309", "Enter a number."],
])(
	"Threads of %s is refused as it is typed, and Solve sends nothing",
	async (typed, words) => {
		// Arrange
		runsAnswer(queued);
		const dialog = await openSolve();
		await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));
		const threads = dialog.getByRole("textbox", { name: "Threads" });

		// Act
		await userEvent.type(threads, typed);

		// Assert
		expect(await dialog.findByText(words)).toBeVisible();
		expect(threads).toBeInvalid();
		expect(threads).toHaveAccessibleDescription(words);
		await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
		expect(sent).toHaveLength(0);
	},
);

test("when the solve options cannot be read, Solve still solves with the defaults", async () => {
	// Arrange
	runsAnswer(queued);
	server.use(
		http.get("*/frameworks/:framework/methods", () =>
			HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			),
		),
	);
	const { queryClient, router } = await renderWithRouter({
		initialLocation: NETWORK,
	});
	opened = queryClient;
	route = router;
	await userEvent.click(await screen.findByRole("button", { name: "Solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Solve zonal?" }),
	);
	expect(
		await dialog.findByText(
			"Could not read the solve options. Solve with the defaults.",
		),
	).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await screen.findByRole("link", { name: "Queued" })).toBeVisible();
	expect(sent).toHaveLength(1);
	expect(sent[0]?.body).toBeNull();
});

test("solve options read after a failed read still solve with the defaults", async () => {
	// Arrange
	runsAnswer(queued);
	server.use(
		http.get("*/frameworks/:framework/methods", () =>
			HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			),
		),
	);
	const { queryClient, router } = await renderWithRouter({
		initialLocation: NETWORK,
	});
	opened = queryClient;
	route = router;
	await userEvent.click(await screen.findByRole("button", { name: "Solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Solve zonal?" }),
	);
	await dialog.findByText(
		"Could not read the solve options. Solve with the defaults.",
	);
	server.use(getListFrameworkMethodsMockHandler({ items: METHODS }));
	await queryClient.invalidateQueries({
		queryKey: getListFrameworkMethodsQueryKey("PyPSA", { descriptions: true }),
	});

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await screen.findByRole("link", { name: "Queued" })).toBeVisible();
	expect(sent[0]?.body).toBeNull();
});

async function reopen(
	dialog: ReturnType<typeof within>,
	meanwhile: () => Promise<void> = async () => {},
) {
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	await meanwhile();
	await userEvent.click(screen.getByRole("button", { name: "Solve" }));
	const again = within(
		await screen.findByRole("dialog", { name: "Solve zonal?" }),
	);
	await again.findByRole("combobox", { name: "Solver" });
	return again;
}

const noAnswer = () => HttpResponse.error();
test.each<
	[
		string,
		() => Response,
		(dialog: ReturnType<typeof within>) => Promise<unknown>,
		boolean,
	]
>([
	["got no answer, retried, keeps its key", noAnswer, async () => {}, true],
	[
		"got no answer, retried from a reopened dialog, keeps its key",
		noAnswer,
		reopen,
		true,
	],
	[
		"refused, retried, takes a new key",
		refused("/problems/unavailable", 400),
		async () => {},
		false,
	],
	[
		"got no answer, retried with changed options, takes a new key",
		noAnswer,
		(dialog) => pick(dialog, "Algorithm", "Interior point (ipm)"),
		false,
	],
	[
		"got no answer, retried once the network has a newer version, takes a new key",
		noAnswer,
		(dialog) =>
			reopen(dialog, async () => {
				versionId = "id6";
				await act(async () => opened.refetchQueries());
			}),
		false,
	],
])("a run that %s", async (_, first, meanwhile, sameKey) => {
	// Arrange
	runsAnswer(first, queued);
	const dialog = await openSolve();
	const reads = runReads;
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await dialog.findByRole("alert");
	await waitFor(() => expect(runReads).toBeGreaterThan(reads));

	// Act
	const again = (await meanwhile(dialog)) ?? dialog;
	await userEvent.click(
		(again as typeof dialog).getByRole("button", { name: "Solve" }),
	);

	// Assert
	expect(await screen.findByRole("link", { name: "Queued" })).toBeVisible();
	expect(sent[1]?.key === sent[0]?.key).toBe(sameKey);
	expect(sent[1]?.ifMatch).toBe(`"${versionId}"`);
});

test("an option the server refused can be solved again, and its refusal clears when it is edited", async () => {
	// Arrange
	runsAnswer(
		refused("/problems/invalid-solve-params", 422, {
			errors: [
				{ location: "body.solve_params.mip_gap", message: "Must be below 1." },
			],
		}),
	);
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await dialog.findByText("Must be below 1.");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	await dialog.findByText("Must be below 1.");
	await userEvent.type(dialog.getByRole("textbox", { name: "MIP gap" }), "0.5");
	expect(dialog.queryByText("Must be below 1.")).not.toBeInTheDocument();
});

test("a run answered already failed is solved again under a new key", async () => {
	// Arrange
	runsAnswer(() => {
		const run = getGetRunResponseMock({
			id: `r${sent.length}`,
			status: "failed",
			failure_reason: null,
			network: { project: "gb", name: "zonal", version_id: versionId },
		}) as Run;
		listed = [run];
		return HttpResponse.json(run, { status: 202 });
	});
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await screen.findByRole("button", { name: "Failed" });
	// The failure's toast is a dialog too.
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Solve zonal?" }),
		).not.toBeInTheDocument(),
	);

	// Act
	const [header] = screen.getAllByRole("button", { name: "Solve" });
	await userEvent.click(header as HTMLElement);
	const again = within(
		await screen.findByRole("dialog", { name: "Solve zonal?" }),
	);
	await again.findByRole("combobox", { name: "Solver" });
	await userEvent.click(again.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]?.key).not.toBe(sent[0]?.key);
});

test("a started solve marks every list of runs stale", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();
	const home = getListRunsQueryKey({ limit: 4 });
	opened.setQueryData(home, { items: [], total: 0, limit: 4, offset: 0 });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(opened.getQueryState(home)?.isInvalidated).toBe(true),
	);
});

test.each([
	[
		"the same name twice",
		["presolve", "presolve"],
		["on", "off"],
		"Name each option once.",
		"Option name 2",
	],
	[
		"a name with no value",
		["presolve"],
		[""],
		"Give each option a value.",
		"Option value 1",
	],
])(
	"solver options with %s are refused, and Solve sends nothing",
	async (_case, names, values, words, atFault) => {
		// Arrange
		runsAnswer(queued);
		const dialog = await openSolve();
		await userEvent.click(dialog.getByRole("button", { name: /^Advanced/ }));

		// Act
		for (const [at, name] of names.entries()) {
			await userEvent.click(dialog.getByRole("button", { name: "Add option" }));
			await pick(dialog, `Option name ${at + 1}`, name);
			const value = values[at];
			if (value) {
				await userEvent.type(
					dialog.getByRole("textbox", { name: `Option value ${at + 1}` }),
					value,
				);
			}
		}

		// Assert
		expect(await dialog.findByText(words)).toBeVisible();
		const cell = dialog.getByLabelText(atFault);
		expect(cell).toBeInvalid();
		expect(cell).toHaveAccessibleDescription(words);
		await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
		expect(sent).toHaveLength(0);
	},
);

test("an option that waits on a switch says the switch must be on", async () => {
	// Arrange
	const dialog = await openSolve();
	await pick(dialog, "Method", "Power flow");

	// Act
	const weights = await dialog.findByRole("combobox", {
		name: "Slack weights",
	});

	// Assert
	expect(weights).toHaveAccessibleDescription(
		"Applies only when Distribute slack is on.",
	);
});

function solved(id: string, on: string, extra: Partial<Run> = {}) {
	return getGetRunResponseMock({
		id,
		status: "succeeded",
		method: "optimize",
		solve_params: {},
		output_version_id: null,
		started_at: null,
		finished_at: null,
		...extra,
		network: { project: "gb", name: "zonal", version_id: on },
	}) as Run;
}

test("Solve says which run already solved this version with these options, and cannot be pressed", async () => {
	// Arrange
	listed = [
		solved("eeeeeeee-0000", "id4", { output_version_id: "id5" }),
		solved("aaaaaaaa-0000", "id5", { solve_params: { threads: 4 } }),
		solved("bbbbbbbb-0000", "id5", { status: "failed" }),
		solved("cccccccc-0000", "id5", { method: "pf" }),
		solved("dddddddd-0000", "id9"),
	];

	// Act
	const dialog = await openSolve();

	// Assert
	expect(
		await dialog.findByText(
			"Run eeeeeeee already solved v4 with these options.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Solve" })).toBeDisabled();
});

test("an option left out matches its default, and another option does not match", async () => {
	// Arrange
	listed = [
		solved("aaaaaaaa-0000", "id5", { solve_params: { solver: "highs" } }),
	];
	const dialog = await openSolve();
	await dialog.findByText(/^Run aaaaaaaa already solved/);

	// Act
	await pick(dialog, "Algorithm", "Interior point (ipm)");

	// Assert
	expect(dialog.queryByText(/already solved/)).toBeNull();
	expect(dialog.getByRole("button", { name: "Solve" })).toBeEnabled();
});

test("a run that solved it since the dialog opened stops the solve on submit", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();
	listed = [solved("ffffffff-0000", "id5")];

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(
		await dialog.findByText(
			"Run ffffffff already solved v5 with these options.",
		),
	).toBeVisible();
	expect(sent).toHaveLength(0);
	expect(dialog.getByRole("button", { name: "Solve" })).toBeDisabled();
});

test("a network solved elsewhere since the dialog opened leaves the version it opened on unsolved", async () => {
	// Arrange
	const dialog = await openSolve();

	// Act
	versionId = "id7";
	resultsRunId = "gggggggg-0000";
	listed = [solved("gggggggg-0000", "id6", { output_version_id: "id7" })];
	await act(async () => opened.refetchQueries());

	// Assert
	expect(dialog.queryByText(/already solved/)).toBeNull();
	expect(dialog.getByRole("button", { name: "Solve" })).toBeEnabled();
});

test("when the runs cannot be read on submit, the solve goes", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();
	server.use(
		http.get("*/runs", ({ request }) =>
			new URL(request.url).searchParams.get("limit") === "1"
				? HttpResponse.json({ items: [], total: 0, limit: 1, offset: 0 })
				: HttpResponse.json(
						{ type: "/problems/unavailable", title: "Down", status: 503 },
						{ status: 503 },
					),
		),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(await screen.findByRole("link", { name: "Queued" })).toBeVisible();
	expect(sent).toHaveLength(1);
});

test("a method shown whole lists its options of every group", async () => {
	// Arrange
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				method("mixed", "Mixed", [
					option("first", "number", { label: "First" }),
					option("second", "number", {
						label: "Second",
						group: { slug: "other", label: "Other" },
					}),
				]),
			],
		}),
	);

	// Act
	const dialog = await openSolveWith("Method");

	// Assert
	expect(dialog.getByRole("textbox", { name: "First" })).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "Second" })).toBeVisible();
});

test("Escape does not close the dialog while the runs are read before the solve is sent", async () => {
	// Arrange
	runsAnswer(queued);
	const dialog = await openSolve();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListRunsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("limit") === "200") await held;
			return { items: listed, total: listed.length, limit: 1, offset: 0 };
		}),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await userEvent.keyboard("{Escape}");
	await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));

	// Assert
	expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeVisible();
	release();
	await waitFor(() => expect(sent).toHaveLength(1));
});

test("the repeat line still shows when the version the run solved cannot be read", async () => {
	// Arrange
	listed = [solved("eeeeeeee-0000", "id4", { output_version_id: "id5" })];
	server.use(
		http.get("*/projects/:project/networks/:name/versions/id4", () =>
			HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			),
		),
	);

	// Act
	const dialog = await openSolve();

	// Assert
	expect(
		await dialog.findByText(
			"Run eeeeeeee already solved this network's inputs with these options.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Solve" })).toBeDisabled();
});

test("a value the last run sent at its default shows as the default, not as typed", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler({
			items: [
				getGetRunResponseMock({
					id: "r0",
					status: "succeeded",
					method: "pf",
					solve_params: { x_tol: 1e-7 },
				}) as Run,
			],
			total: 1,
			limit: 1,
			offset: 0,
		}),
	);

	// Act
	const dialog = await openSolveWith("Method");

	// Assert
	const tolerance = dialog.getByRole("textbox", { name: "Tolerance" });
	expect(tolerance).toHaveValue("");
	expect(tolerance).toHaveAttribute("placeholder", "default 0.0000001");
});

test("a solve whose answer was lost claims its run once that run has succeeded, before the repeat check", async () => {
	// Arrange
	runsAnswer(() => {
		listed = [solved("r1", "id5")];
		return HttpResponse.error();
	});
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await dialog.findByRole("alert");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	expect(sent).toHaveLength(1);
});

test("a lost run that has since succeeded leaves Solve to claim it, rather than the repeat check stopping it", async () => {
	// Arrange
	runsAnswer(() => {
		listed = [solved("r1", "id5")];
		return HttpResponse.error();
	});
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await dialog.findByRole("alert");
	await act(async () => opened.refetchQueries());

	// Act
	const solve = dialog.getByRole("button", { name: "Solve" });
	expect(solve).toBeEnabled();
	await userEvent.click(solve);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	expect(sent).toHaveLength(1);
});

test("the repeat line waits for the version the run solved, rather than first reading without it", async () => {
	// Arrange
	listed = [solved("eeeeeeee-0000", "id4", { output_version_id: "id5" })];
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get("*/projects/:project/networks/:name/versions/id4", async () => {
			await held;
			return HttpResponse.json(
				getGetNetworkVersionResponseMock({
					version_id: "id4",
					version_number: 4,
				}),
			);
		}),
	);
	const dialog = await openSolve();
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Solve" })).toBeDisabled(),
	);

	// Act
	const early = dialog.queryByText(/^Run eeeeeeee already solved/);
	release();

	// Assert
	expect(early).toBeNull();
	expect(
		await dialog.findByText(
			"Run eeeeeeee already solved v4 with these options.",
		),
	).toBeVisible();
});

test("a retry refused as stale after a lost answer, whose runs cannot then be read, is reported once and the next Solve solves the version the network now has", async () => {
	// Arrange
	let runsDown = false;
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
	runsAnswer(
		noAnswer,
		() => {
			runsDown = true;
			versionId = "id6";
			return refused("/problems/precondition-failed", 412)();
		},
		queued,
	);
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await dialog.findByRole("alert");
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Whether the solve started could not be confirmed.",
	);
	expect(sent[1]?.key).toBe(sent[0]?.key);

	// Act
	runsDown = false;
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(3));
	expect(sent[2]?.ifMatch).toBe('"id6"');
});

const settle = () =>
	act(() => new Promise((resolve) => setTimeout(resolve, 50)));

test("a solve sends run_started with the framework lower-cased and saved_first no", async () => {
	// Arrange
	const track = startUserpilot();
	runsAnswer(queued);
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"run_started",
			{
				framework: "pypsa",
				saved_first: "no",
				method: "optimize",
				first_run: "yes",
				solver: "highs",
				advanced_changed: 0,
				network_size: "1k_10k",
			},
		],
	]);
});

test("a solve the server refuses sends no run_started", async () => {
	// Arrange
	const track = startUserpilot();
	runsAnswer(refused("/problems/invalid-solve-params", 422));
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await dialog.findByText("Refused.");
	await settle();
	expect(track).not.toHaveBeenCalled();
});

test("a solve whose answer was lost sends run_started once, then run_ended as the run it started was already finished, when it is claimed", async () => {
	// Arrange
	const track = startUserpilot();
	runsAnswer(() => {
		listed = [solved("r1", "id5", { failure_reason: null })];
		return HttpResponse.error();
	});
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await dialog.findByRole("alert");
	await settle();
	expect(track).not.toHaveBeenCalled();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"run_started",
			{
				framework: "pypsa",
				saved_first: "no",
				method: "optimize",
				first_run: "yes",
				solver: "highs",
				advanced_changed: 0,
				network_size: "1k_10k",
			},
		],
		["run_ended", { outcome: "succeeded" }],
	]);
});

test("a run a lost solve started, seen live by the runs read anyway, is claimed once", async () => {
	// Arrange
	const track = startUserpilot();
	runsAnswer(() => {
		listed = [
			getGetRunResponseMock({
				id: "r1",
				status: "running",
				method: "optimize",
				solve_params: {},
				network: { project: "gb", name: "zonal", version_id: "id5" },
			}) as Run,
		];
		return HttpResponse.error();
	});
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	await act(async () => opened.refetchQueries());

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	await act(async () => opened.refetchQueries());
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"run_started",
			{
				framework: "pypsa",
				saved_first: "no",
				method: "optimize",
				first_run: "yes",
				solver: "highs",
				advanced_changed: 0,
				network_size: "1k_10k",
			},
		],
	]);
});

test("a lost solve's run seen ending by a poll before the retry claims it sends run_ended once", async () => {
	// Arrange
	const track = startUserpilot();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		http.post("*/projects/:project/networks/:name/runs", async () => {
			await answered;
			return HttpResponse.error();
		}),
	);
	const dialog = await openSolve();
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));
	listed = [solved("r1", "id5", { status: "running", failure_reason: null })];
	await act(async () => opened.refetchQueries());
	listed = [solved("r1", "id5", { failure_reason: null })];
	await act(async () => opened.refetchQueries());
	answer();
	await dialog.findByRole("alert");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	await settle();
	const tracked = (name: string) =>
		track.mock.calls.filter(([event]) => event === name);
	expect(tracked("run_started")).toHaveLength(1);
	expect(tracked("run_ended")).toEqual([
		["run_ended", { outcome: "succeeded" }],
	]);
});

test("a solve answered with a run that already failed sends run_started, then run_ended once", async () => {
	// Arrange
	const track = startUserpilot();
	runsAnswer(() => {
		const run = getGetRunResponseMock({
			id: "r1",
			status: "failed",
			failure_reason: "no_solver_found",
			method: "optimize",
			solve_params: { solver: "gurobi" },
			started_at: null,
			finished_at: null,
			network: { project: "gb", name: "zonal", version_id: versionId },
		}) as Run;
		listed = [run];
		return HttpResponse.json(run, { status: 202 });
	});
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Solve zonal?" })).toBeNull(),
	);
	await act(async () => opened.refetchQueries());
	await settle();
	expect(track.mock.calls).toEqual([
		[
			"run_started",
			{
				framework: "pypsa",
				saved_first: "no",
				method: "optimize",
				first_run: "yes",
				solver: "gurobi",
				advanced_changed: 0,
				network_size: "1k_10k",
			},
		],
		["run_ended", { outcome: "failed", reason: "no_solver_found" }],
	]);
});

const AFTER_THE_SOLVE = {
	group: { slug: "after-solve", label: "After the solve" },
	writes_inputs: true,
	default: false,
} as const;

function fixMethods() {
	const [optimize, pf] = METHODS as [RunMethod, RunMethod];
	return [
		{
			...optimize,
			options: [
				...optimize.options,
				option("fix_optimal_capacities", "boolean", {
					label: "Fix optimal capacities",
					description: "Fix each extendable capacity at its optimum.",
					...AFTER_THE_SOLVE,
				}),
				option("fix_optimal_dispatch", "boolean", {
					label: "Fix optimal dispatch",
					...AFTER_THE_SOLVE,
				}),
			],
		},
		pf,
		{
			...method("fix_optimal_capacities", "Fix optimal capacities", []),
			writes: "inputs",
			is_offered: false,
		},
		{
			...method("fix_optimal_dispatch", "Fix optimal dispatch", []),
			writes: "inputs",
			is_offered: false,
		},
	] as RunMethod[];
}

function lastRun(run: Partial<Run>) {
	server.use(
		getListRunsMockHandler({
			items: [
				getGetRunResponseMock({
					id: "r0",
					status: "succeeded",
					...run,
				}) as Run,
			],
			total: 1,
			limit: 1,
			offset: 0,
		}),
	);
}

test("the Method list leaves out the methods the server does not offer", async () => {
	// Arrange
	server.use(getListFrameworkMethodsMockHandler({ items: fixMethods() }));
	const dialog = await openSolve();

	// Act
	await userEvent.click(dialog.getByRole("combobox", { name: "Method" }));

	// Assert
	const offered = (await screen.findAllByRole("option")).map(
		(each) => each.textContent,
	);
	expect(offered).toEqual(["Optimize", "Power flow"]);
});

test("the form opens on the first offered method when the last run's method is not offered", async () => {
	// Arrange
	server.use(getListFrameworkMethodsMockHandler({ items: fixMethods() }));
	lastRun({ method: "fix_optimal_capacities", solve_params: {} });

	// Act
	const dialog = await openSolveWith("Method");

	// Assert
	expect(dialog.getByRole("combobox", { name: "Method" })).toHaveTextContent(
		"Optimize",
	);
});

test("the options After the solve are tick boxes above Advanced, and a tick is sent", async () => {
	// Arrange
	runsAnswer(queued);
	server.use(getListFrameworkMethodsMockHandler({ items: fixMethods() }));
	const dialog = await openSolve();
	const after = dialog.getByRole("group", { name: "After the solve" });
	const capacities = within(after).getByRole("checkbox", {
		name: "Fix optimal capacities",
	});
	const advanced = dialog.getByRole("button", { name: /^Advanced/ });

	// Act
	await userEvent.click(capacities);
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	expect(
		within(after).getByRole("checkbox", { name: "Fix optimal dispatch" }),
	).not.toBeChecked();
	expect(within(after).queryByText("fix_optimal_capacities")).toBeNull();
	expect(dialog.queryByText("solver")).toBeNull();
	expect(
		after.compareDocumentPosition(advanced) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(advanced).toHaveAccessibleName("Advanced");
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.body).toEqual({
		solve_params: { fix_optimal_capacities: true },
	});
});

test("the ticks open clear after a run that ticked them, while its other options carry over", async () => {
	// Arrange
	server.use(getListFrameworkMethodsMockHandler({ items: fixMethods() }));
	lastRun({
		method: "optimize",
		solve_params: {
			algorithm: "ipm",
			fix_optimal_capacities: true,
			fix_optimal_dispatch: true,
		},
	});

	// Act
	const dialog = await openSolve();

	// Assert
	expect(dialog.getByRole("combobox", { name: "Algorithm" })).toHaveTextContent(
		"Interior point (ipm)",
	);
	expect(
		dialog.getByRole("checkbox", { name: "Fix optimal capacities" }),
	).not.toBeChecked();
	expect(
		dialog.getByRole("checkbox", { name: "Fix optimal dispatch" }),
	).not.toBeChecked();
});

test("a solve sends how it was set up: its method and which fixes were ticked", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(getListFrameworkMethodsMockHandler({ items: fixMethods() }));
	runsAnswer(() => {
		const run = getGetRunResponseMock({
			id: "r1",
			status: "queued",
			method: "optimize",
			solve_params: sent.at(-1)?.body?.solve_params ?? {},
			network: { project: "gb", name: "zonal", version_id: versionId },
		}) as Run;
		listed = [run];
		return HttpResponse.json(run, { status: 202 });
	});
	const dialog = await openSolve();
	await userEvent.click(
		dialog.getByRole("checkbox", { name: "Fix optimal capacities" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await settle();
	expect(track.mock.calls.filter(([event]) => event === "run_started")).toEqual(
		[
			[
				"run_started",
				expect.objectContaining({
					method: "optimize",
					fix_capacities: "yes",
					fix_dispatch: "no",
				}),
			],
		],
	);
});

test("a run that ticked a fix ends the chain the repeat check walks back", async () => {
	// Arrange
	server.use(getListFrameworkMethodsMockHandler({ items: fixMethods() }));
	listed = [
		solved("cccccccc-0000", "id4", {
			output_version_id: "id5",
			solve_params: { fix_optimal_dispatch: true },
		}),
		solved("aaaaaaaa-0000", "id4"),
	];

	// Act
	const dialog = await openSolve();

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Solve" })).toBeEnabled(),
	);
	expect(dialog.queryByText(/already solved/)).toBeNull();
});

test("a run that ticked a fix still matches a repeat on its own version with the same ticks", async () => {
	// Arrange
	server.use(getListFrameworkMethodsMockHandler({ items: fixMethods() }));
	listed = [
		solved("cccccccc-0000", "id5", {
			solve_params: { fix_optimal_dispatch: true },
		}),
	];
	const dialog = await openSolve();

	// Act
	await userEvent.click(
		dialog.getByRole("checkbox", { name: "Fix optimal dispatch" }),
	);

	// Assert
	expect(
		await dialog.findByText(
			"Run cccccccc already solved v5 with these options.",
		),
	).toBeVisible();
});

function optimizeWith(...extra: SolveOption[]) {
	const [optimize, ...others] = fixMethods() as [RunMethod, ...RunMethod[]];
	return [{ ...optimize, options: [...optimize.options, ...extra] }, ...others];
}

test("only a boolean option of the after-solve group is a tick box", async () => {
	// Arrange
	server.use(
		getListFrameworkMethodsMockHandler({
			items: optimizeWith(
				option("fix_mode", "string", {
					label: "Fix mode",
					allowed_values: [
						{ value: "all", label: null },
						{ value: "some", label: null },
					],
					...AFTER_THE_SOLVE,
					default: "all",
				}),
			),
		}),
	);

	// Act
	const dialog = await openSolve();

	// Assert
	const after = within(dialog.getByRole("group", { name: "After the solve" }));
	expect(after.getAllByRole("checkbox")).toHaveLength(2);
	expect(after.queryByRole("checkbox", { name: "Fix mode" })).toBeNull();
	expect(after.queryByRole("combobox", { name: "Fix mode" })).toBeNull();
});

test("a boolean of the after-solve group with no default is not a tick box", async () => {
	// Arrange
	server.use(
		getListFrameworkMethodsMockHandler({
			items: optimizeWith(
				option("fix_unset", "boolean", {
					label: "Fix unset",
					...AFTER_THE_SOLVE,
					default: null,
				}),
			),
		}),
	);

	// Act
	const dialog = await openSolve();

	// Assert
	expect(dialog.queryByRole("checkbox", { name: "Fix unset" })).toBeNull();
});

test("a fix sent as false does not end the chain the repeat check walks back", async () => {
	// Arrange
	server.use(
		getListFrameworkMethodsMockHandler({
			items: optimizeWith(
				option("fix_unset", "boolean", {
					label: "Fix unset",
					...AFTER_THE_SOLVE,
					default: null,
				}),
			),
		}),
	);
	listed = [
		solved("cccccccc-0000", "id4", {
			output_version_id: "id5",
			solve_params: { fix_unset: false },
		}),
		solved("aaaaaaaa-0000", "id4"),
	];

	// Act
	const dialog = await openSolve();

	// Assert
	expect(
		await dialog.findByText(
			"Run aaaaaaaa already solved v4 with these options.",
		),
	).toBeVisible();
});

test("a failed run that ticked a fix does not end the chain the repeat check walks back", async () => {
	// Arrange
	server.use(getListFrameworkMethodsMockHandler({ items: fixMethods() }));
	listed = [
		solved("cccccccc-0000", "id4", {
			status: "failed",
			output_version_id: "id5",
			solve_params: { fix_optimal_dispatch: true },
		}),
		solved("aaaaaaaa-0000", "id4"),
	];

	// Act
	const dialog = await openSolve();

	// Assert
	expect(
		await dialog.findByText(
			"Run aaaaaaaa already solved v4 with these options.",
		),
	).toBeVisible();
});

test("the form opens on the first offered method when the server lists one it does not offer first", async () => {
	// Arrange
	const [optimize, pf, hidden] = fixMethods() as [
		RunMethod,
		RunMethod,
		RunMethod,
	];
	server.use(
		getListFrameworkMethodsMockHandler({ items: [hidden, optimize, pf] }),
	);

	// Act
	const dialog = await openSolveWith("Method");

	// Assert
	expect(dialog.getByRole("combobox", { name: "Method" })).toHaveTextContent(
		"Optimize",
	);
});
