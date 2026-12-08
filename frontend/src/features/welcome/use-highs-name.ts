import { useQuery } from "@tanstack/react-query";
import { getListFrameworkSolveOptionsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";

const PYPSA = "pypsa";
const SOLVER = "solver";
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
	const solver = data?.items.find((option) => option.name === SOLVER);
	const choice = solver?.allowed_values?.find((each) => each.value === HIGHS);
	return choice?.label ?? "HiGHS";
}
