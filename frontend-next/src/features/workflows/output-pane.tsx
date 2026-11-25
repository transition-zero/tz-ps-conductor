import { useLingui } from "@lingui/react/macro";
import { FrameSummary } from "@/features/workflows/frame-summary";
import { OutputView } from "@/features/workflows/output-view";
import { findPassPlace } from "@/features/workflows/place";
import { StatusDot } from "@/features/workflows/status-dot";
import { hasOutput } from "@/features/workflows/statuses";
import { stepLabel } from "@/features/workflows/steps";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { readFollowedStep } from "@/features/workflows/use-followed-step";
import { useFrameWords } from "@/features/workflows/use-frame-words";
import { useStatusWords } from "@/features/workflows/use-status-words";
import { useStepPreview } from "@/features/workflows/use-step-preview";
import { useRelativeTime } from "@/lib/relative-time";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { FlagTriangleRightIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

/** The selected step's output in the shown run, with where it came from and how fresh it is. */
export function OutputPane() {
	const { t } = useLingui();
	const { column, shown, startRun } = useEditor();
	const selectedId = useEditorStore((state) => state.selectedId);
	const selectedKey = useEditorStore((state) => state.selectedKey);
	const picked = useEditorStore((state) => state.passes);
	const words = useStatusWords();
	const frameWords = useFrameWords();
	const relative = useRelativeTime();
	// With no step picked, a live run's output follows the step it is on.
	const followed =
		selectedId === undefined
			? // After a run, the last step that gave an output stays on show.
				readFollowedStep(shown.nodes, true)
			: undefined;
	const wanted = selectedId ?? followed?.id;
	const placed =
		wanted === undefined
			? undefined
			: findPassPlace(
					column,
					wanted,
					shown.nodes,
					picked,
					undefined,
					selectedKey,
				);
	const found =
		placed === undefined || followed === undefined
			? placed
			: { ...placed, key: followed.key };
	const runNode = shown.nodes?.nodes.find(
		(node) => node.step_key === found?.key,
	);
	const isFrame = found !== undefined && found.item.kind !== "step";
	const preview = useStepPreview(
		isFrame ? "" : (found?.key ?? ""),
		isFrame ? undefined : runNode?.status,
	);
	if (found === undefined)
		return (
			<p className="text-sm text-foreground-faint">
				{t`Select a step to see what it gave in the run.`}
			</p>
		);
	const label =
		found.item.kind === "step"
			? found.item.step === undefined
				? found.item.node.step
				: stepLabel(found.item.step)
			: frameWords[found.item.kind].label;
	const run = shown.run;
	const staleFrom = shown.stale.get(found.item.id);
	const runShort = run?.id.slice(0, 6) ?? "";
	const age =
		run === undefined ? "" : relative(run.finished_at ?? run.submitted_at);
	return (
		<div className="grid gap-3">
			<div className="grid gap-1">
				<div className="flex items-baseline gap-2">
					<b className="text-sm">{label}</b>
					<span className="font-mono text-xs text-foreground-faint">
						{found.key}
					</span>
				</div>
				{run !== undefined && (
					<div className="flex flex-wrap items-center gap-2">
						{preview.data === undefined ? null : staleFrom === undefined ? (
							<Badge variant="secondary" className="text-success">
								<StatusDot status="succeeded" />
								{t`From run ${runShort}, ${age}`}
							</Badge>
						) : (
							<Badge variant="secondary" className="text-warning-text">
								<StatusDot status="infeasible" />
								{t`Before your edit to ${staleFrom}`}
							</Badge>
						)}
						{runNode !== undefined && runNode.status !== "succeeded" && (
							<span className="text-xs text-foreground-faint">
								{words(runNode.status)}
							</span>
						)}
					</div>
				)}
			</div>
			{staleFrom !== undefined && preview.data !== undefined && (
				<div className="grid gap-1.5 rounded-lg border border-warning/45 bg-popover px-3 py-2.5 text-xs">
					<b className="text-sm">{t`Out of date`}</b>
					<span className="text-foreground-secondary">
						{t`Shown as it was. Run to here to see the new one.`}
					</span>
					<Button
						size="xs"
						variant="outline"
						className="w-fit"
						onClick={() => startRun({ upTo: found.key })}
					>
						<FlagTriangleRightIcon />
						{t`Run to here`}
					</Button>
				</div>
			)}
			{runNode?.detail != null && (
				<div className="rounded-lg border border-warning/45 bg-popover px-3 py-2 text-xs">
					{runNode.detail}
				</div>
			)}
			{found.item.kind !== "step" ? (
				<FrameSummary frame={found.item} stepKey={found.key} />
			) : preview.isLoading ? (
				<div className="grid gap-2">
					<Skeleton className="h-4 w-40" />
					<Skeleton className="h-24 w-full" />
				</div>
			) : preview.data !== undefined ? (
				<OutputView preview={preview.data} />
			) : (
				<NothingYet
					reason={
						run === undefined
							? t`This workflow has not run yet.`
							: runNode === undefined || runNode.status === "not_started"
								? t`This step has not run in run ${runShort}.`
								: runNode.status === "skipped"
									? t`It was skipped in run ${runShort}: the condition took the other side.`
									: runNode.status === "running"
										? t`It is running now.`
										: hasOutput(runNode.status)
											? t`The run kept no output of this step.`
											: runNode.status === "cancelled"
												? t`Run ${runShort} was cancelled before this step ended.`
												: runNode.status === "failed"
													? t`It failed in run ${runShort}, so it has no output.`
													: t`Run ${runShort} stopped before this step.`
					}
					onRun={() => startRun({ upTo: found.key })}
				/>
			)}
		</div>
	);
}

function NothingYet({ reason, onRun }: { reason: string; onRun: () => void }) {
	const { t } = useLingui();
	return (
		<div className="grid gap-1.5 rounded-lg border bg-popover px-3 py-2.5 text-xs">
			<b className="text-sm">{t`Nothing yet`}</b>
			<span className="text-foreground-secondary">{reason}</span>
			<Button size="xs" variant="outline" className="w-fit" onClick={onRun}>
				<FlagTriangleRightIcon />
				{t`Run to here`}
			</Button>
		</div>
	);
}
