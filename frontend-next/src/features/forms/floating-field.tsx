import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Field, FieldLabel } from "@/ui/field";
import { AsteriskIcon } from "@/ui/icons";

const NOTCH =
	"absolute top-0 flex -translate-y-1/2 items-center bg-card px-1.5";

/**
 * A control with its label in the top-left of its outline and `end` in the top-right.
 * `plain` draws the label as text, for a control a label cannot point at.
 */
export function FloatingField({
	label,
	htmlFor,
	labelId,
	plain = false,
	required = false,
	end,
	invalid,
	disabled = false,
	below,
	children,
}: {
	label: string;
	htmlFor?: string;
	labelId?: string;
	plain?: boolean;
	required?: boolean;
	end?: ReactNode;
	invalid: boolean;
	disabled?: boolean;
	below?: ReactNode;
	children: ReactNode;
}) {
	const name = (
		<>
			<span className="truncate">{label}</span>
			{required && (
				<AsteriskIcon
					aria-hidden
					className="size-2.5 shrink-0 text-destructive"
				/>
			)}
		</>
	);
	const start = cn(
		NOTCH,
		"start-2 max-w-3/5 gap-0.5 text-xs font-normal text-muted-foreground group-focus-within/float:text-brand",
	);
	return (
		<Field data-invalid={invalid} data-disabled={disabled}>
			<div className="group/float relative">
				{children}
				{plain ? (
					<span id={labelId} className={start}>
						{name}
					</span>
				) : (
					<FieldLabel id={labelId} htmlFor={htmlFor} className={start}>
						{name}
					</FieldLabel>
				)}
				{end !== undefined && (
					<span className={cn(NOTCH, "end-2.5 max-w-2/5 gap-1")}>{end}</span>
				)}
			</div>
			{below}
		</Field>
	);
}
