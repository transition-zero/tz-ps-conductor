import { TreeStructureIcon } from "@phosphor-icons/react";
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { StoredWorkflowSummary } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowSummary";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { NewWorkflowButton } from "./new-workflow-button";
import { storedWorkflowListQueryOptions } from "./stored-workflow";

export function prefetchProjectWorkflows(
	queryClient: QueryClient,
	project: string,
): void {
	void queryClient.prefetchQuery(storedWorkflowListQueryOptions(project));
}

export function ProjectWorkflows({ project }: { project: string }) {
	const workflows = useQuery(storedWorkflowListQueryOptions(project));
	return (
		<PageSection
			title="Workflows"
			className="shrink-0"
			actions={<NewWorkflowButton project={project} size="sm" />}
		>
			{workflows.data === undefined ? (
				<Pending isError={workflows.isError} />
			) : (
				<WorkflowList project={project} items={workflows.data.items} />
			)}
		</PageSection>
	);
}

function Pending({ isError }: { isError: boolean }) {
	return isError ? (
		<Remark>The workflows could not be read.</Remark>
	) : (
		<Skeleton className="h-16 w-full" />
	);
}

function WorkflowList({
	project,
	items,
}: {
	project: string;
	items: readonly StoredWorkflowSummary[];
}) {
	if (items.length === 0) {
		return <Remark>No workflows yet.</Remark>;
	}
	return (
		<ul className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 rounded-md border bg-background text-sm">
			{items.map((workflow) => (
				<WorkflowRow key={workflow.name} project={project} held={workflow} />
			))}
		</ul>
	);
}

function WorkflowRow({
	project,
	held,
}: {
	project: string;
	held: StoredWorkflowSummary;
}) {
	return (
		<li className="col-span-full grid grid-cols-subgrid items-center border-b px-3 py-2 last:border-b-0">
			<TreeStructureIcon
				role="img"
				aria-label="Workflow"
				className="size-4 text-muted-foreground"
			/>
			<Link
				to="/projects/$project/workflows/$name"
				params={{ project, name: held.name }}
				className="max-w-full truncate font-medium hover:underline"
			>
				{held.name}
			</Link>
		</li>
	);
}

function Remark({ children }: { children: string }) {
	return <p className="text-muted-foreground text-sm">{children}</p>;
}
