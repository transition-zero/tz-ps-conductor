import { useQuery } from "@tanstack/react-query";
import type { Run, RunMethod } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { chosenFixes } from "@/features/runs/utils";

const FIX_APPLIED = "fix_applied:";

const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/;

// The server's rule: a version title carries the noun on one line.
function fixNoun(recorded: unknown) {
	if (typeof recorded !== "string") return undefined;
	const noun = recorded.trim();
	return noun === "" || LINE_BREAK.test(noun) ? undefined : noun;
}

/**
 * The fixes a run ticked and applied, each with the noun the solver recorded for it,
 * read from the version the run wrote, and those it ticked that changed nothing
 * (`unapplied`). `pending` holds while that record is read; a read that failed names no
 * fix.
 */
export function useAppliedFixes(
	run: Run,
	method: RunMethod | undefined,
	project: string,
	name: string,
) {
	const ticked = chosenFixes(method, run.solve_params);
	const versionId = run.output_version_id;
	const read = useQuery({
		...getGetNetworkQueryOptions(project, name, { version: versionId ?? "" }),
		staleTime: Number.POSITIVE_INFINITY,
		enabled:
			run.status === "succeeded" && versionId != null && ticked.length > 0,
	});
	const metadata = read.data?.metadata;
	const fixed = ticked.flatMap((option) => {
		const noun = fixNoun(metadata?.[`${FIX_APPLIED}${option.name}`]);
		return noun === undefined ? [] : [{ option, noun }];
	});
	const unapplied = ticked.filter(
		(option) => !fixed.some((each) => each.option === option),
	);
	return { fixed, unapplied, pending: read.isLoading };
}
