import {
	type QueryClient,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	getGetNetworkQueryKey,
	getGetNetworkSeriesIndexQueryOptions,
	getGetNetworkSuspenseQueryOptions,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
	updateNetwork,
	useUpdateNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkConstraintVocabularyQueryOptions,
	getGetFrameworkQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useRef } from "react";
import { toast } from "sonner";
import { loadDraft } from "#/features/components/draft/store";
import { DraftBar } from "#/features/components/draft-bar";
import { useDraft } from "#/features/components/use-draft";
import {
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { invalidateAll } from "#/lib/invalidate-all";
import { EditableText } from "#/ui/components/editable-text";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
	PageSection,
} from "#/ui/components/page-header";
import { ImportedSummary } from "./imported-summary";
import { changedSinceRun, latestRunQueryOptions } from "./latest-run";
import { LatestRunCard } from "./latest-run-card";
import { NetworkButtons } from "./network-buttons";
import { NetworkComponents } from "./network-components";
import { NetworkConstraints } from "./network-constraints";
import { NetworkHistory } from "./network-history";
import { NetworkTimeAxis } from "./network-time-axis";
import { prefetchComponentGrids } from "./prefetch-component-grids";

export async function loadNetworkPage(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<void> {
	try {
		const network = await queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(project, name),
		);
		const { framework } = network;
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
		void prefetchComponentGrids(queryClient, network);
		await loadDraft(project, name);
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
	const draft = useDraft(project, name);
	const latest = latestRuns.data?.items[0];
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
					<PageHeaderHeading>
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
						<NetworkButtons network={network} />
					</PageHeaderActions>
				</PageHeader>
				<ImportedSummary network={network} />
				<div className="flex flex-wrap items-start gap-4">
					<div className="flex min-w-0 flex-[999_1_36rem] flex-col gap-6">
						{/* Latest run gives up its width first, so the time axis keeps its
						    actions on one line until the two cards stack. */}
						<div className="flex flex-wrap gap-4">
							<div className="grid min-w-0 flex-[999_1_15rem]">
								<LatestRunCard
									latest={latest}
									isPending={latestRuns.isPending}
									isError={latestRuns.isError}
									changed={changedSinceRun(
										latest,
										network,
										draft !== undefined,
									)}
								/>
							</div>
							<div className="grid min-w-0 flex-[1_1_auto]">
								<NetworkTimeAxis network={network} />
							</div>
						</div>
						<NetworkComponents network={network} />
						<NetworkConstraints network={network} />
						<PageSection title="Statistics">
							<Link
								to="/projects/$project/networks/$name/statistics"
								params={{ project, name }}
								className="text-link"
							>
								Open statistics
							</Link>
						</PageSection>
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
