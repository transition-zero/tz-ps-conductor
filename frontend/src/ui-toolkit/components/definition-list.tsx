import { cn } from "cn";
import type * as React from "react";

function DefinitionList({ className, ...props }: React.ComponentProps<"dl">) {
	return (
		<dl
			data-slot="definition-list"
			className={cn("flex flex-col gap-0.5", className)}
			{...props}
		/>
	);
}

function DefinitionItem({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="definition-item"
			className={cn(
				"flex min-h-[34px] items-center gap-3 rounded-[10px] px-2 py-[5px] text-sm",
				className,
			)}
			{...props}
		/>
	);
}

function DefinitionTerm({ className, ...props }: React.ComponentProps<"dt">) {
	return (
		<dt
			data-slot="definition-term"
			className={cn(
				"flex shrink-0 items-center gap-3 text-foreground [&_svg]:size-[18px] [&_svg]:shrink-0 [&_svg]:text-foreground-secondary",
				className,
			)}
			{...props}
		/>
	);
}

function DefinitionDetails({
	className,
	...props
}: React.ComponentProps<"dd">) {
	return (
		<dd
			data-slot="definition-details"
			className={cn(
				"flex min-w-0 flex-1 items-center justify-end gap-1.5 truncate text-end text-foreground-secondary",
				className,
			)}
			{...props}
		/>
	);
}

export { DefinitionDetails, DefinitionItem, DefinitionList, DefinitionTerm };
