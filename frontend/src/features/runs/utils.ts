import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { hashKey, type QueryClient, queryOptions } from "@tanstack/react-query";
import type {
	ExtendedFloat,
	Run,
	RunCreateSolveParams,
	RunMethod,
	RunPage,
	SolveOption,
	SolveOptionCondition,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListAllNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListFrameworkMethodsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	getGetRunQueryOptions,
	getListRunsQueryKey,
	getListRunsQueryOptions,
	listRuns,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	RECENT_RUNS,
	RUN_POLL_MS,
	UNSET_OPTION_VALUE,
} from "@/features/runs/constants";
import { isClientError, problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";

const RUNS_PER_PAGE = 200;

export function isInFlight(
	run: Run | undefined,
): run is Run & { status: "queued" | "running" } {
	return run?.status === "queued" || run?.status === "running";
}

/**
 * Whether a run is left over from a network the server no longer holds, so nothing it
 * points at still exists. A run that is still solving is not one, so a user watching a
 * solve still sees it end.
 */
export const isWithoutItsNetwork = (run: Run) =>
	run.is_network_absent && !isInFlight(run);

/**
 * Whether `run` ended since the read `before`: in flight then, or absent then and newer
 * than every run it held. A run can start and end between two reads. An older one
 * absent then is a run a delete brought into the page, and it ended long ago.
 */
export function hasEndedSince(before: readonly Run[], run: Run) {
	if (isInFlight(run)) return false;
	const was = before.find((each) => each.id === run.id);
	if (was !== undefined) return isInFlight(was);
	const submitted = Date.parse(run.submitted_at);
	return before.every((each) => Date.parse(each.submitted_at) < submitted);
}

export const isPartlyConverged = (run: Run) =>
	run.status === "succeeded" &&
	run.warnings.some(({ type }) => type === "pf-not-converged");

/** The one toast a run's ending shows, however many places announce it. */
export const solveToastId = (runId: string) => `solve-${runId}`;

// Kept per query client, so a fresh client (each test) starts with none announced.
const announcedRuns = new WeakMap<QueryClient, Set<string>>();

/**
 * Claims the announcement of a run's ending: true the first time it is asked for a
 * run, so its toast shows once though it was closed before another place saw it end.
 */
export function claimAnnouncement(queryClient: QueryClient, runId: string) {
	const announced = announcedRuns.get(queryClient) ?? new Set<string>();
	announcedRuns.set(queryClient, announced);
	if (announced.has(runId)) return false;
	announced.add(runId);
	return true;
}

export const refreshAfterRun = (queryClient: QueryClient) =>
	Promise.all(
		[getListProjectsQueryKey()[0], getListAllNetworksQueryKey()[0]].map(
			(path) => invalidatePath(queryClient, path),
		),
	);

export const hasSettled = (was: readonly Run[] = [], now: readonly Run[]) =>
	was.some(
		(run) =>
			isInFlight(run) &&
			!now.some((each) => each.id === run.id && isInFlight(each)),
	);

// A run can start and end between two reads, so a new run counts whatever its status.
const findNewRuns = (was: readonly Run[] | undefined, now: readonly Run[]) =>
	was === undefined
		? []
		: now.filter((run) => !was.some((each) => each.id === run.id));

const runsRefetchInterval = ({
	state,
}: {
	state: { data?: RunPage; error: unknown };
}) =>
	state.data?.items.some(isInFlight) === true && !isClientError(state.error)
		? RUN_POLL_MS
		: false;

export const runQueryOptions = (id: string) =>
	queryOptions({
		...getGetRunQueryOptions(id),
		refetchInterval: ({ state }) =>
			isInFlight(state.data) && !isClientError(state.error)
				? RUN_POLL_MS
				: false,
	});

export const latestRunQueryOptions = (project: string, network: string) =>
	queryOptions({
		...getListRunsQueryOptions({ project, network, limit: 1 }),
		refetchInterval: runsRefetchInterval,
	});

/**
 * The network's newest runs, read often enough to find one still live among them.
 */
export const recentRunsQueryOptions = (project: string, network: string) => {
	const params = { project, network, limit: RECENT_RUNS };
	return queryOptions({
		queryKey: getListRunsQueryKey(params),
		queryFn: async ({ client, queryKey, signal }) => {
			const was = client.getQueryData<RunPage>(queryKey)?.items;
			const page = await listRuns(params, { signal });
			if (hasSettled(was, page.items)) {
				void refreshAfterRun(client);
				void client.invalidateQueries({
					queryKey: networkRunsQueryOptions(project, network).queryKey,
					exact: true,
				});
			}
			return page;
		},
		refetchInterval: runsRefetchInterval,
	});
};

/**
 * The newest runs on any network, for the activity tray. `GET /runs` has no status
 * filter, so a run in flight beyond these is not seen. `polls` keeps the read going with
 * no run in flight, for a server whose MCP client can start one at any time.
 */
export const activityRunsQueryOptions = (polls = false) => {
	const params = { limit: RUNS_PER_PAGE };
	return queryOptions({
		queryKey: getListRunsQueryKey(params),
		queryFn: async ({ client, queryKey, signal }) => {
			const was = client.getQueryData<RunPage>(queryKey)?.items;
			const page = await listRuns(params, { signal });
			const newRuns = findNewRuns(was, page.items);
			if (
				hasSettled(was, page.items) ||
				newRuns.some((run) => !isInFlight(run))
			)
				void refreshAfterRun(client);
			// Not this read: an invalidation of a read in flight cancels it and reads again.
			if (newRuns.length > 0)
				void client.invalidateQueries({
					queryKey: getListRunsQueryKey(),
					predicate: (query) => query.queryHash !== hashKey(queryKey),
				});
			return page;
		},
		staleTime: 0,
		retry: false,
		networkMode: "always",
		// The desktop app notifies of a solve that ends while its window is hidden.
		refetchIntervalInBackground: window.desktop?.notifications !== undefined,
		// A read that failed is tried again, so the tray can say when it cannot check.
		refetchInterval: ({ state }) =>
			!isClientError(state.error) &&
			(polls ||
				state.error !== null ||
				state.data?.items.some(isInFlight) === true)
				? RUN_POLL_MS
				: false,
	});
};

// Runs may overlap, and the list is newest first.
export const liveOrLatest = (runs: readonly Run[] = []) =>
	runs.find(isInFlight) ?? runs[0];

export const frameworkMethodsQueryOptions = (framework: string) =>
	getListFrameworkMethodsQueryOptions(framework, { descriptions: true });

export interface RawRow {
	id: string;
	key: string;
	value: string;
}

export type ChoiceValue = string | boolean | RawRow[];

export type SolveChoice = Record<string, ChoiceValue>;

export type Control = "switch" | "select" | "text" | "number" | "rows";

/** What the server names this value of the option, or the value itself when it names
 * nothing.
 *
 * @example
 * valueLabelOf(solverOption, "highs"); // "TZ-HiGHS"
 */
export function valueLabelOf(
	option: SolveOption | undefined,
	value: string,
): string {
	const choice = option?.allowed_values?.find((each) => each.value === value);
	return choice?.label ?? value;
}

export function controlOf(option: SolveOption): Control {
	switch (option.value_type) {
		case "boolean":
			return option.default == null ? "select" : "switch";
		case "string":
			return option.allowed_values == null ? "text" : "select";
		case "integer":
		case "number":
			return "number";
		case "mapping":
			return "rows";
	}
}

const SHOWN_WHOLE = 6;

const SOLVER_OPTIONS = ["solver", "backend"];

// Drawn above Advanced by name: their groups are the framework's and HiGHS's, like the
// options under it.
const TOP_OPTIONS = [...SOLVER_OPTIONS, "algorithm"];

/** The option naming the solver, which PyPSA calls `solver` and Calliope calls `backend`.
 *
 * @example
 * findSolverOption(calliopeMethod.options)?.name; // "backend"
 */
export function findSolverOption(
	options: readonly SolveOption[],
): SolveOption | undefined {
	return options.find((option) => SOLVER_OPTIONS.includes(option.name));
}

// Its booleans are drawn as tick boxes above Advanced, matched by the group's slug as
// TOP_OPTIONS are by name.
const AFTER_SOLVE_GROUP = "after-solve";

const isAfter = (option: SolveOption) =>
	option.group.slug === AFTER_SOLVE_GROUP && controlOf(option) === "switch";

export function layOutOptions(options: readonly SolveOption[]) {
	const after = options.filter(isAfter);
	const others = options.filter((option) => !isAfter(option));
	const isTop = (option: SolveOption) => TOP_OPTIONS.includes(option.name);
	if (!others.some(isTop) && others.length <= SHOWN_WHOLE) {
		return { top: [], after, rest: others, advanced: false };
	}
	const rest = others.filter((option) => !isTop(option));
	const groups = optionGroups(rest).map(({ slug }) => slug);
	const group = (option: SolveOption) => groups.indexOf(option.group.slug);
	const rank = (option: SolveOption) => CONTROL_RANK[controlOf(option)];
	return {
		top: others.filter(isTop),
		after,
		rest: [...rest].sort((a, b) => group(a) - group(b) || rank(a) - rank(b)),
		advanced: true,
	};
}

const CONTROL_RANK: Record<Control, number> = {
	text: 0,
	number: 0,
	select: 0,
	switch: 1,
	rows: 2,
};

/**
 * The options ticked in `params` that change the inputs once the solve succeeds, in the
 * method's order.
 */
export function chosenFixes(
	method: RunMethod | undefined,
	params: Record<string, unknown>,
): SolveOption[] {
	return (method?.options ?? []).filter(
		(option) =>
			option.writes_inputs && (params[option.name] ?? option.default) === true,
	);
}

/** `params` less the options that change the inputs, which a run chooses afresh. */
export const withoutFixes = (
	options: readonly SolveOption[],
	params: Record<string, unknown>,
) =>
	Object.fromEntries(
		Object.entries(params).filter(
			([name]) =>
				!options.some((option) => option.name === name && option.writes_inputs),
		),
	);

/**
 * The groups the options are listed under, in the order they first appear.
 */
export function optionGroups(options: readonly SolveOption[]) {
	return [
		...new Map(
			options.map((option) => [option.group.slug, option.group]),
		).values(),
	];
}

function shownValue(option: SolveOption, sent: unknown): ChoiceValue {
	const kind = controlOf(option);
	// A typed value at its default, sent or not, shows the default as its placeholder.
	const value =
		kind === "text" || kind === "number"
			? sent === option.default
				? undefined
				: sent
			: (sent ?? option.default);
	switch (kind) {
		case "rows":
			return value != null && typeof value === "object"
				? Object.entries(value).map(([key, each]) => ({
						id: crypto.randomUUID(),
						key,
						value: String(each),
					}))
				: [];
		case "switch":
			return value === true;
		default:
			return value == null ? UNSET_OPTION_VALUE : String(value);
	}
}

export function choiceFor(
	options: readonly SolveOption[],
	params: Record<string, unknown> = {},
): SolveChoice {
	return Object.fromEntries(
		options.map((option) => [
			option.name,
			shownValue(option, params[option.name]),
		]),
	);
}

const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

function rawValue(text: string): string | number | boolean {
	const trimmed = text.trim();
	if (trimmed === "true" || trimmed === "false") {
		return trimmed === "true";
	}
	const number = Number(trimmed);
	return DECIMAL.test(trimmed) && Number.isFinite(number) ? number : trimmed;
}

function parse(option: SolveOption, value: ChoiceValue): unknown {
	if (typeof value === "boolean") {
		return value;
	}
	if (Array.isArray(value)) {
		const rows = value.filter((row) => row.key.trim() !== "");
		return rows.length === 0
			? undefined
			: Object.fromEntries(
					rows.map((row) => [row.key.trim(), rawValue(row.value)]),
				);
	}
	const text = value.trim();
	if (text === UNSET_OPTION_VALUE) {
		return undefined;
	}
	switch (option.value_type) {
		case "boolean":
			return text === "true";
		case "integer":
		case "number":
			return Number(text);
		default:
			return value;
	}
}

export function blockingCondition(
	option: SolveOption,
	options: readonly SolveOption[],
	choice: SolveChoice,
): SolveOptionCondition | undefined {
	return option.applies_when?.find((condition) => {
		const other = options.find((each) => each.name === condition.option);
		const chosen = other && choice[other.name];
		const current =
			other === undefined || chosen === undefined
				? undefined
				: (parse(other, chosen) ?? other.default);
		return !condition.values.some((value) => value === current);
	});
}

export function problemOfChoice(
	option: SolveOption,
	value: ChoiceValue,
	i18n: I18n,
): string | undefined {
	if (Array.isArray(value)) {
		const names = value.map((row) => row.key.trim());
		if (value.some((row, at) => names[at] === "" && row.value.trim() !== "")) {
			return i18n._(msg`Name each option.`);
		}
		if (value.some((row, at) => names[at] !== "" && row.value.trim() === "")) {
			return i18n._(msg`Give each option a value.`);
		}
		const named = names.filter((name) => name !== "");
		return new Set(named).size < named.length
			? i18n._(msg`Name each option once.`)
			: undefined;
	}
	if (typeof value === "boolean" || controlOf(option) !== "number") {
		return undefined;
	}
	const text = value.trim();
	if (text === "") {
		return undefined;
	}
	const number = Number(text);
	if (!DECIMAL.test(text) || !Number.isFinite(number)) {
		return i18n._(msg`Enter a number.`);
	}
	if (option.value_type === "integer" && !Number.isInteger(number)) {
		return i18n._(msg`Enter a whole number.`);
	}
	if (option.minimum != null && number < option.minimum) {
		const minimum = i18n.number(option.minimum);
		return i18n._(msg`At least ${minimum}.`);
	}
	return undefined;
}

export function solveParams(
	options: readonly SolveOption[],
	choice: SolveChoice,
): RunCreateSolveParams | undefined {
	const params: RunCreateSolveParams = {};
	for (const option of options) {
		const chosen = choice[option.name];
		if (
			chosen === undefined ||
			blockingCondition(option, options, choice) !== undefined
		) {
			continue;
		}
		const value = parse(option, chosen);
		if (value !== undefined && value !== option.default) {
			params[option.name] = value;
		}
	}
	return Object.keys(params).length === 0 ? undefined : params;
}

export function solveRefusal(
	error: unknown,
	options: readonly SolveOption[],
): { fields: Record<string, string>; form?: string } | undefined {
	const problem = problemOf(error);
	if (problem?.type !== "/problems/invalid-solve-params") {
		return undefined;
	}
	const mapping: { fields: Record<string, string>; form?: string } = {
		fields: {},
	};
	for (const { location, message } of problem.errors ?? []) {
		const name = location.replace(/^body\.solve_params\./, "").split(".")[0];
		if (name !== undefined && options.some((option) => option.name === name)) {
			mapping.fields[name] ??= message;
		} else {
			mapping.form ??= message;
		}
	}
	if (Object.keys(mapping.fields).length === 0) {
		mapping.form ??= problem.detail;
	}
	return mapping;
}

export const shortId = (id: string) => id.slice(0, 8);

/**
 * Whole seconds as the run pages write them.
 * @example formatElapsed(121, i18n) // "2m 1s"
 */
export function formatElapsed(seconds: number, i18n: I18n): string {
	const whole = Math.max(0, Math.floor(seconds));
	const h = i18n.number(Math.floor(whole / 3600));
	const m = i18n.number(Math.floor((whole % 3600) / 60));
	const s = i18n.number(whole % 60);
	return whole >= 3600
		? i18n._(msg`${h}h ${m}m`)
		: whole >= 60
			? i18n._(msg`${m}m ${s}s`)
			: i18n._(msg`${s}s`);
}

/**
 * A solve's time, to a tenth of a second under ten seconds.
 * @example formatSolveTime(3.42, i18n) // "3.4s"
 */
export function formatSolveTime(seconds: number, i18n: I18n): string {
	if (Math.round(seconds * 10) >= 100)
		return formatElapsed(Math.max(10, seconds), i18n);
	const s = i18n.number(Math.max(0, seconds), {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
	});
	return i18n._(msg`${s}s`);
}

const SUPERSCRIPT = "⁰¹²³⁴⁵⁶⁷⁸⁹";

const superscript = (exponent: number) =>
	(exponent < 0 ? "⁻" : "") +
	[...String(Math.abs(exponent))]
		.map((digit) => SUPERSCRIPT[Number(digit)])
		.join("");

function nonFinite(value: Exclude<ExtendedFloat, number>, i18n: I18n) {
	return value === "Infinity"
		? "∞"
		: value === "-Infinity"
			? "−∞"
			: i18n._(msg`not a number`);
}

/**
 * An objective in the design's short form: written out below a million, and as a
 * power of ten from a million up or below a thousandth.
 * @example formatObjective(3_930_000, i18n) // "3.93 × 10⁶"
 */
export function formatObjective(value: ExtendedFloat, i18n: I18n): string {
	if (typeof value === "string") return nonFinite(value, i18n);
	const written = Math.abs(Number(value.toPrecision(6)));
	const short = Math.abs(Number(value.toExponential(3)));
	if (written >= 1e6 || (written !== 0 && short < 1e-3)) {
		const [mantissa = "", exponent = "0"] = value.toExponential(3).split("e");
		return `${i18n.number(Number(mantissa), { maximumFractionDigits: 3 }).replace("-", "−")} × 10${superscript(Number(exponent))}`;
	}
	return i18n.number(value, { maximumSignificantDigits: 6 }).replace("-", "−");
}

/** A number with every digit it holds, and no more. */
export function fullNumber(value: number, i18n: I18n): string {
	// The shortest exponent form that reads back as the same number.
	const digits = value.toExponential().split("e")[0]?.replace(/\D/g, "") ?? "";
	return i18n.number(value, {
		maximumSignificantDigits: Math.max(1, digits.length),
	});
}

export function fullObjective(value: ExtendedFloat, i18n: I18n): string {
	return typeof value === "string"
		? nonFinite(value, i18n)
		: fullNumber(value, i18n);
}

const ALL_RUNS = "all";

export function networkRunsQueryOptions(project: string, network: string) {
	return {
		queryKey: [...getListRunsQueryKey({ project, network }), ALL_RUNS],
		queryFn: async () => {
			const runs: Run[] = [];
			let total = Number.POSITIVE_INFINITY;
			while (runs.length < total) {
				const page = await listRuns({
					project,
					network,
					limit: RUNS_PER_PAGE,
					offset: runs.length,
				});
				runs.push(...page.items);
				total = page.items.length === 0 ? 0 : page.total;
			}
			return runs;
		},
		staleTime: 0,
	};
}

// A run authors a new version holding its input and its results, so the version it
// solved, and each run back along that chain, solved the same inputs. A run whose
// method writes inputs, or that succeeded with an option ticked that does, ends the
// chain, since its version's inputs are its own.
function solvedInputs(
	methods: readonly RunMethod[],
	runs: readonly Run[],
	version: string,
	resultsRunId: string | null | undefined,
): Set<string> {
	const writesInputs = (run: Run) => {
		const method = methods.find((each) => each.name === run.method);
		return (
			method?.writes === "inputs" ||
			(run.status === "succeeded" &&
				chosenFixes(method, run.solve_params).length > 0)
		);
	};
	const inputs = new Set([version]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const run of runs) {
			const input = run.network?.version_id;
			const authoredOne =
				run.id === resultsRunId ||
				(run.output_version_id != null && inputs.has(run.output_version_id));
			if (
				input != null &&
				!inputs.has(input) &&
				authoredOne &&
				!writesInputs(run)
			) {
				inputs.add(input);
				grew = true;
			}
		}
	}
	return inputs;
}

