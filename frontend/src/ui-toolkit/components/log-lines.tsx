import { cn } from "cn";
import type * as React from "react";
import { ScrollArea } from "./scroll-area";

function LogLines({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="log-lines"
			className={cn("flex flex-col gap-2", className)}
			{...props}
		/>
	);
}

function LogLinesFilter({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="log-lines-filter"
			className={cn("flex items-center gap-3", className)}
			{...props}
		/>
	);
}

function LogLinesList({
	className,
	children,
	...props
}: React.ComponentProps<typeof ScrollArea>) {
	return (
		<ScrollArea
			role="log"
			className={cn("min-h-0 rounded-lg border bg-background", className)}
			{...props}
		>
			<ol
				data-slot="log-lines-list"
				className="py-1.5 font-sans text-[13px] leading-5 tabular-nums"
			>
				{children}
			</ol>
		</ScrollArea>
	);
}

function LogLine({
	className,
	level = "info",
	...props
}: React.ComponentProps<"li"> & { level?: "info" | "warn" | "error" }) {
	return (
		<li
			data-slot="log-line"
			data-level={level}
			className={cn(
				"group/log-line flex items-start gap-3 px-3 py-[3px] text-foreground-secondary data-[level=error]:text-destructive data-[level=warn]:text-warning",
				className,
			)}
			{...props}
		/>
	);
}

const LEAD =
	"shrink-0 whitespace-nowrap text-foreground tabular-nums group-data-[level=error]/log-line:text-destructive group-data-[level=warn]/log-line:text-warning";

function LogLineTime({ className, ...props }: React.ComponentProps<"span">) {
	return (
		<span
			data-slot="log-line-time"
			className={cn("min-w-12", LEAD, className)}
			{...props}
		/>
	);
}

function LogLineLevel({ className, ...props }: React.ComponentProps<"span">) {
	return (
		<span
			data-slot="log-line-level"
			className={cn("w-9", LEAD, className)}
			{...props}
		/>
	);
}

function LogLineMessage({ className, ...props }: React.ComponentProps<"span">) {
	return (
		<span
			data-slot="log-line-message"
			className={cn(
				"min-w-0 flex-1 break-words whitespace-pre-wrap",
				className,
			)}
			{...props}
		/>
	);
}

export {
	LogLine,
	LogLineLevel,
	LogLineMessage,
	LogLines,
	LogLinesFilter,
	LogLinesList,
	LogLineTime,
};
