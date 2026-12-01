import { useLingui } from "@lingui/react/macro";
import type { ComponentTypeSummary } from "@tz-ps-conductor/sdk/generated/model";
import { type ComponentProps, type ReactNode, useContext } from "react";
import { PopupContainer } from "@/components/popup-container";
import { TypeSwitcher } from "@/features/components/type-switcher";
import { useTypeList } from "@/features/components/use-type-list";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { PanelLeftCloseIcon, PanelLeftIcon, SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { Skeleton } from "@/ui/skeleton";

export function TypeCard({ className, ...props }: ComponentProps<typeof Card>) {
	return (
		<Card className={cn("min-h-0 min-w-0 flex-1", className)} {...props} />
	);
}

export interface TypeCardHeaderProps {
	titleId: string;
	project: string;
	name: string;
	version: string | undefined;
	type: string;
	declared: readonly ComponentTypeSummary[];
	counts: Readonly<Record<string, number>>;
	quickFilter: string;
	onQuickFilterChange: (filter: string) => void;
	// After the filter, on its side of the bar.
	filterEnd?: ReactNode;
	// The bar's other side.
	children: ReactNode;
}

export function TypeCardHeader({
	titleId,
	project,
	name,
	version,
	type,
	declared,
	counts,
	quickFilter,
	onQuickFilterChange,
	filterEnd,
	children,
}: TypeCardHeaderProps) {
	const { t } = useLingui();
	const container = useContext(PopupContainer);
	const listHidden = useTypeList((state) => state.hidden);
	const toggleList = useTypeList((state) => state.toggleHidden);
	const filter = (className: string, autoFocus = false) => (
		<InputGroup variant="filled" className={cn("h-8 rounded-md", className)}>
			<InputGroupAddon className="ps-3 text-foreground-secondary">
				<SearchIcon />
			</InputGroupAddon>
			<InputGroupInput
				type="search"
				autoFocus={autoFocus}
				value={quickFilter}
				onChange={(event) => onQuickFilterChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key !== "Escape" || quickFilter === "") return;
					event.preventDefault();
					onQuickFilterChange("");
				}}
				placeholder={t`Filter rows`}
				aria-label={t`Filter rows`}
			/>
		</InputGroup>
	);
	return (
		<div className="@container/toolbar flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
			<div className="flex min-w-0 flex-1 items-center gap-3">
				<div className="flex items-center gap-3 self-stretch max-lg:hidden">
					<Button
						variant="ghost"
						size="icon"
						aria-label={
							listHidden ? t`Show components list` : t`Hide components list`
						}
						title={
							listHidden ? t`Show components list` : t`Hide components list`
						}
						onClick={toggleList}
						className="text-muted-foreground"
					>
						{listHidden ? <PanelLeftIcon /> : <PanelLeftCloseIcon />}
					</Button>
					<span aria-hidden className="mx-0.5 w-px self-stretch bg-border" />
				</div>
				<h1 id={titleId} className="flex min-w-0 items-center">
					<TypeSwitcher
						project={project}
						name={name}
						version={version ?? null}
						type={type}
						declared={declared}
						counts={counts}
					/>
				</h1>
				{filter("w-55 min-w-40 shrink @max-4xl/toolbar:hidden")}
				<Popover>
					<PopoverTrigger
						render={
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={t`Show the filter`}
								title={t`Filter rows`}
								className="relative hidden @max-4xl/toolbar:inline-flex"
							/>
						}
					>
						<SearchIcon />
						{quickFilter !== "" && (
							<span
								aria-hidden
								className="absolute end-1 top-1 size-1.5 rounded-full bg-brand"
							/>
						)}
					</PopoverTrigger>
					<PopoverContent container={container} align="start" className="w-64">
						{filter("w-full", true)}
					</PopoverContent>
				</Popover>
				{filterEnd}
			</div>
			<div className="ms-auto flex shrink-0 items-center gap-3 @max-sm/toolbar:gap-1">
				{children}
			</div>
		</div>
	);
}

const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f"];
const SKELETON_COLUMNS = ["a", "b", "c", "d", "e"];

export function TypeCardSkeleton() {
	return (
		<div className="flex flex-col">
			{SKELETON_ROWS.map((row) => (
				<div key={row} className="flex h-9 items-center gap-6 border-b px-4">
					{SKELETON_COLUMNS.map((column) => (
						<Skeleton key={column} className="h-3 flex-1 bg-foreground/8" />
					))}
				</div>
			))}
		</div>
	);
}
