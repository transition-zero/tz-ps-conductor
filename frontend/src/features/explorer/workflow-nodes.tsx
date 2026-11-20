import { TreeStructureIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute } from "@tanstack/react-router";
import type { Workflow } from "@tz-ps-conductor/sdk/generated/model/workflow";
import { getListWorkflowsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { TreeMessage } from "#/features/explorer/tree";
import {
	SidebarMenuSubButton,
	SidebarMenuSubItem,
} from "#/ui/components/sidebar";

export function WorkflowNodes({ project }: { project: string }) {
	const workflows = useQuery(getListWorkflowsQueryOptions(project));
	if (workflows.isError) {
		return <TreeMessage>Workflows could not be loaded.</TreeMessage>;
	}
	return workflows.data?.items.map((workflow) => (
		<WorkflowNode key={workflow.name} workflow={workflow} />
	));
}

function WorkflowNode({ workflow }: { workflow: Workflow }) {
	const id = workflow.latest_run.id;
	const matchRoute = useMatchRoute();
	const isCurrent = matchRoute({ to: "/workflow-runs/$id", params: { id } });

	return (
		<SidebarMenuSubItem>
			<SidebarMenuSubButton
				isActive={isCurrent !== false}
				render={<Link to="/workflow-runs/$id" params={{ id }} />}
			>
				<TreeStructureIcon />
				<span className="truncate">{workflow.name}</span>
			</SidebarMenuSubButton>
		</SidebarMenuSubItem>
	);
}
