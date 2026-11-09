import type { Run } from "#/sdk/generated/model/run";
import type { RunCreateSolveParams } from "#/sdk/generated/model/runCreateSolveParams";
import type { SolveOption } from "#/sdk/generated/model/solveOption";
import { getListRunsQueryKey, listRuns } from "#/sdk/generated/runs/runs";

const RUNS_PER_PAGE = 200;
const MAX_RUN_PAGES = 10;

export function networkRunsQueryOptions(project: string, network: string) {
	return {
		queryKey: [...getListRunsQueryKey({ project, network }), "all"],
		queryFn: async () => {
			const runs: Run[] = [];
			for (let page = 0; page < MAX_RUN_PAGES; page++) {
				const { items, total } = await listRuns({
					project,
					network,
					limit: RUNS_PER_PAGE,
					offset: page * RUNS_PER_PAGE,
				});
				runs.push(...items);
				if ((page + 1) * RUNS_PER_PAGE >= total) {
					break;
				}
			}
			return runs;
		},
		staleTime: 0,
	};
}

// A run authors a new version holding its input and its results, so the version it
// solved, and each run back along that chain, solved the same inputs.
function solvedInputs(
	runs: readonly Run[],
	version: string,
	resultsRunId: string | null | undefined,
): Set<string> {
	const inputs = new Set([version]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const run of runs) {
			const input = run.network?.version_id;
			const authoredOne =
				run.id === resultsRunId ||
				(run.output_version_id != null && inputs.has(run.output_version_id));
			if (input != null && !inputs.has(input) && authoredOne) {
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

/** The earlier succeeded run of this version's inputs with the same options, if any. */
export function repeatedRun(
	options: readonly SolveOption[],
	runs: readonly Run[],
	network: { version_id?: string | null; results_run_id?: string | null },
	params: RunCreateSolveParams | undefined,
): Run | undefined {
	if (network.version_id == null) {
		return undefined;
	}
	const inputs = solvedInputs(runs, network.version_id, network.results_run_id);
	const chosen = effectiveParams(options, params);
	return runs.find(
		(run) =>
			run.status === "succeeded" &&
			run.network?.version_id != null &&
			inputs.has(run.network.version_id) &&
			effectiveParams(options, run.solve_params) === chosen,
	);
}
