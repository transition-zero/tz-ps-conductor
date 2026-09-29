import {
	type QueryClient,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { NetworksGrid } from "#/features/networks/networks-grid";
import { NewNetworkButton } from "#/features/networks/new-network-dialog";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	getListNetworksSuspenseQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetProjectQueryKey,
	getGetProjectSuspenseQueryOptions,
	getListProjectsQueryKey,
	useUpdateProject,
} from "#/sdk/generated/projects/projects";
import { EditableText } from "#/ui/components/editable-text";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { readProblem } from "./problem";
import { ProjectActions } from "./project-actions";
import { isReservedProject, projectLabel } from "./reserved-project";

export async function loadProjectPage(
	queryClient: QueryClient,
	project: string,
): Promise<void> {
	try {
		const [, networks] = await Promise.all([
			queryClient.ensureQueryData(getGetProjectSuspenseQueryOptions(project)),
			queryClient.ensureQueryData(getListNetworksSuspenseQueryOptions(project)),
		]);
		for (const network of networks.items) {
			void queryClient.prefetchQuery(
				getListNetworkVersionsQueryOptions(project, network.name),
			);
		}
	} catch (error) {
		throw notFoundFrom(error, { project });
	}
}

export function ProjectPage({ project }: { project: string }) {
	const queryClient = useQueryClient();
	const { data: record } = useSuspenseQuery(
		getGetProjectSuspenseQueryOptions(project),
	);
	const { data: networks } = useSuspenseQuery(
		getListNetworksSuspenseQueryOptions(project),
	);
	const updateProject = useUpdateProject();
	const reserved = isReservedProject(project);

	const describe = async (description: string) => {
		try {
			const updated = await updateProject.mutateAsync({
				project,
				data: { description },
			});
			queryClient.setQueryData(getGetProjectQueryKey(project), updated);
			void queryClient.invalidateQueries({
				queryKey: getListProjectsQueryKey(),
			});
		} catch (error) {
			toast.error(
				readProblem(error)?.detail ?? "Could not save the description.",
			);
			throw error;
		}
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{projectLabel(project)}</PageHeaderTitle>
					{!reserved && (
						<PageHeaderSubtitle>
							<EditableText
								value={record.description ?? ""}
								label="Description"
								placeholder="No description"
								commit={describe}
							/>
						</PageHeaderSubtitle>
					)}
				</PageHeaderHeading>
				<PageHeaderActions>
					<NewNetworkButton project={project} />
					{!reserved && (
						<ProjectActions
							project={project}
							networkCount={networks.items.length}
						/>
					)}
				</PageHeaderActions>
			</PageHeader>
			<NetworksGrid project={project} networks={networks.items} />
		</div>
	);
}
