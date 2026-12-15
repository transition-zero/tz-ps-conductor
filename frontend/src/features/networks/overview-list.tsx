import { Link, type LinkOptions } from "@tanstack/react-router";
import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";
import { ArrowRight, ChevronRight } from "@/ui/icons";

export function OverviewList({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<ul
			aria-label={label}
			className="flex flex-col divide-y overflow-hidden rounded-inset bg-background text-sm"
		>
			{children}
		</ul>
	);
}

export function OverviewListSection({
	label,
	headingClassName,
	children,
}: {
	label: string;
	headingClassName?: string;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1.5">
			<h3
				className={cn(
					"text-xs font-medium text-muted-foreground",
					headingClassName,
				)}
			>
				{label}
			</h3>
			{children}
		</div>
	);
}

export function OverviewListMore({
	link,
	children,
}: {
	link: LinkOptions;
	children: ReactNode;
}) {
	return (
		<li>
			<Link
				{...link}
				className="flex items-center gap-1 px-3 py-2 font-medium text-foreground-secondary hover:text-foreground"
			>
				{children}
				<ArrowRight className="size-3.5" />
			</Link>
		</li>
	);
}

export function OverviewListRow({
	link,
	linkRef,
	name,
	value,
	help,
}: {
	link: LinkOptions;
	linkRef?: Ref<HTMLAnchorElement>;
	name: string;
	value?: ReactNode;
	help?: ReactNode;
}) {
	return (
		<li className="group relative flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-foreground/5">
			<span className="flex min-w-0 flex-1 items-center gap-1">
				{/* The link's ::after covers the row; anything clickable in it sits above with `relative`. */}
				<Link
					ref={linkRef}
					{...link}
					className="min-w-0 wrap-anywhere text-foreground-secondary outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
				>
					{name}
				</Link>
				{help && <span className="relative">{help}</span>}
			</span>
			{value !== undefined && (
				<span className="max-w-1/2 shrink-0 text-end tabular-nums">
					{value}
				</span>
			)}
			<ChevronRight className="pointer-events-none size-3.5 shrink-0 text-foreground-faint opacity-0 transition-opacity group-hover:opacity-100" />
		</li>
	);
}

export function OverviewListValue({
	value,
	unit,
}: {
	value: string;
	unit?: string | null;
}) {
	return (
		<span className="flex items-baseline justify-end gap-1.5">
			<span className="font-medium text-foreground">{value}</span>
			{unit && <span className="text-xs text-muted-foreground">{unit}</span>}
		</span>
	);
}
