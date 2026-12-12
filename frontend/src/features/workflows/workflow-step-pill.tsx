import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { DRAG_HELP_ID, STEP_ICONS } from "@/features/workflows/constants";
import type { ColumnStep } from "@/features/workflows/layout";
import { keyedProblems } from "@/features/workflows/problems";
import { stepLabel } from "@/features/workflows/steps";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import { useWorkflowNodeDrag } from "@/features/workflows/use-workflow-node-drag";
import { useWorkflowNodeShortcuts } from "@/features/workflows/use-workflow-node-shortcuts";
import { useWorkflowNodeStatus } from "@/features/workflows/use-workflow-node-status";
import { useWorkflowSelection } from "@/features/workflows/use-workflow-selection";
import { stepTone } from "@/features/workflows/utils";
import { WorkflowNodeStatus } from "@/features/workflows/workflow-node-status";
import { WorkflowNodeToolbar } from "@/features/workflows/workflow-node-toolbar";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import { WorkflowStepSentence } from "@/features/workflows/workflow-step-sentence";
import { cn } from "@/lib/utils";
import { BoxIcon } from "@/ui/icons";

export function WorkflowStepPill({ item }: { item: ColumnStep }) {
	const { t } = useLingui();
	const { node, step } = item;
	const { isSelected, tabIndex, onFocus, onClick, onKeyDown } =
		useWorkflowSelection(node.id);
	const label = step === undefined ? node.step : stepLabel(step);
	const problems = useStepProblems(node.id);
	const isRefused = problems.length > 0;
	const problemsId = useId();
	const shortcuts = useWorkflowNodeShortcuts(node.id);
	const drag = useWorkflowNodeDrag(node.id);
	const status = useWorkflowNodeStatus(node.id);
	const name = t`${label} step ${node.id}`;
	return (
		<div
			ref={(element) => {
				drag.ref(element);
				drag.handleRef(element);
			}}
			role="treeitem"
			tabIndex={tabIndex}
			aria-label={status === undefined ? name : t`${name}, ${status.words}`}
			aria-selected={isSelected}
			aria-invalid={isRefused || undefined}
			aria-describedby={
				isRefused ? `${problemsId} ${DRAG_HELP_ID}` : DRAG_HELP_ID
			}
			data-workflow-node={node.id}
			onFocus={onFocus}
			onClick={onClick}
			onKeyDown={(event) => {
				if (event.target === event.currentTarget && shortcuts(event)) return;
				onKeyDown(event);
			}}
			className={cn(
				"group relative w-fit max-w-4xl cursor-pointer outline-none",
				drag.isDragging && "opacity-40",
				status?.isQueued && "opacity-60",
			)}
		>
			<div
				className={cn(
					"flex min-h-8.5 w-fit flex-wrap items-center gap-x-1.5 gap-y-1 rounded-2xl border border-border-strong bg-card py-1 ps-1 pe-2.5 shadow-xs transition-colors duration-200 hover:border-foreground-faint/60 group-focus-visible:border-brand motion-reduce:transition-none",
					isSelected &&
						!status?.isRunning &&
						"border-brand ring-3 ring-brand-soft hover:border-brand",
					status?.isRunning &&
						"border-warning ring-3 ring-warning/20 hover:border-warning",
					isRefused &&
						"border-destructive ring-1 ring-destructive hover:border-destructive",
				)}
			>
				<WorkflowStepIcon
					tone={stepTone(node.step, step?.group ?? null)}
					icon={STEP_ICONS.get(node.step) ?? BoxIcon}
				/>
				<span className="text-sm font-semibold">{label}</span>
				<WorkflowStepSentence item={item} problemsId={problemsId} />
				<span className="ms-0.5 font-mono text-xs text-foreground-faint">
					{node.id}
				</span>
				<WorkflowNodeStatus id={node.id} />
			</div>
			<div
				className={cn(
					"invisible absolute start-full top-0 z-10 ps-2 group-focus-within:visible group-hover:visible has-data-popup-open:visible",
					isSelected && "visible",
				)}
			>
				<WorkflowNodeToolbar id={node.id} />
			</div>
			{isRefused && (
				<div className="flex">
					<span aria-hidden className="ms-4 block w-0.5 shrink-0 bg-brand/40" />
					<ul
						id={problemsId}
						className="grid gap-0.5 py-1.5 ps-7.5 text-xs text-destructive"
					>
						{keyedProblems(problems).map(([key, problem], index) => (
							<li key={key} id={`${problemsId}-${index}`}>
								{problem.message}
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
