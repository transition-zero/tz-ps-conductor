import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useId } from "react";
import { AREA_OPACITY, timeQuery } from "@/components/chart";
import { FieldHelp } from "@/features/forms/field-help";
import { metricQuery } from "@/features/visualisation/cards";
import { TREND_POINTS } from "@/features/visualisation/constants";
import type { MetricCard as MetricCardContent } from "@/features/visualisation/model";
import { useNearViewport } from "@/features/visualisation/use-near-viewport";
import { usePageFilter } from "@/features/visualisation/use-page-filter";
import { answeredNumber } from "@/features/visualisation/utils";
import {
	pageConditions,
	valuesQueryOptions,
} from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { FunnelXIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export interface MetricCardProps {
	network: Network;
	card: MetricCardContent;
	/** The label shown where the card holds none of its own. */
	label?: string;
	/** The grip and the ⋯ menu, shown at the top right on hover and focus. */
	actions?: ReactNode;
	/** Whether the formula varies over time, so the page's window narrows it. */
	varies?: boolean;
}

export function MetricCard({
	network,
	card,
	label,
	actions,
	varies = false,
}: MetricCardProps) {
	const { t } = useLingui();
	const { conditions, window: pageWindow } = usePageFilter();
	const [ref, near] = useNearViewport<HTMLElement>();
	const { source } = card;
	const runId = network.results_run_id;
	const run = useQuery({
		...getGetRunQueryOptions(runId ?? ""),
		enabled: source.kind === "run_fact" && runId != null,
	});
	const paged = pageConditions(conditions);
	const reduced =
		varies && pageWindow
			? { offset: pageWindow.offset, limit: pageWindow.length }
			: undefined;
	const number = metricQuery(card, { time: reduced });
	const body = number && { ...number, ...paged };
	const value = useQuery({
		...valuesQueryOptions(network.project, network.name, network, body ?? {}),
		enabled: near && body !== undefined,
	});
	const period = network.timesteps ?? [];
	const course =
		card.trend && period.length > 1
			? metricQuery(card, {
					time: timeQuery(period, "as-modelled", pageWindow, TREND_POINTS),
					trend: true,
				})
			: undefined;
	const trendBody = course && { ...course, ...paged };
	const trend = useQuery({
		...valuesQueryOptions(
			network.project,
			network.name,
			network,
			trendBody ?? {},
		),
		enabled: near && trendBody !== undefined,
	});
	const shownLabel = card.label || label || "";
	let figure: number | null | undefined;
	let unit: string | null = null;
	let help: string | undefined;
	let pending = false;
	if (source.kind === "run_fact") {
		const fact = run.data?.facts.find(({ name }) => name === source.name);
		if (runId == null) help = t`Solve this version to see it`;
		else if (run.isPending) pending = true;
		else if (run.isError) help = problemOf(run.error)?.detail;
		else if (fact === undefined)
			help = t`This run did not record ${shownLabel}`;
		else {
			figure = fact.value;
			unit = fact.unit;
			help = fact.description;
		}
	} else {
		pending = !near || value.isPending;
		if (value.isError) help = problemOf(value.error)?.detail;
		const answer = value.data;
		figure = answer && answeredNumber(answer.series[0]?.values[0] ?? null);
		unit = source.value.unit ?? answer?.unit ?? null;
	}
	const line = trend.data?.series[0]?.values.map(answeredNumber);
	const ignored = value.data?.ignored_page_keys ?? [];
	const unfiltered =
		conditions.length === 0
			? undefined
			: source.kind === "run_fact"
				? t`Page filter not applied: a run fact covers the whole network`
				: ignored.length > 0
					? t`Not filtered by ${ignored.join(", ")}`
					: undefined;
	return (
		<MetricCardFigure
			ref={ref}
			label={shownLabel}
			help={help}
			pending={pending}
			unit={unit}
			unfiltered={unfiltered}
			actions={actions}
			trend={card.trend && line && <MetricCardTrend values={line} />}
			className={cn(card.trend && "pb-0")}
		>
			{figure}
		</MetricCardFigure>
	);
}

/**
 * One number under its label, as a metric card and the run summary drew it. 4,716,000
 * shows as 4.716 × 10⁶, 9,999,999 as 1 × 10⁷ and 0.0012 as 1.2 × 10⁻³; else as it is.
 */
export function MetricCardFigure({
	ref,
	label,
	help,
	pending = false,
	unit,
	unfiltered,
	actions,
	trend,
	className,
	children: value,
}: {
	ref?: (node: HTMLElement | null) => void;
	label: string;
	help?: string;
	pending?: boolean;
	unit?: string | null;
	/** Why the page filter does not reach the number, shown as a crossed-out filter. */
	unfiltered?: string;
	actions?: ReactNode;
	trend?: ReactNode;
	className?: string;
	children: number | null | undefined;
}) {
	const { i18n } = useLingui();
	const id = useId();
	const power =
		typeof value === "number" && value !== 0 && Number.isFinite(value)
			? Math.floor(Math.log10(Math.abs(value)))
			: 0;
	// Rounded once, so the rollover and the display agree, and with no division by a
	// power of ten, which underflows to zero at the bottom of the range.
	const [leading = 0, shown = 0] =
		typeof value === "number"
			? value.toExponential(3).split("e").map(Number)
			: [];
	const mantissa = i18n.number(leading, { maximumFractionDigits: 3 });
	const exponent = i18n.number(shown);
	return (
		<figure
			ref={ref}
			aria-labelledby={id}
			className={cn(
				"relative m-0 flex size-full min-w-0 flex-col gap-1 overflow-hidden rounded-lg border bg-card p-5",
				className,
			)}
		>
			<figcaption
				className={cn(
					"flex h-5 min-w-0 items-center gap-1 text-muted-foreground text-sm",
					actions && "pe-10",
				)}
			>
				{/* The figure is named by the label alone, not the ⓘ's "About …". */}
				<span id={id} className="truncate">
					{label}
				</span>
				<FieldHelp label={label}>{help}</FieldHelp>
				{unfiltered && (
					<Tooltip>
						<TooltipTrigger
							render={
								<button
									type="button"
									aria-label={unfiltered}
									className="-my-1.5 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
								/>
							}
						>
							<FunnelXIcon className="size-3.5" />
						</TooltipTrigger>
						<TooltipContent>{unfiltered}</TooltipContent>
					</Tooltip>
				)}
			</figcaption>
			{pending ? (
				<Skeleton className="h-8 w-24 bg-foreground/8" />
			) : (
				<span className="truncate font-semibold text-2xl tabular-nums">
					{typeof value !== "number" ? (
						"—"
					) : Number.isFinite(value) && power < 5 && power >= -2 ? (
						i18n.number(value, { maximumFractionDigits: 2 })
					) : (
						<>
							{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
							<Trans>
								{mantissa} × 10<sup>{exponent}</sup>
							</Trans>
							{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
						</>
					)}
					{typeof value === "number" && unit && (
						<span className="ms-1 font-normal text-muted-foreground text-xs">
							{unit}
						</span>
					)}
				</span>
			)}
			{trend}
			{actions && (
				<div className="absolute end-2 top-2 flex gap-0.5 opacity-0 transition-opacity group-focus-within/frame:opacity-100 group-hover/frame:opacity-100">
					{actions}
				</div>
			)}
		</figure>
	);
}

function MetricCardTrend({ values }: { values: readonly (number | null)[] }) {
	const { t } = useLingui();
	const drawn = values.flatMap((value, at) =>
		value !== null && Number.isFinite(value) ? [{ at, value }] : [],
	);
	if (drawn.length < 2) return null;
	const low = Math.min(...drawn.map(({ value }) => value));
	const high = Math.max(...drawn.map(({ value }) => value));
	const last = Math.max(1, values.length - 1);
	const xs = drawn.map(({ at }) => (at / last) * 100);
	const points = drawn
		.map(
			({ value }, index) =>
				`${xs[index]},${high === low ? 50 : 95 - ((value - low) / (high - low)) * 90}`,
		)
		.join(" ");
	return (
		<svg
			role="img"
			aria-label={t`Trend over time`}
			data-trend
			viewBox="0 0 100 100"
			preserveAspectRatio="none"
			// A row's height above it keeps the trend 40px tall on a card of three rows.
			className="-mx-5 mt-11 min-h-10 flex-1 text-brand"
		>
			<polygon
				points={`${xs[0]},100 ${points} ${xs.at(-1)},100`}
				fill="currentColor"
				fillOpacity={AREA_OPACITY}
			/>
			<polyline
				points={points}
				fill="none"
				stroke="currentColor"
				strokeWidth={1.5}
				vectorEffect="non-scaling-stroke"
			/>
		</svg>
	);
}
