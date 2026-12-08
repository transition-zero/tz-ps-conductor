import { useQuery } from "@tanstack/react-query";
import { getListFrameworkSolveOptionsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { findSolverOption, valueLabelOf } from "@/features/runs/utils";

const PYPSA = "pypsa";
const HIGHS = "highs";

/** What this server calls the HiGHS solver it comes with: "TZ-HiGHS" where it installs
 * TransitionZero's build of HiGHS. The plain name stands in until the read lands and for a
 * server that installs no PyPSA.
 *
 * @example
 * const name = useHighsName(); // "TZ-HiGHS"
 */
export function useHighsName(): string {
	const { data } = useQuery(getListFrameworkSolveOptionsQueryOptions(PYPSA));
	const solver = findSolverOption(data?.items ?? []);
	const named = solver === undefined ? HIGHS : valueLabelOf(solver, HIGHS);
	// valueLabelOf answers the bare value where the server names nothing.
	return named === HIGHS ? "HiGHS" : named;
}
