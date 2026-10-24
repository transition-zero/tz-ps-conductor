import {
	type QueryClient,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { DraftBar } from "#/features/components/draft-bar";
import { useDraft } from "#/features/components/use-draft";
import {
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { frameworkName } from "#/features/frameworks/framework-name";
import { isInFlight } from "#/features/runs/run-format";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { invalidateAll } from "#/lib/invalidate-all";
import type { Run } from "#/sdk/generated/model/run";
import {
	getGetNetworkQueryKey,
	getGetNetworkSeriesIndexQueryOptions,
	getGetNetworkSuspenseQueryOptions,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
	updateNetwork,
	useUpdateNetwork,
} from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkConstraintVocabularyQueryOptions,
	getGetFrameworkQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworksQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { EditableText } from "#/ui/components/editable-text";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { ImportedSummary } from "./imported-summary";
import {
	announceLanding,
	LatestRunPill,
	latestRunQueryOptions,
	RunStatusUnavailablePill,
	ranOnAnotherVersion,
	recordStartedRun,
} from "./latest-run";
import { LatestRunCard } from "./latest-run-card";
import { NetworkActions } from "./network-actions";
import { NetworkComponents } from "./network-components";
import { NetworkConstraints } from "./network-constraints";
import { NetworkHistory } from "./network-history";
import { NetworkTimeAxis } from "./network-time-axis";
import { RunNetworkButton } from "./run-network";

export async function loadNetworkPage(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<void> {
	try {
		const { framework } = await queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(project, name),
		);
		void queryClient.prefetchQuery(
			getListFrameworkComponentTypesQueryOptions(framework),
		);
		void queryClient.prefetchQuery(getGetFrameworkQueryOptions(framework));
		void queryClient.prefetchQuery(
			getGetFrameworkConstraintVocabularyQueryOptions(framework),
		);
		void queryClient.prefetchQuery(
			getListNetworkVersionsQueryOptions(project, name),
		);
		void queryClient.prefetchQuery(
			getGetNetworkSeriesIndexQueryOptions(project, name),
		);
		void queryClient.prefetchQuery(latestRunQueryOptions(project, name));
	} catch (error) {
		throw notFoundFrom(error, { project, network: name });
	}
}

export function NetworkPage({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const queryClient = useQueryClient();
	const { data: network } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, name),
	);
	const networkKey = getGetNetworkQueryKey(project, name);
	const navigate = useNavigate();
	const latestRuns = useQuery(latestRunQueryOptions(project, name));
	const frameworks = useQuery(getListFrameworksQueryOptions());
	const draft = useDraft(project, name);
	const latest = latestRuns.data?.items[0];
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
	// Read when the edit starts: a refresh while the editor is open must not let the
	// draft overwrite a description the person never saw.
	const editedVersion = useRef<string | null | undefined>(undefined);
	const updateNetworkMutation = useUpdateNetwork({
		mutation: {
			mutationFn: ({ project, name, data }) => {
				const versionId = editedVersion.current;
				return updateNetwork(project, name, data, {
					headers: versionId ? { "If-Match": `"${versionId}"` } : {},
				});
			},
		},
	});

	const readersOfTheNetwork = [
		getListNetworkVersionsQueryKey(project, name),
		getListNetworksQueryKey(project),
	];

	const describe = async (description: string) => {
		try {
			const updated = await updateNetworkMutation.mutateAsync({
				project,
				name,
				data: { description },
			});
			queryClient.setQueryData(networkKey, updated);
			void invalidateAll(queryClient, readersOfTheNetwork);
			toast.success(`Changed the description of ${name}.`);
		} catch (error) {
			const problem = readProblem(error);
			if (
				problem !== undefined &&
				problemSlug(problem) === "precondition-failed"
			) {
				toast.error(`${name} changed since you opened it.`, {
					action: {
						label: "Reload",
						onClick: () =>
							void invalidateAll(queryClient, [
								networkKey,
								...readersOfTheNetwork,
							]),
					},
				});
			} else {
				toastProblem(error, "Could not save the description.");
			}
			throw error;
		}
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			{draft !== undefined && (
				<DraftBar
					project={project}
					network={name}
					onRefused={() => {}}
					onGoTo={(refusal) =>
						void navigate({
							to: "/projects/$project/networks/$name/components/$type",
							params: { project, name, type: refusal.entry.type },
						})
					}
				/>
			)}
			<PageBody>
				<PageHeader>
					<PageHeaderHeading className="grow">
						<PageHeaderTitle>{network.name}</PageHeaderTitle>
						<PageHeaderSubtitle>
							<EditableText
								value={network.description ?? ""}
								label="Description"
								placeholder="No description"
								commit={describe}
								onStart={() => {
									editedVersion.current = network.version_id;
								}}
							/>
						</PageHeaderSubtitle>
					</PageHeaderHeading>
					<PageHeaderActions>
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
							onStarted={(run) =>
								recordStartedRun(queryClient, project, name, run)
							}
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
					</PageHeaderActions>
				</PageHeader>
				<ImportedSummary network={network} />
				<div className="flex flex-wrap items-start gap-4">
					<div className="flex min-w-0 flex-[999_1_36rem] flex-col gap-6">
						<div className="grid grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-4">
							<LatestRunCard
								latest={latest}
								isPending={latestRuns.isPending}
								isError={latestRuns.isError}
								changed={
									draft !== undefined ||
									(latest !== undefined &&
										ranOnAnotherVersion(latest, network.version_id))
								}
							/>
							<NetworkTimeAxis network={network} />
						</div>
						<NetworkComponents network={network} />
						<NetworkConstraints network={network} />
					</div>
					<NetworkHistory
						network={network}
						className="min-w-0 flex-[1_1_18rem]"
					/>
				</div>
			</PageBody>
		</div>
	);
}
