import { useLingui } from "@lingui/react/macro";
import type { UseQueryResult } from "@tanstack/react-query";
import { type ReactNode, useId } from "react";
import { problemDetail } from "@/lib/errors";
import { cn } from "@/lib/utils";

export function HomeSection<TData>({
	title,
	action,
	query,
	placeholders,
	grid,
	children,
}: {
	title: string;
	action?: ReactNode;
	query: UseQueryResult<TData>;
	placeholders: number;
	grid: string;
	children: (data: TData) => ReactNode;
}) {
	const { t } = useLingui();
	const heading = useId();
	const content = query.status === "success" ? children(query.data) : undefined;
	if (query.status === "success" && content === null) return null;

	return (
		<section aria-labelledby={heading} className="flex flex-col gap-3">
			<div className="flex items-center justify-between gap-4">
				<h2 id={heading} className="text-base font-semibold">
					{title}
				</h2>
				{action}
			</div>
			{query.status === "error" ? (
				<p className="text-sm text-destructive">
					{problemDetail(query.error) ?? t`Could not load ${title}.`}
				</p>
			) : (
				<div className={cn("grid gap-3", grid)}>
					{content ??
						Array.from({ length: placeholders }, (_, index) => (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity
								key={index}
								aria-hidden
								className="min-h-24 animate-pulse rounded-panel border bg-card"
							/>
						))}
				</div>
			)}
		</section>
	);
}
