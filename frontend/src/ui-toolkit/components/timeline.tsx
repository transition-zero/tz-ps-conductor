import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import type * as React from "react";

function Timeline({ className, ...props }: React.ComponentProps<"ol">) {
	return (
		<ol
			data-slot="timeline"
			className={cn("flex flex-col py-1", className)}
			{...props}
		/>
	);
}

function TimelineItem({
	className,
	current = false,
	children,
	...props
}: React.ComponentProps<"li"> & { current?: boolean }) {
	return (
		<li
			data-slot="timeline-item"
			data-current={current || undefined}
			className={cn(
				"group/timeline-item flex h-10 items-stretch gap-2 ps-3.5 pe-3 text-sm text-foreground-secondary data-current:text-foreground",
				className,
			)}
			{...props}
		>
			<span
				aria-hidden="true"
				className="flex w-[18px] shrink-0 flex-col items-center"
			>
				<span
					data-slot="timeline-rail"
					className="w-px flex-1 bg-border-strong group-first/timeline-item:invisible"
				/>
				<span
					data-slot="timeline-marker"
					className="size-2.5 shrink-0 rounded-full border-[1.5px] border-foreground bg-card group-data-current/timeline-item:border-brand group-data-current/timeline-item:bg-brand"
				/>
				<span
					data-slot="timeline-rail"
					className="w-px flex-1 bg-border-strong group-last/timeline-item:invisible"
				/>
			</span>
			{children}
		</li>
	);
}

function TimelineLink({
	className,
	render,
	...props
}: useRender.ComponentProps<"a">) {
	return useRender({
		defaultTagName: "a",
		props: mergeProps<"a">(
			{
				className: cn(
					"flex min-w-0 flex-1 items-center gap-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
					className,
				),
			},
			props,
		),
		render,
		state: { slot: "timeline-link" },
	});
}

function TimelineTime({ className, ...props }: React.ComponentProps<"time">) {
	return (
		<time
			data-slot="timeline-time"
			className={cn("ms-auto shrink-0 text-foreground tabular-nums", className)}
			{...props}
		/>
	);
}

export { Timeline, TimelineItem, TimelineLink, TimelineTime };
