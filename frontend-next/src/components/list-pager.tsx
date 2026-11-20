import { useLingui } from "@lingui/react/macro";
import { Link, type LinkComponentProps } from "@tanstack/react-router";
import {
	Pagination,
	PaginationContent,
	PaginationEllipsis,
	PaginationItem,
	PaginationLink,
	PaginationNext,
	PaginationPrevious,
} from "@/ui/pagination";

function PageLink({
	page,
	...props
}: { page: number } & Omit<LinkComponentProps, "to" | "search">) {
	return (
		<Link
			to="."
			search={(prev: Record<string, unknown>) => ({
				...prev,
				page: page === 1 ? undefined : page,
			})}
			activeOptions={{ exact: true }}
			{...props}
		/>
	);
}

export function ListPager({
	page,
	total,
	pageSize,
}: {
	page: number;
	total: number;
	pageSize: number;
}) {
	const { t, i18n } = useLingui();
	const last = Math.ceil(total / pageSize);
	if (last <= 1) return null;
	const shown = [
		...new Set(
			[1, page - 1, page, page + 1, last].filter((n) => n >= 1 && n <= last),
		),
	].sort((a, b) => a - b);
	const from = i18n.number((page - 1) * pageSize + 1);
	const to = i18n.number(Math.min(page * pageSize, total));
	const count = i18n.number(total);

	return (
		<div className="flex flex-wrap items-center justify-between gap-3">
			<p className="text-sm text-muted-foreground">{t`${from}–${to} of ${count}`}</p>
			<Pagination className="mx-0 w-auto">
				<PaginationContent className="flex-wrap">
					<PaginationItem>
						<PaginationPrevious
							render={<PageLink page={page - 1} disabled={page === 1} />}
						/>
					</PaginationItem>
					{shown.flatMap((n, i) => [
						n - (shown[i - 1] ?? n) > 1 && (
							<PaginationItem key={`gap-${n}`}>
								<PaginationEllipsis />
							</PaginationItem>
						),
						<PaginationItem key={n}>
							<PaginationLink
								isActive={n === page}
								render={<PageLink page={n} />}
							>
								{i18n.number(n)}
							</PaginationLink>
						</PaginationItem>,
					])}
					<PaginationItem>
						<PaginationNext
							render={<PageLink page={page + 1} disabled={page === last} />}
						/>
					</PaginationItem>
				</PaginationContent>
			</Pagination>
		</div>
	);
}
