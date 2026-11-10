import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { getGetWorkflowRunSuspenseQueryOptions } from "@tz-ps-composer/sdk/generated/workflow-runs/workflow-runs";
import { notFoundFrom } from "#/features/shell/shell-not-found";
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
	try {
		await queryClient.ensureQueryData(
			getGetWorkflowRunSuspenseQueryOptions(id),
		);
	} catch (error) {
		throw notFoundFrom(error, { workflowRun: id });
	}
}

export function WorkflowRunPage({ id }: { id: string }) {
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
