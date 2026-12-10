import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	type CSSProperties,
	type KeyboardEvent,
	memo,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { finiteSum as sum } from "@/components/chart/range";
import { entryId, useChartStore } from "@/components/chart/store";
import type { ChartEntry } from "@/components/chart/types";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { SearchIcon, XIcon } from "@/ui/icons";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";

const COLUMN_WIDTH = 160;
const ROWS = 3;
// The grid's gap-x-1, which each column after the first takes from the width.
const GAP = 4;

/** Whether `label` holds the filter text, ignoring case; any label holds an empty one. */
export const matchesFilter = (label: string, filter: string) =>
	label.toLowerCase().includes(filter.trim().toLowerCase());

export const ChartLegend = memo(function ChartLegend({
	entries,
	pie,
	maxHeight,
	dashes,
	width,
	whole = false,
}: {
	entries: readonly ChartEntry[];
	pie: boolean;
	/** A pie's legend scrolls past this height. */
	maxHeight?: number;
	/** Whether a dashed entry's swatch is a dash: true where its line is drawn dashed. */
	dashes: boolean;
	/**
	 * Any other legend lays its entries out in columns at least 160px wide across this
	 * width, and past three rows shows "+N more" and a filter box. Unknown, it shows
	 * every entry.
	 */
	width?: number;
	/**
	 * Every entry shows, wrapped: for an export, or a pie's legend in a container that
	 * scrolls, which scrolls past `maxHeight` beside its plot so it never sets the card's
	 * height.
	 */
	whole?: boolean;
}) {
	const { t, i18n } = useLingui();
	const shareId = useId();
	const hidden = useChartStore((state) => state.hidden);
	const toggle = useChartStore((state) => state.toggle);
	const only = useChartStore((state) => state.only);
	const setHidden = useChartStore((state) => state.setHidden);
	const showAll = useChartStore((state) => state.showAll);
	const highlight = useChartStore((state) => state.highlight);
	const filter = useChartStore((state) => state.filter);
	const setFilter = useChartStore((state) => state.setFilter);
	const [opened, setOpened] = useState(false);
	const grid = useRef<HTMLDivElement>(null);
	const more = useRef<HTMLButtonElement>(null);
	const box = useRef<HTMLInputElement>(null);
	const focused = useRef<string | null>(null);
	const pressing = useRef(false);
	const pointed = useRef<string | null>(null);
	// "+N more" or "Show fewer" while it holds the focus: a resize can remove either, which
	// fires no blur.
	const held = useRef<HTMLElement | null>(null);
	const sorted = useMemo(
		() =>
			entries
				.map((entry) => ({
					entry,
					total: sum(entry.values) + sum(entry.negative),
				}))
				.sort((left, right) => right.total - left.total),
		[entries],
	);
	const ids = useMemo(() => entries.map(entryId), [entries]);
	const pieTotal = sum(
		sorted
			.filter(({ entry }) => !hidden.has(entryId(entry)))
			.map(({ total }) => Math.max(0, total)),
	);

	const anyHidden = ids.some((id) => hidden.has(id));

	const isOnly = (id: string) =>
		!hidden.has(id) && ids.every((other) => other === id || hidden.has(other));

	const columns =
		width === undefined
			? undefined
			: Math.max(1, Math.floor((width + GAP) / (COLUMN_WIDTH + GAP)));
	const slots = columns === undefined ? Infinity : ROWS * columns;
	const filterable = !whole && sorted.length > slots;
	const query = filterable ? filter.trim() : "";
	useEffect(() => {
		if (!filterable && filter) setFilter("");
	}, [filterable, filter, setFilter]);
	// A chart left with one entry drops its legend, and with it the box to clear a fade.
	useEffect(() => () => setFilter(""), [setFilter]);
	const matching = query
		? sorted.filter(({ entry }) => matchesFilter(entry.label, query))
		: sorted;
	const overflows = !whole && matching.length > slots;
	// A legend widened until every entry fits comes back cut when narrowed again.
	if (opened && !overflows) setOpened(false);
	const expanded = opened && overflows;
	const cut = overflows && !opened;
	const listed = cut ? matching.slice(0, slots - 1) : matching;
	// An entry cut from the list while it holds the focus or the pointer fires no blur
	// or pointer leave.
	useEffect(() => {
		const kept = (id: string | null) =>
			listed.some(({ entry }) => entryId(entry) === id) ? id : null;
		const nowFocused = kept(focused.current);
		const nowPointed = kept(pointed.current);
		if (nowFocused === focused.current && nowPointed === pointed.current)
			return;
		focused.current = nowFocused;
		pointed.current = nowPointed;
		highlight(nowFocused ?? nowPointed);
	});
	useEffect(() => {
		if (held.current?.isConnected !== false) return;
		held.current = null;
		if (document.activeElement && document.activeElement !== document.body)
			return;
		grid.current?.lastElementChild?.querySelector("button")?.focus();
	});

	const changeFilter = (text: string) => {
		setFilter(text);
		setOpened(false);
	};
	const onEscape = (event: KeyboardEvent) => {
		if (event.key !== "Escape" || !(filter || expanded)) return;
		// Clears the text or closes the legend, not the dialog the chart may sit in.
		event.preventDefault();
		event.stopPropagation();
		if (!filter) return open(false, false);
		changeFilter("");
		box.current?.focus();
	};
	const holds = {
		onFocus: (event: { currentTarget: HTMLElement }) => {
			held.current = event.currentTarget;
		},
		onBlur: () => {
			held.current = null;
		},
	};
	const open = (next: boolean, pointer: boolean) => {
		held.current = null;
		flushSync(() => setOpened(next));
		// The control pressed is gone: the focus moves to the first entry it showed, or back.
		pressing.current = pointer;
		if (next)
			grid.current?.children[slots - 1]?.querySelector("button")?.focus();
		else more.current?.focus();
		pressing.current = false;
	};
	const count = i18n.number(sorted.length);
	const matchIds = new Set(matching.map(({ entry }) => entryId(entry)));

	const button = (entry: ChartEntry, total: number, index: number) => {
		const shown = !hidden.has(entryId(entry));
		const share = pie && shown && pieTotal > 0;
		return (
			<Button
				key={entryId(entry)}
				variant="ghost"
				size="xs"
				aria-pressed={shown}
				aria-describedby={share ? `${shareId}-${index}` : undefined}
				className={cn(
					"font-normal",
					(pie || columns !== undefined) && "w-full min-w-0 justify-start",
					whole && "h-auto min-h-6 whitespace-normal text-start",
				)}
				onClick={(event) =>
					event.altKey ? only(entryId(entry), ids) : toggle(entryId(entry))
				}
				// A double click's two clicks have toggled the entry and back already.
				onDoubleClick={(event) => {
					if (event.altKey) return;
					if (isOnly(entryId(entry))) showAll();
					else only(entryId(entry), ids);
				}}
				onPointerEnter={() => {
					pointed.current = entryId(entry);
					highlight(entryId(entry));
				}}
				onPointerLeave={() => {
					pointed.current = null;
					pressing.current = false;
					highlight(focused.current);
				}}
				// A click focuses the entry too; only a keyboard's focus holds the dimming.
				onPointerDown={() => {
					pressing.current = true;
				}}
				onPointerUp={() => {
					pressing.current = false;
				}}
				onFocus={() => {
					if (pressing.current) return;
					focused.current = entryId(entry);
					highlight(entryId(entry));
				}}
				onBlur={() => {
					focused.current = null;
					highlight(pointed.current);
				}}
			>
				{dashes && entry.dashed && shown ? (
					<span
						data-export-swatch
						className="h-0 w-2.5 shrink-0"
						style={{
							borderTopWidth: 2,
							borderTopStyle: "dashed",
							borderColor: entry.colour,
						}}
					/>
				) : (
					<span
						data-export-swatch
						className="size-2.5 shrink-0 rounded-xs border-2"
						style={{
							borderColor: entry.colour,
							backgroundColor: shown ? entry.colour : "transparent",
						}}
					/>
				)}
				{whole || pie ? (
					<span
						data-export-text
						className={cn(
							whole ? "min-w-0 break-words" : "truncate",
							!shown && "text-muted-foreground line-through",
						)}
					>
						{entry.label}
					</span>
				) : (
					<OverflowTooltip
						text={entry.label}
						render={
							<span
								data-export-text
								className={cn(
									"truncate",
									!shown && "text-muted-foreground line-through",
								)}
							/>
						}
					/>
				)}
				{share && (
					<span
						id={`${shareId}-${index}`}
						aria-hidden
						data-export-text
						className="ms-auto tabular-nums"
					>
						{i18n.number(Math.max(0, total) / pieTotal, {
							style: "percent",
							maximumFractionDigits: 1,
						})}
					</span>
				)}
			</Button>
		);
	};

	// Always drawn, so the legend keeps its height when it shows: a double click's
	// second click would otherwise land on whatever moved under it.
	const showAllButton = (
		<Button
			variant="ghost"
			size="xs"
			inert={!anyHidden}
			aria-hidden={!anyHidden}
			className={cn("justify-self-start", !anyHidden && "invisible")}
			onClick={showAll}
		>
			{t`Show all`}
		</Button>
	);
	// Entries that fill their last row share its last cell with Show all, as "+N more"
	// does, so no legend grows at rest.
	const full =
		!cut &&
		!expanded &&
		columns !== undefined &&
		listed.length > 0 &&
		listed.length % columns === 0;

	if (pie)
		return (
			<div className="flex min-h-0 flex-col">
				<ScrollArea
					className={cn(
						"flex min-h-0 flex-col",
						whole && "@lg/pie:max-h-(--legend-height)",
					)}
					style={
						whole
							? ({ "--legend-height": `${maxHeight}px` } as CSSProperties)
							: { maxHeight }
					}
				>
					<div className="grid @max-lg/pie:grid-cols-2 @md:grid-cols-2 content-center items-center gap-x-8">
						{sorted.map(({ entry, total }, index) =>
							button(entry, total, index),
						)}
						{showAllButton}
					</div>
				</ScrollArea>
			</div>
		);

	return (
		<fieldset
			aria-label={t`Legend`}
			className="flex min-h-0 min-w-0 flex-col gap-2"
			onKeyDown={onEscape}
		>
			{filterable && (
				<div className="flex flex-wrap items-center gap-2">
					<InputGroup className="h-7 w-70 max-w-full">
						<InputGroupAddon>
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							ref={box}
							type="search"
							value={filter}
							onChange={(event) => changeFilter(event.target.value)}
							placeholder={t`${plural(sorted.length, {
								one: "Filter # entry",
								other: "Filter # entries",
							})}`}
							aria-label={t`Filter the legend`}
							className="text-sm [&::-webkit-search-cancel-button]:hidden"
						/>
						{filter && (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label={t`Clear the filter`}
									onClick={() => {
										changeFilter("");
										box.current?.focus();
									}}
								>
									<XIcon />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
					{query && matching.length > 0 && (
						<>
							<span className="text-muted-foreground text-xs">
								{t`${plural(matching.length, {
									one: `# of ${count} matches`,
									other: `# of ${count} match`,
								})}`}
							</span>
							<Button
								variant="ghost"
								size="sm"
								onClick={() => setHidden(ids.filter((id) => !matchIds.has(id)))}
							>
								{t`Show only these`}
							</Button>
							<Button
								variant="ghost"
								size="sm"
								onClick={() => setHidden([...hidden, ...matchIds])}
							>
								{t`Hide these`}
							</Button>
						</>
					)}
				</div>
			)}
			<ScrollArea
				className={cn("flex min-h-0 flex-col", expanded && "max-h-39")}
			>
				<div
					ref={grid}
					className={cn(
						"items-center gap-x-1",
						columns === undefined ? "flex flex-wrap" : "grid",
					)}
					style={
						columns === undefined
							? undefined
							: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }
					}
				>
					{/* Every entry sits in a cell, so the one that takes Show all in is not
						replaced, and keeps the focus. */}
					{listed.map(({ entry, total }, index) => (
						<div
							key={entryId(entry)}
							className="grid min-w-0 items-center"
							style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }}
						>
							{button(entry, total, index)}
							{!whole && full && index === listed.length - 1 && showAllButton}
						</div>
					))}
					{cut && (
						<div className="flex min-w-0 items-center">
							<Button
								ref={more}
								variant="link"
								size="xs"
								aria-expanded={false}
								className="font-medium text-brand"
								{...holds}
								onClick={(event) => open(true, event.detail > 0)}
							>
								{t`+${i18n.number(matching.length - listed.length)} more`}
							</Button>
							{showAllButton}
						</div>
					)}
					{!whole &&
						!cut &&
						!expanded &&
						!full &&
						matching.length > 0 &&
						showAllButton}
				</div>
				{matching.length === 0 && (
					<div className="flex items-center gap-2">
						<p className="px-2 text-muted-foreground text-xs/6">
							{t`No entry matches “${query}”`}
						</p>
						{showAllButton}
					</div>
				)}
			</ScrollArea>
			{expanded && (
				<div className="flex items-center gap-2">
					<Button
						variant="link"
						size="xs"
						aria-expanded
						className="font-medium text-brand"
						{...holds}
						onClick={(event) => open(false, event.detail > 0)}
					>
						{t`Show fewer`}
					</Button>
					{showAllButton}
				</div>
			)}
		</fieldset>
	);
});
