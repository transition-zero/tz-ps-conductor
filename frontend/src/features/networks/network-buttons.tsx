import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useDraft } from "#/features/components/use-draft";
import { frameworkName } from "#/features/frameworks/framework-name";
import type { Network } from "#/sdk/generated/model/network";
import { getListFrameworksQueryOptions } from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { Skeleton } from "#/ui/components/skeleton";
import {
	LatestRunPill,
	latestRunQueryOptions,
	RunStatusUnavailablePill,
	ranOnAnotherVersion,
	recordStartedRun,
} from "./latest-run";
import { NetworkActions } from "./network-actions";
import { RunNetworkButton } from "./run-network";

/** A network's framework and run status, with Run and its actions, beside the
 * breadcrumbs of every page about the network. */
export function NetworkButtons({ network }: { network: Network }) {
	const queryClient = useQueryClient();
	const { project, name } = network;
	const latestRuns = useQuery(latestRunQueryOptions(project, name));
	const frameworks = useQuery(getListFrameworksQueryOptions());
	const draft = useDraft(project, name);
	const latest = latestRuns.data?.items[0];
	return (
		<>
			<Badge
				variant="outline"
				render={
					<Link
						to="/frameworks/$framework"
						params={{ framework: network.framework }}
					/>
				}
			>
				{frameworkName(frameworks.data?.items, network.framework)}
			</Badge>
			{latestRuns.isPending ? (
				<Skeleton className="h-6 w-24 rounded-full" />
			) : latestRuns.isError ? (
				<RunStatusUnavailablePill />
			) : (
				<LatestRunPill
					run={latest}
					changed={
						draft !== undefined ||
						(latest !== undefined &&
							ranOnAnotherVersion(latest, network.version_id))
					}
				/>
			)}
			<RunNetworkButton
				project={project}
				network={network}
				latest={latest}
				onStarted={(run) => recordStartedRun(queryClient, project, name, run)}
			/>
			<NetworkActions
				project={project}
				name={name}
				trigger={
					<Button
						variant="outline"
						size="icon-lg"
						aria-label="Network actions"
					/>
				}
			/>
		</>
	);
}
