import { useLingui } from "@lingui/react/macro";
import type { ComponentTypeSummary } from "@tz-ps-conductor/sdk/generated/model";
import {
	type ComponentProps,
	type ReactNode,
	type Ref,
	useContext,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { PopupContainer } from "@/components/popup-container";
import { TypeSwitcher } from "@/features/components/type-switcher";
import { useTypeList } from "@/features/components/use-type-list";
import { track } from "@/features/product-tips/track";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	PanelLeftCloseIcon,
	PanelLeftIcon,
	SearchIcon,
	XIcon,
} from "@/ui/icons";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { Skeleton } from "@/ui/skeleton";

// Ends after its last row, up to the space it has, unless it `fill`s it. Below 48rem the
// grid stacks over its side panel, so the card's height is its flex basis, not its
// alignment.
export function TypeCard({
	fill = false,
	className,
	...props
}: ComponentProps<typeof Card> & { fill?: boolean }) {
	return (
		<Card
			className={cn(
				"min-h-0 min-w-0",
				fill ? "flex-1" : "flex-initial md:max-h-full md:flex-1 md:self-start",
				className,
			)}
			{...props}
		/>
	);
}

export interface TypeCardHeaderHandle {
	// The row filter, or the button that opens it where the bar has folded it away.
	focusFilter: () => void;
	filterHasFocus: () => boolean;
}

export interface TypeCardHeaderProps {
	ref?: Ref<TypeCardHeaderHandle>;
	titleId: string;
	project: string;
	name: string;
	version: string | undefined;
	type: string;
	declared: readonly ComponentTypeSummary[];
	counts: Readonly<Record<string, number>>;
	// The rows a filter leaves, while it hides any.
	shown?: number;
	quickFilter: string;
	onQuickFilterChange: (filter: string) => void;
	// Full view covers the components list, so the type needs its own menu.
	listCovered?: boolean;
	// After the filter, on its side of the bar.
	filterEnd?: ReactNode;
	// The bar's other side.
	children: ReactNode;
}

export function TypeCardHeader({
	ref,
	titleId,
	project,
	name,
	version,
	type,
	declared,
	counts,
	shown,
	quickFilter,
	onQuickFilterChange,
	listCovered = false,
	filterEnd,
	children,
}: TypeCardHeaderProps) {
	const { t } = useLingui();
	const container = useContext(PopupContainer);
	const toolbar = useRef<HTMLDivElement>(null);
	const searchButton = useRef<HTMLButtonElement>(null);
	const inlineFilter = useRef<HTMLInputElement>(null);
	useImperativeHandle(ref, () => {
		const hasFocus = (element: HTMLElement | null) =>
			element !== null && element === document.activeElement;
		return {
			focusFilter: () => {
				// Does nothing on an input the fold hides.
				inlineFilter.current?.focus();
				if (!hasFocus(inlineFilter.current)) searchButton.current?.focus();
			},
			filterHasFocus: () =>
				hasFocus(inlineFilter.current) || hasFocus(searchButton.current),
		};
	}, []);
	const [searchOpen, setSearchOpen] = useState(false);
	// A toolbar that widens past the fold shows the inline filter and hides the
	// pop-out's button, which would leave the pop-out hanging from nothing.
	useEffect(() => {
		const bar = toolbar.current;
		if (!searchOpen || !bar) return;
		const watch = new ResizeObserver(() => {
			if (searchButton.current?.checkVisibility?.() === false)
				setSearchOpen(false);
		});
		watch.observe(bar);
		return () => watch.disconnect();
	}, [searchOpen]);
	const listHidden = useTypeList((state) => state.hidden);
	const toggleList = useTypeList((state) => state.toggleHidden);
	const filter = (className: string, autoFocus = false) => (
		<InputGroup variant="filled" className={cn("h-8 rounded-md", className)}>
			<InputGroupAddon className="ps-3 text-foreground-secondary">
				<SearchIcon />
			</InputGroupAddon>
			<InputGroupInput
				ref={autoFocus ? undefined : inlineFilter}
				type="search"
				autoFocus={autoFocus}
				value={quickFilter}
				onChange={(event) => onQuickFilterChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key !== "Escape" || quickFilter === "") return;
					// The first Escape clears; only the next closes the pop-out.
					event.preventDefault();
					event.stopPropagation();
					onQuickFilterChange("");
				}}
				placeholder={t`Filter rows`}
				aria-label={t`Filter rows`}
				className="[&::-webkit-search-cancel-button]:hidden"
			/>
			{quickFilter !== "" && (
				<InputGroupAddon align="inline-end">
					<InputGroupButton
						size="icon-xs"
						aria-label={t`Clear filter`}
						onClick={() => onQuickFilterChange("")}
					>
						<XIcon />
					</InputGroupButton>
				</InputGroupAddon>
			)}
		</InputGroup>
	);
	return (
		<div
			ref={toolbar}
			className="@container/toolbar flex min-h-12 shrink-0 items-center gap-3 gap-y-2 border-b px-3 py-2 has-data-[slot=column-filters]:flex-wrap"
		>
			{/* Beside column filters the basis is the room every control needs with them folded,
			so the actions wrap below only where that does not fit. */}
			<div className="group/filters -ms-1 flex min-w-0 flex-1 items-center gap-3 overflow-x-clip ps-1 has-data-[slot=column-filters]:basis-auto">
				<div
					className={cn(
						"-my-2 flex items-center gap-3 self-stretch max-lg:hidden",
						listCovered && "hidden",
					)}
				>
					<Button
						variant="ghost"
						size="icon"
						aria-label={
							listHidden ? t`Show components list` : t`Hide components list`
						}
						title={
							listHidden ? t`Show components list` : t`Hide components list`
						}
						onClick={() => {
							toggleList();
							track("panel_toggled", {
								panel: "type_list",
								open: listHidden ? "yes" : "no",
							});
						}}
						className="text-muted-foreground"
					>
						{listHidden ? <PanelLeftIcon /> : <PanelLeftCloseIcon />}
					</Button>
					<span aria-hidden className="mx-0.5 w-px self-stretch bg-border" />
				</div>
				<h1
					id={titleId}
					className="flex min-w-0 items-center @max-3xl/toolbar:shrink-0 @4xl/toolbar:shrink-0"
				>
					<TypeSwitcher
						project={project}
						name={name}
						version={version ?? null}
						type={type}
						declared={declared}
						counts={counts}
						{...(shown !== undefined && { shown })}
					/>
				</h1>
				{filter(
					"w-auto min-w-40 shrink basis-55 group-has-data-[slot=column-filters]/filters:w-40 group-has-data-[slot=column-filters]/filters:basis-auto @max-4xl/toolbar:hidden",
				)}
				<Popover open={searchOpen} onOpenChange={setSearchOpen}>
					<PopoverTrigger
						render={
							<Button
								ref={searchButton}
								variant="ghost"
								size="icon-sm"
								aria-label={
									quickFilter === ""
										? t`Show the filter`
										: t`Show the filter, rows filtered`
								}
								title={
									quickFilter === ""
										? t`Show the filter`
										: t`Show the filter, rows filtered`
								}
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
					<PopoverContent
						container={container}
						align="start"
						aria-label={t`Filter rows`}
						className="w-64"
					>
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
