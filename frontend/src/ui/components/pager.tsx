// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. Previous and
// Next over numbered pages, which the registry's `pagination` links cannot turn off at
// either end. `shadcn add` never touches it.
import type { ReactNode } from "react";
import { Button } from "@/ui/components/button";

interface PagerProps {
	label: string;
	// Counts from 1.
	page: number;
	pages: number | undefined;
	onPage: (page: number) => void;
	summary?: ReactNode;
	position?: ReactNode;
	// What one click moves over, as "8 generators", which names Previous and Next.
	step?: string;
}

export function Pager({
	label,
	page,
	pages,
	onPage,
	summary,
	position,
	step,
}: PagerProps) {
	return (
		<nav
			aria-label={label}
			className="flex flex-wrap items-center justify-between gap-2 text-sm"
		>
			<span className="text-muted-foreground">{summary}</span>
			<div className="flex items-center gap-1.5">
				<Button
					variant="outline"
					size="sm"
					aria-label={step === undefined ? undefined : `Previous ${step}`}
					disabled={page <= 1}
					onClick={() => onPage(page - 1)}
				>
					Previous
				</Button>
				{position !== undefined && <span className="px-1.5">{position}</span>}
				<Button
					variant="outline"
					size="sm"
					aria-label={step === undefined ? undefined : `Next ${step}`}
					disabled={pages === undefined || page >= pages}
					onClick={() => onPage(page + 1)}
				>
					Next
				</Button>
			</div>
		</nav>
	);
}
