import { useLingui } from "@lingui/react/macro";
import {
	PROBLEM_CHIP_CLASS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import { isReadable, type Scope, type Wants } from "@/features/workflows/scope";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { formatReference, type Reference } from "@/features/workflows/values";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import { cn } from "@/lib/utils";

export function WorkflowReferenceChip({
	reference,
	wants,
	scope,
	label,
	onPick,
	onClear,
	clearLabel,
	finalFocus,
	className,
	invalid = false,
	describedBy,
	isLoopTest = false,
}: {
	reference: Reference;
	wants?: Wants;
	scope: Scope;
	label: string;
	onPick: (reference: Reference) => void;
	onClear?: () => void;
	clearLabel?: string;
	finalFocus?: () => HTMLElement | boolean;
	className?: string;
	invalid?: boolean;
	describedBy?: string;
	isLoopTest?: boolean;
}) {
	const { t } = useLingui();
	const variables = useWorkflowEditing().form?.variables ?? [];
	const written = formatReference(reference);
	const isGone =
		reference.kind === "pass_number"
			? !isLoopTest
			: !isReadable(scope, variables, reference);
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
			clearLabel={clearLabel}
			finalFocus={finalFocus}
			invalid={invalid}
			describedBy={describedBy}
			isLoopTest={isLoopTest}
			className={cn(
				VALUE_CHIP_CLASS,
				"font-mono text-brand",
				isGone && "border-dashed border-destructive text-destructive",
				invalid && PROBLEM_CHIP_CLASS,
				className,
			)}
		>
			{written}
			{isGone && <span className="font-sans">{t`· needs a source`}</span>}
		</WorkflowReferenceMenu>
	);
}
