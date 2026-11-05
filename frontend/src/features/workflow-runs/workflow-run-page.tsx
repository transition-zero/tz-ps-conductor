import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { isBetaOn, useIsBetaOn } from "#/features/beta/beta-mode";
import { projectLabel } from "#/features/projects/reserved-project";
import { notFoundFrom, ShellNotFound } from "#/features/shell/shell-not-found";
import type { WorkflowRunGraphValues } from "#/sdk/generated/model/workflowRunGraphValues";
import type { WorkflowValue } from "#/sdk/generated/model/workflowValue";
import type { WorkflowVariable } from "#/sdk/generated/model/workflowVariable";
import {
	getGetWorkflowRunGraphSuspenseQueryOptions,
	getGetWorkflowRunSuspenseQueryOptions,
} from "#/sdk/generated/workflow-runs/workflow-runs";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { WorkflowGraph } from "./workflow-graph";
import { WorkflowRunPill, workflowRunName } from "./workflow-run-status";
import { formatWorkflowValue } from "./workflow-values";

export async function loadWorkflowRunPage(
	queryClient: QueryClient,
	id: string,
): Promise<void> {
	if (!isBetaOn("workflows")) {
		throw notFound();
	}
	try {
		await Promise.all([
			queryClient.ensureQueryData(getGetWorkflowRunSuspenseQueryOptions(id)),
			queryClient.ensureQueryData(
				getGetWorkflowRunGraphSuspenseQueryOptions(id),
			),
		]);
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
	const { data: graph } = useSuspenseQuery(
		getGetWorkflowRunGraphSuspenseQueryOptions(id),
	);
	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{workflowRunName(run)}</PageHeaderTitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<WorkflowRunPill run={run} />
				</PageHeaderActions>
			</PageHeader>
			<RunVariables
				variables={graph.workflow.variables}
				values={graph.values}
			/>
			<section
				aria-label="Graph"
				className="min-h-96 flex-1 overflow-hidden rounded-md border"
			>
				<WorkflowGraph
					form={graph.workflow}
					descriptions={graph.step_descriptions}
				/>
			</section>
		</PageBody>
	);
}

function RunVariables({
	variables,
	values,
}: {
	variables: WorkflowVariable[];
	values: WorkflowRunGraphValues;
}) {
	if (variables.length === 0) {
		return null;
	}
	return (
		<div className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
			<span>Variables</span>
			<ul aria-label="Variables" className="flex flex-wrap gap-1.5">
				{variables.map((variable) => (
					<li
						key={variable.name}
						className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-foreground text-xs"
					>
						{variable.name} ={" "}
						{formatVariableValue(variable, values[variable.name])}
					</li>
				))}
			</ul>
		</div>
	);
}

function formatVariableValue(
	variable: WorkflowVariable,
	value: unknown,
): string {
	if (variable.type === "NetworkRef" && isNetworkRef(value)) {
		return `${projectLabel(value.project)} / ${value.name}`;
	}
	return formatWorkflowValue(value as WorkflowValue);
}

function isNetworkRef(
	value: unknown,
): value is { project: string; name: string } {
	return (
		typeof value === "object" &&
		value !== null &&
		"project" in value &&
		typeof value.project === "string" &&
		"name" in value &&
		typeof value.name === "string"
	);
}
