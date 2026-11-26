import { useLingui } from "@lingui/react/macro";
import { memo, useId, useMemo, useRef } from "react";
import { useChartStore } from "@/components/chart/store";
import type { ChartEntry } from "@/components/chart/types";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ScrollArea } from "@/ui/scroll-area";

const sum = (values: readonly number[]) =>
	values.reduce(
		(total, value) => (Number.isFinite(value) ? total + value : total),
		0,
	);

export const ChartLegend = memo(function ChartLegend({
	entries,
	pie,
	maxHeight,
}: {
	entries: readonly ChartEntry[];
	pie: boolean;
	/** A pie's legend scrolls past this height; any other past three rows. */
	maxHeight?: number;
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
	const labels = useMemo(() => entries.map((entry) => entry.label), [entries]);
	const pieTotal = sum(
		sorted
			.filter(({ entry }) => !hidden.has(entry.label))
			.map(({ total }) => Math.max(0, total)),
	);

	const isOnly = (label: string) =>
		!hidden.has(label) &&
		labels.every((other) => other === label || hidden.has(other));

	return (
		<div className="flex min-h-0 flex-col">
			<ScrollArea
				className={cn("flex min-h-0 flex-col", !pie && "max-h-18")}
				style={pie ? { maxHeight } : undefined}
			>
				<div
					className={cn(
						"flex flex-wrap items-center gap-x-1",
						pie &&
							"grid @max-lg/pie:grid-cols-2 @md:grid-cols-2 content-center gap-x-8",
					)}
				>
					{sorted.map(({ entry, total }, index) => {
						const shown = !hidden.has(entry.label);
						const share = pie && shown && pieTotal > 0;
						return (
							<Button
								key={entry.label}
								variant="ghost"
								size="xs"
								aria-pressed={shown}
								aria-describedby={share ? `${shareId}-${index}` : undefined}
								className={cn(
									"font-normal",
									pie && "w-full min-w-0 justify-start",
								)}
								onClick={(event) =>
									event.altKey ? only(entry.label, labels) : toggle(entry.label)
								}
								// A double click's two clicks have toggled the entry and back already.
								onDoubleClick={(event) => {
									if (event.altKey) return;
									if (isOnly(entry.label)) showAll();
									else only(entry.label, labels);
								}}
								onPointerEnter={() => {
									pointed.current = entry.label;
									highlight(entry.label);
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
									focused.current = entry.label;
									highlight(entry.label);
								}}
								onBlur={() => {
									focused.current = null;
									highlight(pointed.current);
								}}
							>
								{entry.dashed ? (
									<span
										data-dashed
										className="h-0 w-3 shrink-0 border-t-2 border-dashed"
										style={{
											borderColor: entry.colour,
											opacity: shown ? 1 : 0.5,
										}}
									/>
								) : (
									<span
										className="size-2.5 shrink-0 rounded-xs border-2"
										style={{
											borderColor: entry.colour,
											backgroundColor: shown ? entry.colour : "transparent",
										}}
									/>
								)}
								<span
									className={cn(
										"truncate",
										!shown && "text-muted-foreground line-through",
									)}
								>
									{entry.label}
								</span>
								{share && (
									<span
										id={`${shareId}-${index}`}
										aria-hidden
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
				</div>
			</ScrollArea>
			{sorted.some(({ entry }) => hidden.has(entry.label)) && (
				<Button
					variant="ghost"
					size="xs"
					className="self-start"
					onClick={showAll}
				>
					{t`Show all`}
				</Button>
			)}
		</div>
	);
});
