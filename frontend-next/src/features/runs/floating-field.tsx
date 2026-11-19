import type { ReactNode } from "react";
import { HelpTooltip } from "@/features/runs/help-tooltip";
import { Field, FieldLabel } from "@/ui/field";

export function FloatingField({
	id,
	label,
	help,
	invalid,
	disabled = false,
	error,
	children,
}: {
	id: string;
	label: string;
	help: string | undefined;
	invalid: boolean;
	disabled?: boolean;
	error: ReactNode;
	children: ReactNode;
}) {
	return (
		<Field data-invalid={invalid} data-disabled={disabled}>
			<div className="group/float relative">
				{children}
				<FieldLabel
					htmlFor={id}
					className="absolute start-2 top-0 -translate-y-1/2 bg-card px-1.5 text-xs font-normal text-muted-foreground group-focus-within/float:text-brand"
				>
					{label}
				</FieldLabel>
				<span className="absolute end-2.5 top-0 flex -translate-y-1/2 bg-card px-1">
					<HelpTooltip label={label} help={help} />
				</span>
			</div>
			{error}
		</Field>
	);
}
