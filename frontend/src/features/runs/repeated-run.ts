import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import type { RunCreateSolveParams } from "@tz-ps-conductor/sdk/generated/model/runCreateSolveParams";
import type { RunMethod } from "@tz-ps-conductor/sdk/generated/model/runMethod";
import type { SolveOption } from "@tz-ps-conductor/sdk/generated/model/solveOption";
import {
	getListRunsQueryKey,
	listRuns,
} from "@tz-ps-conductor/sdk/generated/runs/runs";

const RUNS_PER_PAGE = 200;

export const ALL_RUNS = "all";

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
// method writes inputs ends the chain, since its version's inputs are its own.
function solvedInputs(
	methods: readonly RunMethod[],
	runs: readonly Run[],
	version: string,
	resultsRunId: string | null | undefined,
): Set<string> {
	const writesInputs = new Set(
		methods
			.filter((method) => method.writes === "inputs")
			.map((method) => method.name),
	);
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
				!writesInputs.has(run.method)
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
