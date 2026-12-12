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
	id,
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
	id?: string;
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
	const { form, isReadOnly } = useWorkflowEditing();
	const variables = form?.variables ?? [];
	const written = formatReference(reference);
	const isGone = !isReadable(scope, variables, reference, isLoopTest);
	const name = isGone
		? t`${label}: needs a source; ${written} is gone`
		: t`${label}: ${written}`;
	const chipClass = cn(
		VALUE_CHIP_CLASS,
		"font-mono text-brand",
		isGone && "border-dashed border-destructive text-destructive",
		invalid && PROBLEM_CHIP_CLASS,
		className,
	);
	if (isReadOnly)
		return (
			<span className={chipClass}>
				<span aria-hidden>
					{written}
					{isGone && <span className="font-sans">{t`· needs a source`}</span>}
				</span>
				<span className="sr-only">{name}</span>
			</span>
		);
	return (
		<WorkflowReferenceMenu
			id={id}
			scope={scope}
			wants={wants}
			label={name}
			onPick={onPick}
			onClear={onClear}
			clearLabel={clearLabel}
			finalFocus={finalFocus}
			invalid={invalid}
			describedBy={describedBy}
			isLoopTest={isLoopTest}
			className={chipClass}
		>
			{written}
			{isGone && <span className="font-sans">{t`· needs a source`}</span>}
		</WorkflowReferenceMenu>
	);
}