function canonical(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(canonical).join(",")}]`;
	}
	if (typeof value === "object" && value !== null) {
		return `{${Object.keys(value)
			.sort()
			.map(
				(key) =>
					`${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
			)
			.join(",")}}`;
	}
	return JSON.stringify(value);
}

// An option left out is solved at its default, so `{}` and `{solver: "highs"}` match.
function effectiveParams(
	options: readonly SolveOption[],
	params: RunCreateSolveParams | undefined,
): string {
	const effective: Record<string, unknown> = { ...params };
	for (const option of options) {
		effective[option.name] ??= option.default;
		if (effective[option.name] == null) {
			delete effective[option.name];
		}
	}
	return canonical(effective);
}

/** Whether two sets of solve options solve alike, an option left out at its default. */
export const sameParams = (
	options: readonly SolveOption[],
	one: RunCreateSolveParams | undefined,
	other: RunCreateSolveParams | undefined,
) => effectiveParams(options, one) === effectiveParams(options, other);

// A run read the results of the run that wrote its input version. A version no listed
// run wrote, such as a saved one that kept its results, tells nothing, so it is no match.
function readSameResults(
	runs: readonly Run[],
	earlier: Run,
	resultsRunId: string | null | undefined,
): boolean {
	const written = runs.find(
		(run) =>
			run.output_version_id != null &&
			run.output_version_id === earlier.network?.version_id,
	);
	return written !== undefined && written.id === resultsRunId;
}

export function repeatedRun(
	methods: readonly RunMethod[],
	runs: readonly Run[],
	network: { version_id?: string | null; results_run_id?: string | null },
	method: RunMethod,
	params: RunCreateSolveParams | undefined,
): Run | undefined {
	if (network.version_id == null) {
		return undefined;
	}
	const inputs = solvedInputs(
		methods,
		runs,
		network.version_id,
		network.results_run_id,
	);
	const chosen = effectiveParams(method.options, params);
	const readsResults = method.preconditions.includes("has_results");
	return runs.find(
		(run) =>
			run.status === "succeeded" &&
			run.method === method.name &&
			run.network?.version_id != null &&
			inputs.has(run.network.version_id) &&
			effectiveParams(method.options, run.solve_params) === chosen &&
			(!readsResults || readSameResults(runs, run, network.results_run_id)),
	);
}
