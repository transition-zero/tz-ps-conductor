import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { DRAG_HELP_ID } from "@/features/workflows/constants";
import type { ColumnFrame } from "@/features/workflows/layout";
import { keyedProblems } from "@/features/workflows/problems";
import { useFrameWords } from "@/features/workflows/use-frame-words";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import {
	useFoldScope,
	useIsFolded,
	useWorkflowFolds,
} from "@/features/workflows/use-workflow-folds";
import { useWorkflowNodeDrag } from "@/features/workflows/use-workflow-node-drag";
import { useWorkflowNodeShortcuts } from "@/features/workflows/use-workflow-node-shortcuts";
import { useWorkflowNodeStatus } from "@/features/workflows/use-workflow-node-status";
import { useWorkflowSelection } from "@/features/workflows/use-workflow-selection";
import { WorkflowBlock } from "@/features/workflows/workflow-block";
import { WorkflowFrameHeader } from "@/features/workflows/workflow-frame-header";
import { WorkflowNodeIdGutter } from "@/features/workflows/workflow-node-id-gutter";
import { cn } from "@/lib/utils";

/** A loop or a condition: its header, then its blocks inside a card on a rail of their own. */
export function WorkflowFrame({ item }: { item: ColumnFrame }) {
	const { t } = useLingui();
	const { node } = item;
	const { isSelected, tabIndex, onFocus, onClick, onKeyDown } =
		useWorkflowSelection(node.id);
	const label = useFrameWords().labels[node.kind];
	const problems = useStepProblems(node.id);
	const isRefused = problems.length > 0;
	const problemsId = useId();
	const shortcuts = useWorkflowNodeShortcuts(node.id);
	const drag = useWorkflowNodeDrag(node.id);
	const status = useWorkflowNodeStatus(node.id);
	const name = t`${label} ${node.id}`;
	const scope = useFoldScope();
	const isFolded = useIsFolded(scope, node.id);
	const fold = (next: boolean) =>
		useWorkflowFolds.getState().setFolded(scope, [node.id], next);
	return (
		<div
			ref={drag.ref}
			role="treeitem"
			tabIndex={tabIndex}
			aria-label={status === undefined ? name : t`${name}, ${status.words}`}
			aria-selected={isSelected}
			aria-expanded={!isFolded}
			aria-invalid={isRefused || undefined}
			aria-describedby={
				isRefused ? `${problemsId} ${DRAG_HELP_ID}` : DRAG_HELP_ID
			}
			data-workflow-node={node.id}
			onFocus={onFocus}
			onClick={onClick}
			onKeyDown={(event) => {
				if (event.target === event.currentTarget) {
					if (shortcuts(event)) return;
					if (
						(event.key === "ArrowLeft" && !isFolded) ||
						(event.key === "ArrowRight" && isFolded)
					) {
						event.preventDefault();
						fold(event.key === "ArrowLeft");
						return;
					}
				}
				onKeyDown(event);
			}}
			className={cn(
				"group/frame max-w-5xl min-w-0 cursor-pointer rounded-2xl border border-border-strong bg-card/55 ps-1.5 pe-3.5 outline-none transition-colors duration-200 focus-visible:border-brand motion-reduce:transition-none",
				isFolded ? "w-fit" : "w-full pb-3",
				drag.isDragging && "opacity-40",
				status?.isQueued && "opacity-60",
				isSelected && "border-brand ring-3 ring-brand-soft",
				isRefused && "border-destructive",
			)}
		>
			<WorkflowFrameHeader
				item={item}
				label={label}
				isSelected={isSelected}
				isFolded={isFolded}
				onFold={() => fold(!isFolded)}
				handleRef={drag.handleRef}
			/>
			{isRefused && (
				<ul
					id={problemsId}
					className="grid gap-0.5 pb-2 text-xs text-destructive"
				>
					{keyedProblems(problems).map(([key, problem]) => (
						<li key={key}>{problem.message}</li>
					))}
				</ul>
			)}
			{!isFolded && (
				<fieldset className="min-w-0 ps-2">
					{node.kind === "condition" ? (
						<div className="flex flex-wrap items-start gap-6">
							{item.blocks.map((block) => (
								<div key={block.ref.branch} className="grid min-w-60 gap-1">
									<span className="flex">
										<WorkflowNodeIdGutter />
										<span className="text-xs font-semibold tracking-wider text-foreground-faint uppercase">
											{block.ref.branch === "then" ? t`Then` : t`Otherwise`}
										</span>
									</span>
									<WorkflowBlock block={block} />
								</div>
							))}
						</div>
					) : (
						item.blocks.map((block) => (
							<WorkflowBlock key={block.ref.branch} block={block} />
						))
					)}
				</fieldset>
			)}
		</div>
	);
}
