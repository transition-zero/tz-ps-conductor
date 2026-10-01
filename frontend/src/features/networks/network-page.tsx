import {
	type QueryClient,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { problemSlug, readProblem } from "#/features/projects/problem";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import type { Network } from "#/sdk/generated/model/network";
import {
	getGetNetworkQueryKey,
	getGetNetworkSuspenseQueryOptions,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
	updateNetwork,
	useUpdateNetwork,
} from "#/sdk/generated/networks/networks";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { EditableText } from "#/ui/components/editable-text";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { NetworkActions } from "./network-actions";
import { NetworkVersion } from "./network-version";

export async function loadNetworkPage(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<void> {
	try {
		await queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(project, name),
		);
		void queryClient.prefetchQuery(
			getListNetworkVersionsQueryOptions(project, name),
		);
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
	const updateNetworkMutation = useUpdateNetwork({
		mutation: {
			mutationFn: ({ project, name, data }) => {
				const versionId =
					queryClient.getQueryData<Network>(networkKey)?.version_id;
				return updateNetwork(project, name, data, {
					headers: versionId ? { "If-Match": `"${versionId}"` } : {},
				});
			},
		},
	});

	const invalidate = (queryKeys: readonly (readonly unknown[])[]) =>
		Promise.all(
			queryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
		);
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
			void invalidate(readersOfTheNetwork);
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
							void invalidate([networkKey, ...readersOfTheNetwork]),
					},
				});
			} else {
				toast.error(problem?.detail ?? "Could not save the description.");
			}
			throw error;
		}
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5">
			<PageHeader>
				<PageHeaderHeading className="grow">
					<PageHeaderTitle>{network.name}</PageHeaderTitle>
					<PageHeaderSubtitle className="flex items-center gap-2">
						<Badge variant="outline">{network.framework}</Badge>
						<NetworkVersion network={network} />
					</PageHeaderSubtitle>
					<PageHeaderSubtitle>
						<EditableText
							value={network.description ?? ""}
							label="Description"
							placeholder="No description"
							commit={describe}
						/>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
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
		</div>
	);
}
