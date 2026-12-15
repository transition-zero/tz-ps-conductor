import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import type { ColumnFrame } from "@/features/workflows/layout";
import { keyedProblems } from "@/features/workflows/problems";
import { useStepProblems } from "@/features/workflows/use-step-problems";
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
	const labels = {
		loop_until: t`Loop until`,
		for_each: t`For each`,
		condition: t`If`,
	};
	const label = labels[node.kind];
	const problems = useStepProblems(node.id);
	const isRefused = problems.length > 0;
	const problemsId = useId();
	return (
		<div
			role="treeitem"
			tabIndex={tabIndex}
			aria-label={t`${label} ${node.id}`}
			aria-selected={isSelected}
			aria-expanded={true}
			aria-invalid={isRefused || undefined}
			aria-describedby={isRefused ? problemsId : undefined}
			data-workflow-node={node.id}
			onFocus={onFocus}
			onClick={onClick}
			onKeyDown={onKeyDown}
			className={cn(
				"w-full max-w-5xl min-w-0 cursor-pointer rounded-2xl border border-border-strong bg-card/55 px-3.5 pb-3 outline-none transition-colors duration-200 focus-visible:border-brand motion-reduce:transition-none",
				isSelected && "border-brand ring-3 ring-brand-soft",
				isRefused && "border-destructive",
			)}
		>
			<WorkflowFrameHeader item={item} label={label} />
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
			<fieldset className="min-w-0">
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
								<WorkflowBlock items={block.items} />
							</div>
						))}
					</div>
				) : (
					item.blocks.map((block) => (
						<WorkflowBlock key={block.ref.branch} items={block.items} />
					))
				)}
			</fieldset>
		</div>
	);
}
