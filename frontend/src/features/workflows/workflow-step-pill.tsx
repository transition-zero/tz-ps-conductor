import { useLingui } from "@lingui/react/macro";
import { STEP_ICONS } from "@/features/workflows/constants";
import type { ColumnStep } from "@/features/workflows/layout";
import { stepLabel } from "@/features/workflows/steps";
import { useWorkflowSelection } from "@/features/workflows/use-workflow-selection";
import { stepTone } from "@/features/workflows/utils";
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
	return (
		<div
			role="treeitem"
			tabIndex={tabIndex}
			aria-label={t`${label} step ${node.id}`}
			aria-selected={isSelected}
			onFocus={onFocus}
			onClick={onClick}
			onKeyDown={onKeyDown}
			className={cn(
				"flex min-h-8.5 w-fit max-w-4xl cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-1 rounded-2xl border border-border-strong bg-card py-1 ps-1 pe-2.5 shadow-xs outline-none transition-colors duration-200 hover:border-foreground-faint/60 focus-visible:border-brand motion-reduce:transition-none",
				isSelected && "border-brand ring-3 ring-brand-soft hover:border-brand",
			)}
		>
			<WorkflowStepIcon
				tone={stepTone(node.step, step?.group ?? null)}
				icon={STEP_ICONS.get(node.step) ?? BoxIcon}
			/>
			<span className="text-sm font-semibold">{label}</span>
			<WorkflowStepSentence item={item} />
			<span className="ms-0.5 font-mono text-xs text-foreground-faint">
				{node.id}
			</span>
		</div>
	);
}
