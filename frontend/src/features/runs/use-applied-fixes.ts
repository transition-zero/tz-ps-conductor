import { useQuery } from "@tanstack/react-query";
import type { Run, RunMethod } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { chosenFixes } from "@/features/runs/utils";

const FIX_APPLIED = "fix_applied:";

/**
 * The fixes a run ticked and applied, each with the noun the solver recorded for it,
 * read from the version the run wrote: a tick that changed nothing is not among them.
 */
export function useAppliedFixes(
	run: Run,
	method: RunMethod | undefined,
	project: string,
	name: string,
) {
	const ticked = chosenFixes(method, run.solve_params);
	const versionId = run.output_version_id;
	const metadata = useQuery({
		...getGetNetworkQueryOptions(project, name, { version: versionId ?? "" }),
		staleTime: Number.POSITIVE_INFINITY,
		enabled:
			run.status === "succeeded" && versionId != null && ticked.length > 0,
	}).data?.metadata;
	return ticked.flatMap((option) => {
		const noun = metadata?.[`${FIX_APPLIED}${option.name}`];
		return typeof noun === "string" ? [{ option, noun }] : [];
	});
}
