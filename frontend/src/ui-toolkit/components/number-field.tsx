import { NumberField as NumberFieldPrimitive } from "@base-ui/react/number-field";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import type * as React from "react";
import { useId } from "react";

const numberFieldVariants = cva(
	"flex w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-card text-base shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 has-aria-invalid:border-destructive has-aria-invalid:ring-3 has-aria-invalid:ring-destructive/20 data-disabled:cursor-not-allowed data-disabled:bg-muted data-disabled:opacity-60 md:text-sm dark:has-aria-invalid:border-destructive/50 dark:has-aria-invalid:ring-destructive/40",
	{
		variants: {
			size: {
				sm: "h-control-sm px-2",
				md: "h-control px-3",
			},
		},
		defaultVariants: { size: "md" },
	},
);

function NumberField({
	className,
	size = "md",
	unit,
	placeholder,
	"aria-label": ariaLabel,
	"aria-invalid": ariaInvalid,
	"aria-describedby": ariaDescribedBy,
	...props
}: NumberFieldPrimitive.Root.Props &
	VariantProps<typeof numberFieldVariants> &
	Pick<
		React.ComponentProps<"input">,
		"placeholder" | "aria-label" | "aria-invalid" | "aria-describedby"
	> & { unit?: React.ReactNode }) {
	const unitId = useId();
	return (
		<NumberFieldPrimitive.Root data-slot="number-field" {...props}>
			<NumberFieldPrimitive.Group
				data-slot="number-field-group"
				// Tells axe the unit belongs to an inactive control, which contrast exempts.
				aria-disabled={props.disabled || undefined}
				className={cn(numberFieldVariants({ size, className }))}
			>
				<NumberFieldPrimitive.Input
					data-slot="number-field-input"
					placeholder={placeholder}
					aria-label={ariaLabel}
					aria-invalid={ariaInvalid}
					aria-describedby={
						[ariaDescribedBy, unit && unitId].filter(Boolean).join(" ") ||
						undefined
					}
					className="h-full min-w-0 flex-1 bg-transparent tabular-nums outline-none placeholder:text-foreground-faint disabled:cursor-not-allowed"
				/>
				{unit && (
					<span
						id={unitId}
						data-slot="number-field-unit"
						className="shrink-0 text-muted-foreground"
					>
						{unit}
					</span>
				)}
			</NumberFieldPrimitive.Group>
		</NumberFieldPrimitive.Root>
	);
}

export { NumberField };
