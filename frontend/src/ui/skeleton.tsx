import { cn } from "@/lib/utils";

function Skeleton({
	className,
	shimmer = false,
	...props
}: React.ComponentProps<"div"> & { shimmer?: boolean }) {
	return (
		<div
			data-slot="skeleton"
			data-shimmer={shimmer || undefined}
			className={cn(
				"rounded-md bg-muted",
				shimmer
					? "relative overflow-hidden motion-safe:after:absolute motion-safe:after:inset-0 motion-safe:after:animate-shimmer motion-safe:after:bg-linear-to-r motion-safe:after:from-transparent motion-safe:after:via-foreground/15 motion-safe:after:to-transparent"
					: "motion-safe:animate-pulse",
				className,
			)}
			{...props}
		/>
	);
}

export { Skeleton };
