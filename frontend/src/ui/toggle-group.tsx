import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { cva, type VariantProps } from "class-variance-authority";
import { createContext, useContext } from "react";
import { cn } from "@/lib/utils";
import { Toggle } from "@/ui/toggle";

// The design draws a page's switch at `default`, and one in a dialog at `sm`, or `xs` for a compact one.
const toggleGroupItemVariants = cva(
	"shrink-0 focus-visible:z-10 dark:data-pressed:bg-brand-soft dark:data-pressed:inset-ring dark:data-pressed:inset-ring-brand-line [&_svg:not([class*='size-'])]:size-3.5",
	{
		variants: {
			size: {
				xs: "h-5.5 px-2.5 text-xs",
				sm: "h-6.5 px-2.5 text-sm",
				default: "h-7.5 px-3.5 text-[13.5px]",
			},
		},
		defaultVariants: {
			size: "default",
		},
	},
);

type ToggleGroupSize = VariantProps<typeof toggleGroupItemVariants>["size"];

const ToggleGroupContext = createContext<ToggleGroupSize>("default");

function ToggleGroup({
	className,
	size = "default",
	children,
	...props
}: ToggleGroupPrimitive.Props & { size?: ToggleGroupSize }) {
	return (
		<ToggleGroupPrimitive
			data-slot="toggle-group"
			className={cn(
				"inline-flex w-fit items-center gap-0.5 rounded-md bg-foreground/5 p-0.75",
				className,
			)}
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
