import { Toolbar as ToolbarPrimitive } from "@base-ui/react/toolbar";
import { cn } from "cn";

function Toolbar({ className, ...props }: ToolbarPrimitive.Root.Props) {
	return (
		<ToolbarPrimitive.Root
			data-slot="toolbar"
			className={cn(
				"inline-flex w-fit items-center gap-0.5 rounded-toolbar border border-border bg-muted p-1 shadow-float data-[orientation=vertical]:flex-col",
				className,
			)}
			{...props}
		/>
	);
}

function ToolbarGroup({ className, ...props }: ToolbarPrimitive.Group.Props) {
	return (
		<ToolbarPrimitive.Group
			data-slot="toolbar-group"
			className={cn(
				"flex items-center gap-0.5 in-data-[orientation=vertical]:flex-col",
				className,
			)}
			{...props}
		/>
	);
}

function ToolbarButton({
	className,
	...props
}: ToolbarPrimitive.Button.Props & { "aria-label": string }) {
	return (
		<ToolbarPrimitive.Button
			data-slot="toolbar-button"
			className={cn(
				"inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-foreground-secondary outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 data-pressed:bg-brand data-pressed:text-brand-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[15px]",
				className,
			)}
			{...props}
		/>
	);
}

function ToolbarSeparator({
	className,
	...props
}: ToolbarPrimitive.Separator.Props) {
	return (
		<ToolbarPrimitive.Separator
			data-slot="toolbar-separator"
			className={cn(
				"shrink-0 bg-border data-[orientation=horizontal]:mx-1 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-6 data-[orientation=vertical]:my-1 data-[orientation=vertical]:h-6 data-[orientation=vertical]:w-px",
				className,
			)}
			{...props}
		/>
	);
}

export { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator };
