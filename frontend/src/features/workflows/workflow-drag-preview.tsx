import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { FRAME_ICONS, STEP_ICONS } from "@/features/workflows/constants";
import { findPathNode } from "@/features/workflows/run-keys";
import {
	findStep,
	stepLabel,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { stepTone } from "@/features/workflows/utils";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import { BoxIcon, FunctionSquareIcon } from "@/ui/icons";

/** The use `path` being dragged, drawn as a pill under the pointer. */
export function WorkflowDragPreview({ path }: { path: string }) {
	const { t } = useLingui();
	const { form } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const node = form === null ? undefined : findPathNode(form, path);
	if (node === undefined) return null;
	const labels = {
		loop_until: t`Loop until`,
		for_each: t`For each`,
		condition: t`If`,
	};
	const step = node.kind === "step" ? findStep(steps, node.step) : undefined;
	return (
		<div className="flex min-h-8.5 w-fit items-center gap-1.5 rounded-2xl border border-border-strong bg-card py-1 ps-1 pe-2.5 shadow-menu">
			{node.kind === "step" ? (
				<WorkflowStepIcon
					tone={stepTone(node.step, step?.group ?? null)}
					icon={STEP_ICONS.get(node.step) ?? BoxIcon}
				/>
			) : node.kind === "call" ? (
				<WorkflowStepIcon tone="info" icon={FunctionSquareIcon} />
			) : (
				<WorkflowStepIcon tone="node" icon={FRAME_ICONS[node.kind]} />
			)}
			<span className="text-sm font-semibold">
				{node.kind === "step"
					? step === undefined
						? node.step
						: stepLabel(step)
					: node.kind === "call"
						? node.function
						: labels[node.kind]}
			</span>
			<span className="ms-0.5 font-mono text-xs text-foreground-faint">
				{node.id}
			</span>
		</div>
	);
}
