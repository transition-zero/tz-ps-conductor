import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { runHistoryQueryOptions } from "#/features/networks/latest-run";

// Shown where this version holds no solve and an earlier one does, so the empty output
// columns say where the numbers are.
export function ResultsBanner({
	project,
	network,
	type,
	solved,
}: {
	project: string;
	network: string;
	type: string;
	solved: boolean;
}) {
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	const looking = !solved && isHistoryKept;
	const runs = useQuery({
		...runHistoryQueryOptions(project, network),
		enabled: looking,
	});
	const solvedVersion = runs.data?.items.find(
		(run) => run.status === "succeeded" && run.output_version_id != null,
	)?.output_version_id;
	const version = useQuery({
		...getGetNetworkVersionQueryOptions(project, network, solvedVersion ?? ""),
		enabled: looking && solvedVersion != null,
	});
	if (!looking || solvedVersion == null || version.data === undefined) {
		return null;
	}
	return (
		<div
			role="status"
			className="rounded-lg border bg-card px-2.5 py-2 text-sm"
		>
			Results are for{" "}
			<Link
				to="/projects/$project/networks/$name/components/$type"
				params={{ project, name: network, type }}
				search={{ version: solvedVersion }}
				className="text-link"
			>
				v{version.data.version_number}
			</Link>
		</div>
	);
}
