import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import {
	EMPTY_VALUE_CHIP_CLASS,
	PROBLEM_CHIP_CLASS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import type { Scope, Wants } from "@/features/workflows/scope";
import {
	buildReferenceValue,
	formatValue,
	readReference,
} from "@/features/workflows/values";
import { WorkflowReferenceChip } from "@/features/workflows/workflow-reference-chip";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import { cn } from "@/lib/utils";

const lowerFirst = (text: string) =>
	text.charAt(0).toLowerCase() + text.slice(1);

/** A frame's value that reads a step's output or an input: what a loop gives, a for each's items or start. */
export function WorkflowFrameReference({
	value,
	wants,
	scope,
	label,
	onChange,
	clearLabel,
	placeholder,
	invalid = false,
	describedBy,
	className,
}: {
	value: WorkflowValue | null | undefined;
	wants?: Wants;
	scope: Scope;
	label: string;
	onChange: (value: WorkflowValue | undefined) => void;
	// Offers to clear the value, under this label.
	clearLabel?: string;
	placeholder?: string;
	invalid?: boolean;
	describedBy?: string;
	className?: string;
}) {
	const { t } = useLingui();
	const reference = readReference(value);
	if (reference !== undefined)
		return (
			<WorkflowReferenceChip
				reference={reference}
				wants={wants}
				scope={scope}
				label={label}
				invalid={invalid}
				describedBy={describedBy}
				onPick={(next) => onChange(buildReferenceValue(next))}
				onClear={
					clearLabel === undefined ? undefined : () => onChange(undefined)
				}
				clearLabel={clearLabel}
				className={className}
			/>
		);
	return (
		<WorkflowReferenceMenu
			scope={scope}
			wants={wants}
			label={t`Choose what ${lowerFirst(label)} reads`}
			invalid={invalid}
			describedBy={describedBy}
			onPick={(next) => onChange(buildReferenceValue(next))}
			className={cn(
				VALUE_CHIP_CLASS,
				value === undefined && EMPTY_VALUE_CHIP_CLASS,
				invalid && PROBLEM_CHIP_CLASS,
				className,
			)}
		>
			{value === undefined ? (placeholder ?? t`choose`) : formatValue(value)}
		</WorkflowReferenceMenu>
	);
}
