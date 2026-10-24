import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useDraft } from "#/features/components/use-draft";
import { frameworkName } from "#/features/frameworks/framework-name";
import { isInFlight } from "#/features/runs/run-format";
import type { Network } from "#/sdk/generated/model/network";
import type { Run } from "#/sdk/generated/model/run";
import { getListFrameworksQueryOptions } from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { Skeleton } from "#/ui/components/skeleton";
import {
	announceLanding,
	changedSinceRun,
	LatestRunPill,
	latestRunQueryOptions,
	RunStatusUnavailablePill,
	recordStartedRun,
} from "./latest-run";
import { NetworkActions } from "./network-actions";
import { RunNetworkButton } from "./run-network";

export function NetworkButtons({ network }: { network: Network }) {
	const queryClient = useQueryClient();
	const { project, name } = network;
	const latestRuns = useQuery(latestRunQueryOptions(project, name));
	const frameworks = useQuery(getListFrameworksQueryOptions());
	const draft = useDraft(project, name);
	const latest = latestRuns.data?.items[0];
	const navigate = useNavigate();
	// A toast is for a landing seen happen here, not for a run that had already
	// finished when the page opened.
	const seen = useRef<Run | undefined>(undefined);
	useEffect(() => {
		const before = seen.current;
		seen.current = latest;
		if (
			latest !== undefined &&
			before?.id === latest.id &&
			isInFlight(before) &&
			!isInFlight(latest)
		) {
			announceLanding(
				queryClient,
				(id) => void navigate({ to: "/runs/$id", params: { id } }),
				project,
				name,
				latest,
			);
		}
	}, [latest, queryClient, navigate, project, name]);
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
					changed={changedSinceRun(
						latest,
						network.version_id,
						draft !== undefined,
					)}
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
