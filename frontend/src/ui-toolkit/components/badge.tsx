import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const badgeVariants = cva(
	"group/badge inline-flex h-[22px] w-fit shrink-0 items-center justify-center gap-[5px] overflow-hidden rounded-badge border px-2 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 [&>svg]:pointer-events-none [&>svg]:size-3!",
	{
		variants: {
			tone: {
				neutral: "border-border-strong bg-muted text-foreground-secondary",
				success: "border-success/25 bg-success/10 text-success",
				warning: "border-warning/25 bg-warning/10 text-warning",
				destructive: "border-destructive/25 bg-destructive/10 text-destructive",
			},
		},
		defaultVariants: {
			tone: "neutral",
		},
	},
);

function Badge({
	className,
	tone = "neutral",
	render,
	...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
	return useRender({
		defaultTagName: "span",
		props: mergeProps<"span">(
			{
				className: cn(badgeVariants({ tone }), className),
			},
			props,
		),
		render,
		state: {
			slot: "badge",
			tone,
		},
	});
}

export { Badge, badgeVariants };
