import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import type { VariantProps } from "class-variance-authority";
import { createContext, useContext } from "react";
import { cn } from "@/lib/utils";
import { Toggle, type toggleVariants } from "@/ui/toggle";

const ToggleGroupContext =
	createContext<VariantProps<typeof toggleVariants>["size"]>("default");

function ToggleGroup({
	className,
	size = "default",
	children,
	...props
}: ToggleGroupPrimitive.Props & VariantProps<typeof toggleVariants>) {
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
}: React.ComponentProps<typeof Toggle>) {
	const size = useContext(ToggleGroupContext);
	return (
		<Toggle
			data-slot="toggle-group-item"
			size={size}
			className={cn("shrink-0 focus-visible:z-10", className)}
			{...props}
		/>
	);
}

export { ToggleGroup, ToggleGroupItem };
