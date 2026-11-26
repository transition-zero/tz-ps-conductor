import { useQuery } from "@tanstack/react-query";
import type { Constraint } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { networkOverviewQueryOptions } from "@/features/networks/utils";

const NONE: Constraint[] = [];

/** The network's custom constraints at `version`; undefined until read, and for a framework that takes none. */
export function useCustomConstraints(
	project: string,
	name: string,
	version: string | null,
): Constraint[] | undefined {
	const network = useQuery(
		networkOverviewQueryOptions(project, name, version ?? undefined),
	);
	const framework = network.data?.framework ?? "";
	const supported = useQuery({
		...getGetFrameworkQueryOptions(framework),
		enabled: framework !== "",
	}).data?.supports_constraints;
	return supported === true ? (network.data?.constraints ?? NONE) : undefined;
}
