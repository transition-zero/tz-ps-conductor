import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { isBetaOn, useIsBetaOn } from "#/features/beta/beta-mode";
import { notFoundFrom, ShellNotFound } from "#/features/shell/shell-not-found";
import { getGetWorkflowRunSuspenseQueryOptions } from "#/sdk/generated/workflow-runs/workflow-runs";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { WorkflowRunPill } from "./workflow-run-status";

export async function loadWorkflowRunPage(
	queryClient: QueryClient,
	id: string,
): Promise<void> {
	if (!isBetaOn("workflows")) {
		throw notFound();
	}
	try {
		await queryClient.ensureQueryData(
			getGetWorkflowRunSuspenseQueryOptions(id),
		);
	} catch (error) {
		throw notFoundFrom(error, { workflowRun: id });
	}
}

export function WorkflowRunPage({ id }: { id: string }) {
	return useIsBetaOn("workflows") ? (
		<WorkflowRunView id={id} />
	) : (
		<ShellNotFound />
	);
}

function WorkflowRunView({ id }: { id: string }) {
	const { data: run } = useSuspenseQuery(
		getGetWorkflowRunSuspenseQueryOptions(id),
	);
	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{run.name ?? "Unnamed run"}</PageHeaderTitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<WorkflowRunPill run={run} />
				</PageHeaderActions>
			</PageHeader>
		</PageBody>
	);
}
