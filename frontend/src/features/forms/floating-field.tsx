import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Field, FieldLabel } from "@/ui/field";
import { AsteriskIcon } from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

// A piece of the outline's top edge, whose background breaks the border behind it.
const NOTCH = "pointer-events-auto flex items-center bg-card px-1.5";

/**
 * A control with its label in the top-left of its outline and `end` in the top-right.
 * The two share the edge, `end` giving way first. `plain` draws the label as text, for
 * a control a label cannot point at. `labelTip` shows in a tooltip on the label.
 */
export function FloatingField({
	label,
	htmlFor,
	labelId,
	labelTip,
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
	labelTip?: ReactNode;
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
	// Coloured while the control has focus, not while `end`'s ⓘ does.
	const start = cn(
		NOTCH,
		"min-w-10 gap-0.5 text-xs font-normal text-muted-foreground group-has-[:is(input:focus,textarea:focus,[role=switch]:focus,[role=combobox]:focus)]/float:text-brand",
	);
	const labelElement = plain ? (
		<span id={labelId} className={start}>
			{name}
		</span>
	) : (
		<FieldLabel id={labelId} htmlFor={htmlFor} className={start}>
			{name}
		</FieldLabel>
	);
	return (
		<Field data-invalid={invalid} data-disabled={disabled}>
			<div className="group/float relative">
				{children}
				<div className="pointer-events-none absolute inset-x-2 top-0 flex -translate-y-1/2 items-center justify-between gap-2">
					{labelTip === undefined ? (
						labelElement
					) : (
						<Tooltip>
							<TooltipTrigger render={labelElement} />
							<TooltipContent>{labelTip}</TooltipContent>
						</Tooltip>
					)}
					{end !== undefined && (
						<span className={cn(NOTCH, "min-w-0 shrink-100 gap-1")}>{end}</span>
					)}
				</div>
			</div>
			{below}
		</Field>
	);
}
