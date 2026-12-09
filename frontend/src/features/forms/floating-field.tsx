import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Field, FieldLabel } from "@/ui/field";
import { AsteriskIcon } from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

// A piece of the outline's top edge, whose background breaks the border behind it.
// A 14px line box, enough for the 12px text's descenders and still clear of a control
// centred in the outline.
const NOTCH =
	"pointer-events-auto flex items-center bg-card px-1.5 leading-3.5";

/**
 * A control with its label in the top-left of its outline and `end` in the top-right.
 * The two share the edge, `end` giving way first. `help` sits right after the label.
 * `plain` draws the label as text, for a control a label cannot point at. `rests` sets
 * the label inside an empty, unfocused text control, at the control's own size, until it
 * is focused or filled; the control must then carry a `placeholder` (a space will do) and
 * hide it until focused.
 */
export function FloatingField({
	label,
	htmlFor,
	labelId,
	labelTip,
	plain = false,
	required = false,
	end,
	help,
	invalid,
	disabled = false,
	rests = false,
	below,
	children,
}: {
	label: ReactNode;
	htmlFor?: string;
	labelId?: string;
	labelTip?: ReactNode;
	plain?: boolean;
	required?: boolean;
	end?: ReactNode;
	help?: ReactNode;
	invalid: boolean;
	disabled?: boolean;
	rests?: boolean;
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
	// Coloured while the control has focus, not while `end`'s ⓘ does. Disabled, the
	// text fades rather than the label: a faded notch lets the outline show through.
	const start = cn(
		NOTCH,
		help === undefined && "min-w-10",
		"gap-0.5 text-xs font-normal text-muted-foreground group-has-[:is(input:focus,textarea:focus,[role=switch]:focus,[role=combobox]:focus)]/float:text-brand group-data-[disabled=true]/field:text-foreground-faint group-data-[disabled=true]/field:opacity-100",
		rests &&
			"origin-left transition-all duration-200 ease-out group-has-[input:placeholder-shown:not(:focus)]/float:translate-y-5.75 group-has-[input:placeholder-shown:not(:focus)]/float:scale-108 group-has-[textarea:placeholder-shown:not(:focus)]/float:translate-y-6 group-has-[textarea:placeholder-shown:not(:focus)]/float:scale-108 group-has-[:is(input,textarea):placeholder-shown:not(:focus)]/float:bg-transparent motion-reduce:transition-none",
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
					<span className="flex min-w-0 items-center">
						{labelTip === undefined ? (
							labelElement
						) : (
							<Tooltip>
								<TooltipTrigger render={labelElement} />
								<TooltipContent>{labelTip}</TooltipContent>
							</Tooltip>
						)}
						{help !== undefined && (
							// Overlaps the label's padding, as the ⓘ's 24px target pads its 14px icon.
							<span className={cn(NOTCH, "-ms-1.5 shrink-0 ps-0 pe-0.5")}>
								{help}
							</span>
						)}
					</span>
					{end !== undefined && (
						<span
							className={cn(
								NOTCH,
								"min-w-0 shrink-100 gap-1 *:data-[slot=popover-trigger]:last:-me-1.25",
							)}
						>
							{end}
						</span>
					)}
				</div>
			</div>
			{below}
		</Field>
	);
}
