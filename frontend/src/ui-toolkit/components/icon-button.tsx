import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const iconButtonVariants = cva(
	"inline-flex shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-all outline-none select-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-accent aria-expanded:text-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
	{
		variants: {
			size: {
				sm: "size-control-sm [&_svg:not([class*='size-'])]:size-3.5",
				md: "size-[30px] [&_svg:not([class*='size-'])]:size-[15px]",
			},
		},
		defaultVariants: { size: "md" },
	},
);

function IconButton({
	className,
	size = "md",
	...props
}: ButtonPrimitive.Props &
	VariantProps<typeof iconButtonVariants> & { "aria-label": string }) {
	return (
		<ButtonPrimitive
			data-slot="icon-button"
			className={cn(iconButtonVariants({ size, className }))}
			{...props}
		/>
	);
}

export { IconButton, iconButtonVariants };
