import { useQuery } from "@tanstack/react-query";
import type { Run, RunMethod } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { chosenFixes } from "@/features/runs/utils";

const FIX_APPLIED = "fix_applied:";

// What Python's `splitlines()` breaks on, and the NUL no text may store.
const LINE_BREAKS = "\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029\0";

// Python's `str.strip()`, whose whitespace is not JavaScript's `trim()`.
const SPACE =
	"[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const EDGE_SPACE = new RegExp(`^${SPACE}+|${SPACE}+$`, "g");

// The server's rule: a version title carries the noun on one line.
function fixNoun(recorded: unknown) {
	if (typeof recorded !== "string") return undefined;
	const noun = recorded.replace(EDGE_SPACE, "");
	return noun === "" || [...noun].some((each) => LINE_BREAKS.includes(each))
		? undefined
		: noun;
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
	const enabled =
		run.status === "succeeded" && versionId != null && ticked.length > 0;
	const read = useQuery({
		...getGetNetworkQueryOptions(project, name, { version: versionId ?? "" }),
		staleTime: Number.POSITIVE_INFINITY,
		enabled,
	});
	const metadata = read.data?.metadata;
	const fixed = ticked.flatMap((option) => {
		const noun = fixNoun(metadata?.[`${FIX_APPLIED}${option.name}`]);
		return noun === undefined ? [] : [{ option, noun }];
	});
	const unapplied = ticked.filter(
		(option) => !fixed.some((each) => each.option === option),
	);
	return { fixed, unapplied, pending: enabled && read.isLoading };
}
