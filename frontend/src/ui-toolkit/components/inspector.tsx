import { ChevronDownIcon } from "@transitionzero/ui/icons";
import { cn } from "cn";
import type * as React from "react";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "./collapsible";

function Inspector({ className, ...props }: React.ComponentProps<"aside">) {
	return (
		<aside
			data-slot="inspector"
			className={cn(
				"flex w-90 flex-col overflow-hidden rounded-panel border border-border bg-card text-card-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function InspectorHeader({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="inspector-header"
			className={cn(
				"flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4",
				className,
			)}
			{...props}
		/>
	);
}

function InspectorTitle({ className, ...props }: React.ComponentProps<"h2">) {
	return (
		<h2
			data-slot="inspector-title"
			className={cn(
				"flex min-w-0 items-center gap-2 truncate text-base font-semibold [&>svg]:size-4 [&>svg]:shrink-0",
				className,
			)}
			{...props}
		/>
	);
}

function InspectorBody({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="inspector-body"
			className={cn("min-h-0 flex-1 overflow-y-auto", className)}
			{...props}
		/>
	);
}

function InspectorSection({
	title,
	defaultOpen = true,
	className,
	children,
	...props
}: Omit<React.ComponentProps<typeof Collapsible>, "title"> & {
	title: React.ReactNode;
}) {
	return (
		<Collapsible
			data-slot="inspector-section"
			defaultOpen={defaultOpen}
			className={cn("border-b border-border px-4 last:border-b-0", className)}
			{...props}
		>
			<CollapsibleTrigger className="flex h-11 w-full items-center justify-between rounded-lg text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
				{title}
				<ChevronDownIcon className="size-3.5 transition-transform in-data-panel-open:rotate-180" />
			</CollapsibleTrigger>
			<CollapsibleContent className="flex flex-col gap-4 pb-4">
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
}

export {
	Inspector,
	InspectorBody,
	InspectorHeader,
	InspectorSection,
	InspectorTitle,
};
