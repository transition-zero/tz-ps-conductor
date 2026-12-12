import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { VALUE_CHIP_CLASS } from "@/features/workflows/constants";
import { isReadable, type Scope } from "@/features/workflows/scope";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { formatReference, type Reference } from "@/features/workflows/values";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import { cn } from "@/lib/utils";

/** A value that reads an input, an earlier step or its loop; it opens what else it may read. */
export function WorkflowReferenceChip({
	reference,
	wants,
	scope,
	label,
	onPick,
	onClear,
	className,
}: {
	reference: Reference;
	wants?: WorkflowStepValueType;
	scope: Scope;
	label: string;
	onPick: (reference: Reference) => void;
	onClear?: () => void;
	className?: string;
}) {
	const { t } = useLingui();
	const variables = useWorkflowEditing().form?.variables ?? [];
	const written = formatReference(reference);
	const isGone = !isReadable(scope, variables, reference);
	return (
		<WorkflowReferenceMenu
			scope={scope}
			wants={wants}
			label={
				isGone
					? t`${label}: needs a source; ${written} is gone`
					: t`${label}: ${written}`
			}
			onPick={onPick}
			onClear={onClear}
			className={cn(
				VALUE_CHIP_CLASS,
				"font-mono text-brand",
				isGone && "border-dashed border-destructive text-destructive",
				className,
			)}
		>
			{written}
			{isGone && <span className="font-sans">{t`· needs a source`}</span>}
		</WorkflowReferenceMenu>
	);
}
