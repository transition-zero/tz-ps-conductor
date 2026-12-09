import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { cva, type VariantProps } from "class-variance-authority";
import { createContext, useContext } from "react";
import { cn } from "@/lib/utils";
import { Toggle } from "@/ui/toggle";

// The design draws a page's switch at `default`, and one in a dialog at `sm`, or `xs` for a compact one.
const toggleGroupVariants = cva(
	"inline-flex w-fit items-center gap-0.5 rounded-lg p-0.75",
	{
		variants: {
			size: {
				xs: "bg-accent",
				sm: "bg-accent",
				default: "bg-foreground/5",
			},
		},
		defaultVariants: {
			size: "default",
		},
	},
);

const toggleGroupItemVariants = cva(
	"shrink-0 rounded-[calc(var(--radius)-3px)] text-[color:color-mix(in_srgb,var(--foreground-secondary)_65%,var(--muted-foreground))] focus-visible:z-10 [&_svg:not([class*='size-'])]:size-3.5",
	{
		variants: {
			size: {
				xs: "h-5.5 px-2.5 text-xs data-pressed:bg-popover data-pressed:shadow-[0_1px_2px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.04)]",
				sm: "h-6.5 px-2.5 text-sm data-pressed:bg-popover data-pressed:shadow-[0_1px_2px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.04)]",
				default:
					"h-7.5 px-3.5 text-[13.5px] data-pressed:bg-card data-pressed:shadow-[0_1px_2px_rgb(0_0_0/0.06),0_2px_8px_rgb(0_0_0/0.07)]",
			},
		},
		defaultVariants: {
			size: "default",
		},
	},
);

type ToggleGroupSize = VariantProps<typeof toggleGroupVariants>["size"];

const ToggleGroupContext = createContext<ToggleGroupSize>("default");

function ToggleGroup({
	className,
	size = "default",
	children,
	...props
}: ToggleGroupPrimitive.Props & VariantProps<typeof toggleGroupVariants>) {
	return (
		<ToggleGroupPrimitive
			data-slot="toggle-group"
			className={cn(toggleGroupVariants({ size }), className)}
			{...props}
		>
			<ToggleGroupContext.Provider value={size}>
				{children}
			</ToggleGroupContext.Provider>
		</ToggleGroupPrimitive>
	);
}

function ToggleGroupItem({
	className,
	...props
}: Omit<React.ComponentProps<typeof Toggle>, "size">) {
	const size = useContext(ToggleGroupContext);
	return (
		<Toggle
			data-slot="toggle-group-item"
			className={cn(toggleGroupItemVariants({ size }), className)}
			{...props}
		/>
	);
}

export { ToggleGroup, ToggleGroupItem };
