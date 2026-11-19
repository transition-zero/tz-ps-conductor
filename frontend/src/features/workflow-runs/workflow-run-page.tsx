import { WarningIcon } from "@phosphor-icons/react";
import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunGraphValues } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraphValues";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunStepPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunStepPage";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import {
	getGetWorkflowRunGraphQueryKey,
	getGetWorkflowRunGraphSuspenseQueryOptions,
	getGetWorkflowRunSuspenseQueryOptions,
	getListWorkflowRunNodesSuspenseQueryOptions,
	getListWorkflowRunStepsSuspenseQueryOptions,
	getWorkflowRunGraph,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { type ReactNode, useState } from "react";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { RefreshFailed } from "#/features/runs/refresh-failed";
import { formatElapsed } from "#/features/runs/run-format";
import { Elapsed, pollWhile } from "#/features/runs/run-status";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { fetchFresh } from "#/lib/fetch-fresh";
import { formatCount, plural } from "#/lib/format-number";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderTitle,
	PageSection,
} from "#/ui/components/page-header";
import { KeptUntil } from "./kept-until";
import { StepPreviewPanel } from "./step-preview-panel";
import { WorkflowGraph } from "./workflow-graph";
import { WorkflowRunCode } from "./workflow-run-code";
import {
	describeNodeStatus,
	isWorkflowRunInFlight,
	NodeStatusPill,
	secondsTaken,
	WorkflowRunPill,
	workflowRunName,
} from "./workflow-run-status";
import { formatWorkflowValue } from "./workflow-values";

const UNREADABLE = "workflow-run-unreadable";

// The server's reason for a run whose code it cannot read.
export interface WorkflowRunLoad {
	unreadable?: string;
}

// The most steps one page of GET /workflow-runs/{id}/steps holds.
const STEPS_LIMIT = 200;

function workflowRunQueryOptions(id: string) {
	return getGetWorkflowRunSuspenseQueryOptions(id, {
		query: { refetchInterval: pollWhile(isWorkflowRunInFlight) },
	});
}

function nodeStatusesQueryOptions(id: string) {
	return getListWorkflowRunNodesSuspenseQueryOptions(id, {
		query: { refetchInterval: pollWhile(isWorkflowRunInFlight) },
	});
}

function stepsQueryOptions(id: string) {
	return getListWorkflowRunStepsSuspenseQueryOptions(id, {
		limit: STEPS_LIMIT,
	});
}

export async function loadWorkflowRunPage(
	queryClient: QueryClient,
	id: string,
): Promise<WorkflowRunLoad> {
	try {
		await queryClient.ensureQueryData(workflowRunQueryOptions(id));
		await fetchFresh(queryClient, getGetWorkflowRunGraphQueryKey(id), () =>
			getWorkflowRunGraph(id),
		);
		await queryClient.ensureQueryData(nodeStatusesQueryOptions(id));
		return {};
	} catch (error) {
		return loadUnreadableRun(queryClient, id, error);
	}
}

async function loadUnreadableRun(
	queryClient: QueryClient,
	id: string,
	error: unknown,
): Promise<WorkflowRunLoad> {
	const problem = readProblem(error);
	if (problem === undefined || problemSlug(problem) !== UNREADABLE) {
		throw notFoundFrom(error, { workflowRun: id });
	}
	await queryClient.ensureQueryData(stepsQueryOptions(id));
	return { unreadable: problem.detail };
}

export function WorkflowRunPage({
	id,
	load,
}: {
	id: string;
	load: WorkflowRunLoad;
}) {
	const { data: run } = useSuspenseQuery(workflowRunQueryOptions(id));
	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{workflowRunName(run)}</PageHeaderTitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<WorkflowRunPill run={run} />
					<RunTime run={run} />
					<span className="text-muted-foreground text-sm tabular-nums">
						<KeptUntil run={run} />
					</span>
				</PageHeaderActions>
			</PageHeader>
			{load.unreadable === undefined ? (
				<RunGraph id={id} />
			) : (
				<UnreadableRun id={id} reason={load.unreadable} />
			)}
		</PageBody>
	);
}

// A node whose status carries a reason, which is the node that ended the run. A run that
// is still going shows none of them: an infeasible pass is what a loop is for.
const STOPPING_STATUSES: ReadonlySet<string> = new Set([
	"failed",
	"infeasible",
	"not_converged",
]);

const ENDED_BADLY: ReadonlySet<string> = new Set(["failed", "not_converged"]);

/** The reason the run ended, in full, above the graph that marks the node. The graph cuts
 * a long reason to the width of its node, so a reader would otherwise open the node to
 * read it. */
