import type * as React from "react";
import { cn } from "@/lib/utils";

// The label sits on the control's top border, on the dialog's card colour, so the border
// stops either side of it.
function FloatingField({
	label,
	htmlFor,
	aside,
	error,
	className,
	children,
}: {
	label: React.ReactNode;
	htmlFor: string;
	aside?: React.ReactNode;
	error?: React.ReactNode;
	className?: string;
	children: React.ReactNode;
}) {
	return (
		<div data-slot="floating-field" className={cn("flex flex-col", className)}>
			<div className="group/field relative *:data-[slot=select-trigger]:h-11.5 *:data-[slot=select-trigger]:w-full *:data-[slot=select-trigger]:rounded-lg *:data-[slot=select-trigger]:px-3 *:data-[slot=select-trigger]:text-form">
				{children}
				<label
					htmlFor={htmlFor}
					className="pointer-events-none absolute start-2 top-0 -translate-y-1/2 bg-card px-1.25 text-[12.8px] leading-[14.4px] text-muted-foreground group-focus-within/field:text-brand"
				>
					{label}
				</label>
				{aside !== undefined && (
					<span className="absolute end-2.5 top-0 flex -translate-y-1/2 bg-card px-1.25">
						{aside}
					</span>
				)}
			</div>
			{error !== undefined && (
				<p className="mt-1.5 text-xs text-destructive">{error}</p>
			)}
		</div>
	);
}

export { FloatingField };
