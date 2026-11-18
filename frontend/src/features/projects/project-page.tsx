import {
	type QueryClient,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import {
	getListNetworksSuspenseQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import {
	getGetProjectQueryKey,
	getGetProjectSuspenseQueryOptions,
	getListProjectsQueryKey,
	useUpdateProject,
} from "@tz-ps-composer/sdk/generated/projects/projects";
import { toastProblem } from "#/features/forms/problem";
import { NetworksGrid } from "#/features/networks/networks-grid";
import {
	ImportNetworkButton,
	NewNetworkButton,
} from "#/features/networks/new-network-dialog";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	ProjectWorkflowRuns,
	prefetchProjectWorkflowRuns,
} from "#/features/workflow-runs/project-workflow-runs";
import { NewWorkflowButton } from "#/features/workflows/new-workflow-button";
import {
	ProjectWorkflows,
	prefetchProjectWorkflows,
} from "#/features/workflows/project-workflows";
import { EditableText } from "#/ui/components/editable-text";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { ProjectActions } from "./project-actions";
import { isReservedProject, projectLabel } from "./reserved-project";

export async function loadProjectPage(
	queryClient: QueryClient,
	project: string,
): Promise<void> {
	prefetchProjectWorkflowRuns(queryClient, project);
	prefetchProjectWorkflows(queryClient, project);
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
			await queryClient.invalidateQueries({
				queryKey: getListProjectsQueryKey(),
			});
		} catch (error) {
			toastProblem(error, "Could not save the description.");
			throw error;
		}
	};

	return (
		<PageBody>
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
					<ImportNetworkButton project={project} />
					<NewNetworkButton project={project} />
					<NewWorkflowButton project={project} />
					{!reserved && (
						<ProjectActions
							project={project}
							networkCount={networks.items.length}
						/>
					)}
				</PageHeaderActions>
			</PageHeader>
			<NetworksGrid project={project} networks={networks.items} />
			<ProjectWorkflows key={`${project}-workflows`} project={project} />
			<ProjectWorkflowRuns key={project} project={project} />
		</PageBody>
	);
}
