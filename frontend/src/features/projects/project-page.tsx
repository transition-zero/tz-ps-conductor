import {
	type QueryClient,
	useQueries,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { NetworksGrid } from "#/features/networks/networks-grid";
import { NewNetworkButton } from "#/features/networks/new-network-dialog";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import type { Project } from "#/sdk/generated/model/project";
import {
	getListNetworksSuspenseQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetProjectQueryKey,
	getGetProjectSuspenseQueryOptions,
	getListProjectsQueryKey,
	getListProjectsQueryOptions,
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
import { nameInUse, projectNameProblem } from "./names";
import { readProblem } from "./problem";
import { ProjectActions } from "./project-actions";
import { FIRST_PROJECTS_PAGE, laterProjectPageParams } from "./project-pages";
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

function removeProjectQueries(queryClient: QueryClient, project: string) {
	const [root] = getGetProjectQueryKey(project);
	queryClient.removeQueries({
		predicate: ({ queryKey: [key] }) =>
			key === root || (typeof key === "string" && key.startsWith(`${root}/`)),
	});
}

export function ProjectPage({ project }: { project: string }) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const { data: record } = useSuspenseQuery(
		getGetProjectSuspenseQueryOptions(project),
	);
	const { data: networks } = useSuspenseQuery(
		getListNetworksSuspenseQueryOptions(project),
	);
	const first = useQuery(getListProjectsQueryOptions(FIRST_PROJECTS_PAGE));
	const later = useQueries({
		queries: laterProjectPageParams(first.data?.total ?? 0).map((params) =>
			getListProjectsQueryOptions(params),
		),
	});
	const otherNames = [first, ...later]
		.flatMap(({ data }) => data?.items.map((listed) => listed.name) ?? [])
		.filter((name) => name !== project);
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

	const rename = async (next: string) => {
		const name = next.trim();
		if (name === project) {
			return;
		}
		const problem = projectNameProblem(name);
		const held = nameInUse(name, otherNames);
		if (problem !== undefined || held !== undefined) {
			const message =
				problem === undefined
					? `A project named ${held} already exists.`
					: `${problem}.`;
			toast.error(message);
			throw new Error(message);
		}
		let renamed: Project;
		try {
			renamed = await updateProject.mutateAsync({ project, data: { name } });
		} catch (error) {
			toast.error(readProblem(error)?.detail ?? `Could not rename ${project}.`);
			throw error;
		}
		// The old name's queries go only after leaving: the still-mounted page would
		// refetch them and throw to the not-found state. No test pins this order: under
		// jsdom the page leaves before it re-renders, so the tests pass either way.
		queryClient.setQueryData(getGetProjectQueryKey(renamed.name), renamed);
		await queryClient.invalidateQueries({
			queryKey: getListProjectsQueryKey(),
		});
		await navigate({
			to: "/projects/$project",
			params: { project: renamed.name },
			replace: true,
		});
		removeProjectQueries(queryClient, project);
		toast.success(`Renamed ${project} to ${renamed.name}.`);
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle aria-label={projectLabel(project)}>
						{reserved ? (
							projectLabel(project)
						) : (
							<EditableText
								value={project}
								label="Name"
								commit={rename}
								className="font-medium text-foreground text-xl @md/main:text-2xl"
							/>
						)}
					</PageHeaderTitle>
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
