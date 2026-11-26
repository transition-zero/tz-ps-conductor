import { useLingui } from "@lingui/react/macro";
import { memo, useId, useMemo } from "react";
import { useChartStore } from "@/components/chart/store";
import type { ChartEntry } from "@/components/chart/types";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";

const sum = (values: readonly number[]) =>
	values.reduce((total, value) => total + value, 0);

export const ChartLegend = memo(function ChartLegend({
	entries,
	pie,
}: {
	entries: readonly ChartEntry[];
	pie: boolean;
}) {
	const { t, i18n } = useLingui();
	const shareId = useId();
	const hidden = useChartStore((state) => state.hidden);
	const toggle = useChartStore((state) => state.toggle);
	const only = useChartStore((state) => state.only);
	const showAll = useChartStore((state) => state.showAll);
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

	return (
		<div
			className={cn(
				"flex flex-wrap items-center gap-x-1",
				pie && "grid @md:grid-cols-2 content-center gap-x-8",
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
						className={cn("font-normal", pie && "w-full min-w-0 justify-start")}
						onClick={(event) =>
							event.altKey ? only(entry.label, labels) : toggle(entry.label)
						}
					>
						<span
							className="size-2.5 shrink-0 rounded-xs border-2"
							style={{
								borderColor: entry.colour,
								backgroundColor: shown ? entry.colour : "transparent",
							}}
						/>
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
			{sorted.some(({ entry }) => hidden.has(entry.label)) && (
				<Button variant="link" size="xs" onClick={showAll}>
					{t`Show all`}
				</Button>
			)}
		</div>
	);
});
