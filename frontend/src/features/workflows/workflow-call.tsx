import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { DRAG_HELP_ID } from "@/features/workflows/constants";
import type { ColumnCall } from "@/features/workflows/layout";
import { keyedProblems } from "@/features/workflows/problems";
import { useCallSignatureWords } from "@/features/workflows/use-call-signature-words";
import { useFunctionRefusals } from "@/features/workflows/use-function-problems";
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
import { WorkflowCallSentence } from "@/features/workflows/workflow-call-sentence";
import { WorkflowNodeIdGutter } from "@/features/workflows/workflow-node-id-gutter";
import { WorkflowNodeStatus } from "@/features/workflows/workflow-node-status";
import { WorkflowNodeToolbar } from "@/features/workflows/workflow-node-toolbar";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ChevronRightIcon, FunctionSquareIcon } from "@/ui/icons";

/**
 * A call step: a pill that folds open into its function's steps, drawn under the call's
 * path. A call of a function the form lacks, or of one already on its path, has no body.
 */
export function WorkflowCall({ item }: { item: ColumnCall }) {
	const { t } = useLingui();
	const { node, path, body } = item;
	const { isSelected, tabIndex, onFocus, onClick, onKeyDown } =
		useWorkflowSelection(path);
	const ownProblems = useStepProblems(node.id);
	const inside = useFunctionRefusals(node.function);
	const problemsId = useId();
	const shortcuts = useWorkflowNodeShortcuts(path);
	const drag = useWorkflowNodeDrag(path);
	const status = useWorkflowNodeStatus(path);
	const words = useCallSignatureWords()(item.fn);
	const scope = useFoldScope();
	const isShut = useIsFolded(scope, path, "call");
	const canOpen = body !== undefined;
	const isOpen = canOpen && !isShut;
	const problems =
		canOpen && isShut ? [...ownProblems, ...inside] : ownProblems;
	const isRefused = problems.length > 0;
	const setOpen = (next: boolean) =>
		useWorkflowFolds.getState().setOpen(scope, [path], next);
	const function_ = node.function;
	const name = t`${function_} ${node.id}`;
	const head = (
		<>
			{canOpen && (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={isOpen ? t`Fold ${node.id}` : t`Unfold ${node.id}`}
					onClick={() => setOpen(!isOpen)}
					className="text-foreground-faint"
				>
					<ChevronRightIcon
						className={cn(
							"size-3.5 transition-transform motion-reduce:transition-none",
							isOpen && "rotate-90",
						)}
					/>
				</Button>
			)}
			<WorkflowStepIcon tone="info" icon={FunctionSquareIcon} />
			<b className="text-sm">{node.function}</b>
			<WorkflowCallSentence item={item} problemsId={problemsId} />
			<WorkflowNodeStatus path={path} />
		</>
	);
	const problemList = isRefused && (
		<ul
			id={problemsId}
			className="grid gap-0.5 py-1.5 text-xs text-destructive"
		>
			{keyedProblems(problems).map(([key, problem], index) => (
				<li key={key} id={`${problemsId}-${index}`}>
					{problem.message}
				</li>
			))}
		</ul>
	);
	const isFramed = isOpen || !canOpen;
	return (
		<div
			ref={drag.ref}
			role="treeitem"
			tabIndex={tabIndex}
			aria-label={status === undefined ? name : t`${name}, ${status.words}`}
			aria-selected={isSelected}
			aria-expanded={canOpen ? isOpen : undefined}
			aria-invalid={isRefused || undefined}
			aria-describedby={
				isRefused ? `${problemsId} ${DRAG_HELP_ID}` : DRAG_HELP_ID
			}
			data-workflow-node={path}
			onFocus={onFocus}
			onClick={onClick}
			onKeyDown={(event) => {
				if (event.target === event.currentTarget) {
					if (shortcuts(event)) return;
					if (
						canOpen &&
						((event.key === "ArrowLeft" && isOpen) ||
							(event.key === "ArrowRight" && !isOpen))
					) {
						event.preventDefault();
						setOpen(event.key === "ArrowRight");
						return;
					}
				}
				onKeyDown(event);
			}}
			className={cn(
				"group/frame relative min-w-0 cursor-pointer outline-none",
				isFramed
					? "w-full max-w-5xl rounded-2xl border border-dashed border-info/50 bg-card/55 ps-1.5 pe-3.5 transition-colors duration-200 focus-visible:border-brand motion-reduce:transition-none"
					: "w-fit max-w-4xl",
				isOpen && "pb-3",
				drag.isDragging && "opacity-40",
				status?.isQueued && "opacity-60",
				isFramed && isSelected && "border-brand ring-3 ring-brand-soft",
				isFramed && isRefused && "border-destructive",
			)}
		>
			{isFramed ? (
				<div
					ref={drag.handleRef}
					className="group/header flex items-start gap-3 py-2"
				>
					<span className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1.5">
						{head}
					</span>
					<span className="flex h-7 shrink-0 items-center text-sm text-foreground-secondary">
						{words}
					</span>
					<WorkflowNodeToolbar
						path={path}
						className={cn(
							"invisible -my-0.5 group-hover/header:visible group-focus-visible/frame:visible group-focus-within/header:visible has-data-popup-open:visible",
							isSelected && "visible",
						)}
					/>
				</div>
			) : (
				<>
					<div
						ref={drag.handleRef}
						className={cn(
							"flex min-h-8.5 w-fit flex-wrap items-center gap-x-1.5 gap-y-1 rounded-2xl border border-border-strong bg-card py-1 ps-1 pe-2.5 shadow-xs transition-colors duration-200 hover:border-foreground-faint/60 group-focus-visible/frame:border-brand motion-reduce:transition-none",
							isSelected &&
								!status?.isRunning &&
								"border-brand ring-3 ring-brand-soft hover:border-brand",
							status?.isRunning &&
								"border-warning ring-3 ring-warning/20 hover:border-warning",
							isRefused &&
								"border-destructive ring-1 ring-destructive hover:border-destructive",
						)}
					>
						{head}
					</div>
					<div
						className={cn(
							"invisible absolute start-full top-0 z-10 ps-2 group-focus-within/frame:visible group-hover/frame:visible has-data-popup-open:visible",
							isSelected && "visible",
						)}
					>
						<WorkflowNodeToolbar path={path} />
					</div>
				</>
			)}
			{problemList}
			{isOpen && body !== undefined && (
				<fieldset className="min-w-0 ps-2">
					<WorkflowBlock block={body} />
				</fieldset>
			)}
		</div>
	);
}

/** The call's id in the gutter, level with its header when open or framed, else with its pill. */
export function WorkflowCallGutter({ item }: { item: ColumnCall }) {
	const isShut = useIsFolded(useFoldScope(), item.path, "call");
	const isFramed = item.body === undefined || !isShut;
	return (
		<WorkflowNodeIdGutter
			id={item.id}
			className={isFramed ? "mt-2.25 h-7" : "h-8.5"}
		/>
	);
}
