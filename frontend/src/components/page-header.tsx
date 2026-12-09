import type { ReactNode } from "react";
import { useScrolledPast } from "@/hooks/use-scrolled-past";
import { cn } from "@/lib/utils";

export function PageHeader({ children }: { children: ReactNode }) {
	const scrolledPast = useScrolledPast();
	return (
		<header
			data-scrolled={scrolledPast}
			className={cn(
				"group/page-header sticky top-(--shell-height) z-20 border-b bg-background transition-all duration-200 motion-reduce:transition-none",
				scrolledPast ? "mb-11 py-2 shadow-sm" : "mb-6 border-transparent pt-8",
			)}
		>
			<div className="mx-auto flex max-w-310 flex-wrap items-center gap-x-4 gap-y-3 px-4">
				{children}
			</div>
		</header>
	);
}

export function PageHeaderTitle({ children }: { children: ReactNode }) {
	return (
		<h1 className="me-auto font-heading text-2xl/9 font-semibold transition-all duration-200 group-data-[scrolled=true]/page-header:text-xl/8 motion-reduce:transition-none">
			{children}
		</h1>
	);
}

export function PageHeaderActions({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<div className={cn("contents sm:flex sm:items-center sm:gap-3", className)}>
			{children}
		</div>
	);
}
