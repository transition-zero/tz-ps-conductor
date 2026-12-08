import { useLingui } from "@lingui/react/macro";
import { type CSSProperties, memo, useId, useMemo, useRef } from "react";
import { finiteSum as sum } from "@/components/chart/range";
import { entryId, useChartStore } from "@/components/chart/store";
import type { ChartEntry } from "@/components/chart/types";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ScrollArea } from "@/ui/scroll-area";

export const ChartLegend = memo(function ChartLegend({
	entries,
	pie,
	maxHeight,
	dashes,
	whole = false,
}: {
	entries: readonly ChartEntry[];
	pie: boolean;
	/** A pie's legend scrolls past this height; any other past three rows. */
	maxHeight?: number;
	/** Whether a dashed entry's swatch is a dash: true where its line is drawn dashed. */
	dashes: boolean;
	/**
	 * Every entry shows, wrapped, with no scroll of its own, except a pie's beside its
	 * plot, which scrolls past `maxHeight` so it never sets the card's height.
	 */
	whole?: boolean;
}) {
	const { t, i18n } = useLingui();
	const shareId = useId();
	const hidden = useChartStore((state) => state.hidden);
	const toggle = useChartStore((state) => state.toggle);
	const only = useChartStore((state) => state.only);
	const showAll = useChartStore((state) => state.showAll);
	const highlight = useChartStore((state) => state.highlight);
	const focused = useRef<string | null>(null);
	const pressing = useRef(false);
	const pointed = useRef<string | null>(null);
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

	return (
		<div className="flex min-h-0 flex-col">
			<ScrollArea
				className={cn(
					"flex min-h-0 flex-col",
					!pie && !whole && "max-h-18",
					pie && whole && "@lg/pie:max-h-(--legend-height)",
				)}
				style={
					pie
						? whole
							? ({ "--legend-height": `${maxHeight}px` } as CSSProperties)
							: { maxHeight }
						: undefined
				}
			>
				<div
					className={cn(
						"flex flex-wrap items-center gap-x-1",
						pie &&
							"grid @max-lg/pie:grid-cols-2 @md:grid-cols-2 content-center gap-x-8",
					)}
				>
					{sorted.map(({ entry, total }, index) => {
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
									pie && "w-full min-w-0 justify-start",
									whole && "h-auto min-h-6 whitespace-normal text-start",
								)}
								onClick={(event) =>
									event.altKey
										? only(entryId(entry), ids)
										: toggle(entryId(entry))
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
								<span
									data-export-text
									className={cn(
										whole ? "min-w-0 break-words" : "truncate",
										!shown && "text-muted-foreground line-through",
									)}
								>
									{entry.label}
								</span>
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
					})}
					{/* Always drawn, so the legend keeps its height when it shows. */}
					<Button
						variant="ghost"
						size="xs"
						inert={!anyHidden}
						aria-hidden={!anyHidden}
						className={cn(
							!anyHidden && "invisible",
							pie && "justify-self-start",
						)}
						onClick={showAll}
					>
						{t`Show all`}
					</Button>
				</div>
			</ScrollArea>
		</div>
	);
});
