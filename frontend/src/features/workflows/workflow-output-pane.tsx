import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getListWorkflowRunNodesQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import type { ReactNode } from "react";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { shortId } from "@/features/runs/utils";
import { PREVIEW_REFUSALS } from "@/features/workflows/constants";
import type { IdNode } from "@/features/workflows/form";
import {
	findPathNode,
	hasOutput,
	hasStartedPass,
	isUse,
	listPathOwners,
	nodePlaceOf,
	placingForm,
	shownPass,
	splitPath,
} from "@/features/workflows/run-keys";
import { staleOf } from "@/features/workflows/stale";
import {
	findStep,
	stepLabel,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useFrameWords } from "@/features/workflows/use-frame-words";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import { useWorkflowNodeRun } from "@/features/workflows/use-workflow-node-run";
import {
	useWorkflowNodeStatusLabels,
	type WorkflowNodeStatusLabel,
} from "@/features/workflows/use-workflow-node-status-labels";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { useWorkflowRunTarget } from "@/features/workflows/use-workflow-run-target";
import { useWorkflowStepPreview } from "@/features/workflows/use-workflow-step-preview";
import { useWorkflowView } from "@/features/workflows/use-workflow-view";
import { WorkflowOutputNotice } from "@/features/workflows/workflow-output-notice";
import { WorkflowOutputTables } from "@/features/workflows/workflow-output-tables";
import { WorkflowOutputValue } from "@/features/workflows/workflow-output-value";
import { WorkflowPassCircles } from "@/features/workflows/workflow-pass-circles";
import { isClientError, problemOf } from "@/lib/errors";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { PlayIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

const TINTS: Record<WorkflowNodeStatusLabel["dot"], string> = {
	queued: "bg-warning/10 text-warning-text",
	running: "bg-warning/15 text-warning-text",
	succeeded: "bg-success/10 text-success",
	failed: "bg-destructive/10 text-destructive",
	cancelled: "bg-muted text-foreground-secondary",
	warning: "bg-warning/15 text-warning-text",
	faint: "bg-muted text-foreground-secondary",
};

function useNodeLabel(node: IdNode): string {
	const { labels } = useFrameWords();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	if (node.kind === "call") return node.function;
	if (node.kind !== "step") return labels[node.kind];
	const step = findStep(steps, node.step);
	return step === undefined ? node.step : stepLabel(step);
}

function Title({ label, id }: { label: string; id: string }) {
	return (
		<h2 className="flex items-baseline gap-1.5">
			<b className="text-base">{label}</b>
			<span className="font-mono text-sm text-foreground-secondary">{id}</span>
		</h2>
	);
}

function NoticeTitle({ label, runId }: { label: string; runId: string }) {
	const { t } = useLingui();
	const run = shortId(runId);
	return (
		<>
			<b>{label}</b>
			<span className="text-foreground-secondary">{t`· run ${run}`}</span>
		</>
	);
}

function Skeletons() {
	return (
		<div className="grid gap-3 py-1">
			<Skeleton className="h-3 w-1/2" />
			<Skeleton className="h-3 w-4/5" />
			<Skeleton className="h-3 w-2/3" />
		</div>
	);
}

/** The status, out-of-date note and pass rows over the output of the use `path`. */
function NodeHead({
	form,
	path,
	label,
	canRunTo,
}: {
	form: WorkflowForm;
	path: string;
	label: string;
	canRunTo: boolean;
}) {
	const { id } = splitPath(path);
	const { t, i18n } = useLingui();
	const number = (held: number) => i18n.number(held, { useGrouping: false });
	const { ran, nodes, shown, isLive, stale } = useWorkflowRunContext();
	const viewing = routeApi.useSearch({ select: (search) => search.run });
	const viewedRun =
		viewing !== undefined && shown?.id === viewing
			? shortId(shown.id)
			: undefined;
	const picked = useWorkflowPasses((state) =>
		state.runId === shown?.id ? state.picked : undefined,
	);
	const run = useWorkflowNodeRun(path);
	const labels = useWorkflowNodeStatusLabels();
	const { start, isBusy } = useStartWorkflowRun();
	const { key: target, loops } = useWorkflowRunTarget(path);
	const runsTo = loops.at(-1);
	const targetLoop = runsTo?.id;
	const loopPass = runsTo?.pass === undefined ? undefined : number(runsTo.pass);
	const runsToNote =
		runsTo === undefined || run === undefined || run.key === target
			? undefined
			: t`Runs to pass ${loopPass} of ${targetLoop}`;
	const staleFrom = staleOf(stale, path);
	const held = placingForm(form, ran, path);
	const isLoop = (kind: string | undefined) =>
		kind === "loop_until" || kind === "for_each";
	const passNumber = isLoop(findPathNode(held, path)?.kind)
		? undefined
		: nodePlaceOf(held, nodes, path, picked)?.passes.at(-1);
	const pass = passNumber === undefined ? undefined : number(passNumber);
	const status =
		run?.node === undefined
			? undefined
			: labels(
					{ ...run.node, detail: null },
					run.step === undefined ? undefined : { ...run.step, detail: null },
					run.isLive,
				);
	return (
		<div className="grid gap-2.5">
			<Title label={label} id={id} />
			{staleFrom !== undefined ? (
				<Badge className="bg-warning/15 text-warning-text">
					{t`Before your edit to ${staleFrom}`}
				</Badge>
			) : (
				status !== undefined && (
					<Badge className={TINTS[status.dot]}>
						<RunStatusDot
							status={
								status.dot === "warning"
									? "running"
									: status.dot === "faint"
										? "cancelled"
										: status.dot
							}
							partly={status.dot === "warning"}
							variant={status.variant}
						/>
						{viewedRun === undefined
							? pass === undefined
								? status.words
								: t`${status.words} · pass ${pass}`
							: pass === undefined
								? t`${status.words} · run ${viewedRun}`
								: t`${status.words} · pass ${pass} of run ${viewedRun}`}
					</Badge>
				)
			)}
			{staleFrom !== undefined && canRunTo && (
				<div className="grid gap-1.5 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
					<b className="font-medium">{t`Out of date`}</b>
					<p className="text-foreground-secondary">
						{t`Shown as it was. Run to here to see the new one.`}
					</p>
					{!isLive && target !== undefined && (
						<div className="flex flex-wrap items-center gap-2">
							<Button
								variant="outline"
								size="sm"
								className="w-fit"
								disabled={isBusy}
								onClick={() => start({ upTo: target })}
							>
								<PlayIcon />
								{t`Run to here`}
							</Button>
							{runsToNote !== undefined && (
								<span className="text-foreground-secondary">{runsToNote}</span>
							)}
						</div>
					)}
				</div>
			)}
			<PassRows form={form} path={path} />
		</div>
	);
}

/** A row of pass circles for each loop around the use, and its own when it is one, where the run ran it. */
function PassRows({ form, path }: { form: WorkflowForm; path: string }) {
	const { t, i18n } = useLingui();
	const { ran, nodes, shown } = useWorkflowRunContext();
	const picked = useWorkflowPasses((state) =>
		state.runId === shown?.id ? state.picked : undefined,
	);
	const held = placingForm(form, ran, path);
	const isLoop = (owner: string) => {
		const kind = findPathNode(held, owner)?.kind;
		return kind === "loop_until" || kind === "for_each";
	};
	const place = nodePlaceOf(held, nodes, path, picked);
	const rows = [
		...listPathOwners(held, path)
			.map((owner) => owner.path)
			.filter(isLoop)
			.map((loop, at) => ({ loop, pass: place?.passes[at] })),
		...(isLoop(path) && place !== undefined
			? [{ loop: path, pass: shownPass(nodes, place.key, picked ?? {}) }]
			: []),
	].filter(({ loop }) => {
		const key = nodePlaceOf(held, nodes, loop, picked)?.key;
		return key !== undefined && hasStartedPass(nodes, key);
	});
	return rows.map(({ loop, pass: shownNumber }) => {
		const showing =
			shownNumber === undefined
				? undefined
				: i18n.number(shownNumber, { useGrouping: false });
		return (
			<div
				key={loop}
				className="flex flex-wrap items-center gap-2 text-sm text-foreground-secondary"
			>
				{rows.length > 1 && <span className="font-mono text-xs">{loop}</span>}
				<WorkflowPassCircles path={loop} />
				{showing !== undefined && <span>{t`showing pass ${showing}`}</span>}
			</div>
		);
	});
}

function StepOutput({
	form,
	node,
	path,
}: {
	form: WorkflowForm;
	node: IdNode;
	path: string;
}) {
	const { t } = useLingui();
	const label = useNodeLabel(node);
	const preview = useWorkflowStepPreview(path);
	const { isLive, shown, nodesError } = useWorkflowRunContext();
	const queryClient = useQueryClient();
	if (preview === undefined) {
		if (shown === undefined) return null;
		const runId = shown.id;
		const body = isClientError(nodesError) ? (
			(problemOf(nodesError)?.detail ?? t`Could not load the output.`)
		) : nodesError !== null ? (
			<>
				<p>{t`Could not load the output.`}</p>
				<Button
					variant="outline"
					size="sm"
					className="w-fit"
					onClick={() =>
						void queryClient.invalidateQueries({
							queryKey: getListWorkflowRunNodesQueryKey(runId),
						})
					}
				>
					{t`Try again`}
				</Button>
			</>
		) : (
			<Skeletons />
		);
		return (
			<WorkflowOutputNotice title={<NoticeTitle label={label} runId={runId} />}>
				{body}
			</WorkflowOutputNotice>
		);
	}
	const { runId, query } = preview;
	const status = preview.node?.status;
	const run = shortId(runId);
	const notice = (body: ReactNode) => (
		<div className="grid gap-2.5">
			<PassRows form={form} path={path} />
			<WorkflowOutputNotice title={<NoticeTitle label={label} runId={runId} />}>
				{body}
			</WorkflowOutputNotice>
		</div>
	);
	if (!hasOutput(status, node.kind, preview.isStopped)) {
		const detail = preview.node?.detail;
		switch (status) {
			case "not_started":
				return notice(
					isLive
						? t`${label} has not finished, so it has no output to show yet.`
						: t`Run ${run} ended before ${label}.`,
				);
			case "running":
				return notice(
					t`${label} has not finished, so it has no output to show yet.`,
				);
			case "skipped":
				return notice(t`${label} was skipped: the run took the other branch.`);
			case "failed":
				return notice(
					<>
						<p>{t`${label} failed, so it has no output.`}</p>
						{detail != null && (
							<p className="text-foreground-secondary">{detail}</p>
						)}
					</>,
				);
			case "cancelled":
				return notice(t`Run ${run} was cancelled before ${label} ended.`);
			default:
				return notice(t`${label} has no output in this run.`);
		}
	}
	if (query.isPending) return notice(<Skeletons />);
	if (query.isError) {
		const problem = problemOf(query.error);
		if (
			problem?.type !== undefined &&
			PREVIEW_REFUSALS.has(problem.type) &&
			problem.detail != null
		)
			return notice(problem.detail);
		return notice(
			<>
				<p>{t`Could not load the output.`}</p>
				<Button
					variant="outline"
					size="sm"
					className="w-fit"
					onClick={() => void query.refetch()}
				>
					{t`Try again`}
				</Button>
			</>,
		);
	}
	const data = query.data;
	const detail = preview.node?.detail;
	return (
		<div className="grid gap-5">
			<NodeHead form={form} path={path} label={label} canRunTo />
			{data.value !== null && data.value !== undefined && (
				<WorkflowOutputValue value={data.value} isCut={data.is_cut} />
			)}
			{detail != null && <p className="text-sm">{detail}</p>}
			{data.tables.length > 0 && (
				<WorkflowOutputTables id={path} preview={data} />
			)}
		</div>
	);
}

function FrameOutput({
	form,
	node,
	path,
}: {
	form: WorkflowForm;
	node: IdNode;
	path: string;
}) {
	const { t } = useLingui();
	const label = useNodeLabel(node);
	const { shown } = useWorkflowRunContext();
	if (node.kind === "condition")
		return (
			<WorkflowOutputNotice
				title={
					shown === undefined ? (
						<b>{label}</b>
					) : (
						<NoticeTitle label={label} runId={shown.id} />
					)
				}
			>
				{t`A condition gives no output.`}
			</WorkflowOutputNotice>
		);
	return (
		<div className="grid gap-5">
			<NodeHead form={form} path={path} label={label} canRunTo={false} />
			<p className="text-sm text-foreground-secondary">
				{t`Select a step inside ${node.id} to see its output.`}
			</p>
		</div>
	);
}

/** The dock's Output tab: the selected node's output in the shown run, or why it has none. */
export function WorkflowOutputPane({
	selected,
	isReadOnly,
}: {
	selected: string | undefined;
	isReadOnly: boolean;
}) {
	const { t } = useLingui();
	const opens = routeApi.useRouteContext({
		select: (context) => context.opens,
	});
	const viewing = routeApi.useSearch({ select: (search) => search.run });
	const { form, runs, shown, isListError, refetchList } =
		useWorkflowRunContext();
	const { start, isBusy } = useStartWorkflowRun();
	const view = useWorkflowView();
	const isGraphPending =
		view.kind === "run" &&
		view.graph === undefined &&
		view.unreadable === undefined &&
		!view.isNotFound &&
		!view.isError;
	const node =
		selected === undefined || form === null
			? undefined
			: findPathNode(form, selected);
	const sentence = (text: string) => (
		<p className="p-4 text-sm text-muted-foreground">{text}</p>
	);
	if (isReadOnly) return sentence(t`An earlier version shows no run.`);
	if (opens === "draft" || runs?.length === 0)
		return (
			<div className="m-4 grid justify-items-center gap-3 rounded-xl border border-dashed p-8">
				<p className="font-medium">{t`This workflow has not run yet.`}</p>
				<Button disabled={isBusy} onClick={() => start({})}>
					<PlayIcon />
					{t`Save and run`}
				</Button>
			</div>
		);
	if (isGraphPending)
		return (
			<div className="p-4">
				<Skeletons />
			</div>
		);
	if (node === undefined || form === null)
		return sentence(t`Select a step to see what it gave in the run.`);
	if (!isUse(form, selected ?? node.id))
		return sentence(t`A function's step gives an output only inside a call.`);
	// A run view reads its own run, so it waits on that, not on the workflow's runs.
	if (viewing === undefined && runs === undefined && isListError)
		return (
			<div className="grid justify-items-start gap-3 p-4">
				<p className="text-sm">{t`Could not load the runs. Try again.`}</p>
				<Button variant="outline" size="sm" onClick={refetchList}>
					{t`Try again`}
				</Button>
			</div>
		);
	if (viewing === undefined ? runs === undefined : shown === undefined)
		return (
			<div className="p-4">
				<Skeletons />
			</div>
		);
	return (
		<div className="p-4">
			{node.kind === "step" || node.kind === "call" ? (
				<StepOutput form={form} node={node} path={selected ?? node.id} />
			) : (
				<FrameOutput form={form} node={node} path={selected ?? node.id} />
			)}
		</div>
	);
}