function RunFailure({
	run,
	nodes,
}: {
	run: WorkflowRun;
	nodes: WorkflowRunNodes;
}) {
	const failed = nodes.nodes.filter(
		(node) => node.detail !== null && STOPPING_STATUSES.has(node.status),
	);
	const last = ENDED_BADLY.has(run.status) ? failed.at(-1) : undefined;
	if (last === undefined) {
		return null;
	}
	return (
		<Alert variant="destructive">
			<WarningIcon />
			<AlertTitle>
				{last.step_id} {describeNodeStatus(last.status).text.toLowerCase()}
			</AlertTitle>
			<AlertDescription>{last.detail}</AlertDescription>
		</Alert>
	);
}

// The visual journeys mask each `time` element, because its text changes on each run.
function RunTime({ run }: { run: WorkflowRun }) {
	const time = describeRunTime(run);
	return time === null ? null : (
		<time className="text-muted-foreground text-sm tabular-nums">{time}</time>
	);
}

function describeRunTime(run: WorkflowRun): ReactNode {
	if (run.started_at === null) {
		return null;
	}
	if (isWorkflowRunInFlight(run)) {
		return <Elapsed since={run.started_at} />;
	}
	const seconds = secondsTaken(run);
	return seconds === undefined ? null : formatElapsed(seconds);
}

function RunGraph({ id }: { id: string }) {
	const { data: graph } = useSuspenseQuery(
		getGetWorkflowRunGraphSuspenseQueryOptions(id),
	);
	const runRead = useSuspenseQuery(workflowRunQueryOptions(id));
	const nodesRead = useSuspenseQuery(nodeStatusesQueryOptions(id));
	const [openStepKey, setOpenStepKey] = useState<string | undefined>(undefined);
	return (
		<>
			<RefreshFailed reads={[runRead, nodesRead]}>
				The statuses could not be refreshed. They show the last answer.
			</RefreshFailed>
			<RunFailure run={runRead.data} nodes={nodesRead.data} />
			<RunVariables
				variables={graph.workflow.variables}
				values={graph.values}
			/>
			<div className="grid min-h-96 flex-1 grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4">
				<section
					aria-label="Graph"
					className="min-h-0 overflow-hidden rounded-md border"
				>
					<WorkflowGraph
						form={graph.workflow}
						descriptions={graph.step_descriptions}
						nodes={nodesRead.data}
						openStepKey={openStepKey}
						onOpenStep={setOpenStepKey}
					/>
				</section>
				<div className="grid min-h-0 grid-rows-2 gap-4">
					<StepPreviewPanel
						runId={id}
						stepKey={openStepKey}
						nodes={nodesRead.data}
					/>
					<WorkflowRunCode code={graph.code} />
				</div>
			</div>
		</>
	);
}

function UnreadableRun({ id, reason }: { id: string; reason: string }) {
	const runRead = useSuspenseQuery(workflowRunQueryOptions(id));
	const { data: steps } = useSuspenseQuery(stepsQueryOptions(id));
	return (
		<>
			<RefreshFailed reads={[runRead]}>
				The status could not be refreshed. It shows the last answer.
			</RefreshFailed>
			<Alert variant="destructive">
				<WarningIcon />
				<AlertTitle>The server cannot read the code of this run</AlertTitle>
				<AlertDescription>{reason}</AlertDescription>
			</Alert>
			<PageSection title="Steps" className="shrink-0">
				<RunSteps steps={steps} />
			</PageSection>
		</>
	);
}

function RunSteps({ steps }: { steps: WorkflowRunStepPage }) {
	if (steps.items.length === 0) {
		return (
			<p className="text-muted-foreground text-sm">No step has started.</p>
		);
	}
	return (
		<>
			<ul
				aria-label="Steps"
				className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-3 rounded-md border bg-background text-sm"
			>
				{steps.items.map((step) => (
					<li
						key={step.step_key}
						className="col-span-full grid grid-cols-subgrid items-center justify-items-start border-b px-3 py-2 last:border-b-0"
					>
						<span className="font-mono text-xs">{step.step_key}</span>
						<NodeStatusPill status={step.status} />
						<span className="text-muted-foreground">{step.detail}</span>
					</li>
				))}
			</ul>
			{steps.total > steps.items.length && (
				<p className="text-muted-foreground text-sm">
					The first {formatCount(steps.items.length)} of{" "}
					{plural(steps.total, "step")}.
				</p>
			)}
		</>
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
						{variable.framework !== undefined && (
							<span className="text-muted-foreground">
								{" "}
								({variable.framework})
							</span>
						)}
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
		return `${value.project} / ${value.name}`;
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
