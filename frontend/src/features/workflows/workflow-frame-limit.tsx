import { useLingui } from "@lingui/react/macro";
import type { OnLimit } from "@tz-ps-conductor/sdk/generated/model/onLimit";
import { VALUE_CHIP_CLASS } from "@/features/workflows/constants";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";

/** What a loop does when it reaches its pass limit: stop, or carry on with what it has. */
export function WorkflowFrameLimit({
	value,
	label,
	onChange,
	invalid = false,
	describedBy,
	className,
}: {
	value: OnLimit;
	label: string;
	onChange: (value: OnLimit) => void;
	invalid?: boolean;
	describedBy?: string;
	className?: string;
}) {
	const { t } = useLingui();
	const { isReadOnly } = useWorkflowEditing();
	const words: Record<OnLimit, string> = {
		stop: t`stop`,
		continue: t`carry on`,
	};
	if (isReadOnly)
		return (
			<span className={cn(VALUE_CHIP_CLASS, className)}>{words[value]}</span>
		);
	return (
		<Select
			value={value}
			onValueChange={(next) => {
				if (next === "stop" || next === "continue") onChange(next);
			}}
		>
			<SelectTrigger
				aria-label={label}
				aria-invalid={invalid || undefined}
				aria-describedby={describedBy}
				className={cn(
					VALUE_CHIP_CLASS,
					"data-[size=default]:h-auto gap-1 pe-1",
					className,
				)}
			>
				{words[value]}
			</SelectTrigger>
			<SelectContent alignItemWithTrigger={false} align="start">
				{(["stop", "continue"] as const).map((each) => (
					<SelectItem key={each} value={each}>
						{words[each]}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
