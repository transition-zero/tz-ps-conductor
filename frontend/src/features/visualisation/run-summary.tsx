import type { MessageDescriptor } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type {
	FigureDescription,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkFiguresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useId } from "react";
import { useDuration } from "@/components/elapsed";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { FIGURE_LABELS } from "@/features/visualisation/constants";
import {
	findStoredFigure,
	readFigureNumber,
} from "@/features/visualisation/stored-figure";
import { isApiNotFound } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { Badge } from "@/ui/badge";
import { Skeleton } from "@/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const PER_UNIT = "p.u.";

// A value is never converted on the wire, so a ratio is shown as a percentage here.
function buildShownUnit(unit: string) {
	return unit === PER_UNIT ? { unit: "%", scale: 100 } : { unit, scale: 1 };
}

export function RunSummary({
	network,
	runId,
}: {
	network: Network;
	// The run whose results the version holds.
	runId: string;
}) {
	const { t, i18n } = useLingui();
	const statuses = useRunStatusLabels();
	const relative = useRelativeTime();
	const duration = useDuration();
	const read = useQuery(getGetRunQueryOptions(runId));
	const declared = useQuery(
		getGetFrameworkFiguresQueryOptions(network.framework),
	);
	const run = read.data;
	// A grouped figure belongs to a page that draws its rows, and an input figure to one
	// that draws a network with no run. A figure over components this network holds none
	// of has no value whatever the run did, so it draws nothing.
	const figures = (declared.data?.figures ?? []).flatMap((figure) => {
		const words = FIGURE_LABELS.get(figure.name);
		const shown =
			figure.group_by === null &&
			figure.is_result_figure &&
			words !== undefined &&
			holdsAnyComponent(network, figure);
		return shown && words ? [{ figure, words }] : [];
	});
	const solver = run?.solve_params.solver;
	const seconds = run?.solve_seconds;
	const snapshots = network.timesteps?.length ?? 0;
	const objective = run?.objective;
	// 4,716,000 as 4.716 × 10⁶, 9,999,999 as 1 × 10⁷ and 0.0012 as 1.2 × 10⁻³; else as it is.
	const power =
		typeof objective === "number" && objective !== 0
			? Math.floor(Math.log10(Math.abs(objective)))
			: 0;
	// Rounded once, so the rollover and the display agree, and with no division by a
	// power of ten, which underflows to zero at the bottom of the range.
	const [leading = 0, shown = 0] =
		typeof objective === "number"
			? objective.toExponential(3).split("e").map(Number)
			: [];
	const mantissa = i18n.number(leading, { maximumFractionDigits: 3 });
	const exponent = i18n.number(shown);
	return (
		<section aria-label={t`Run summary`} className="flex flex-col gap-3">
			{read.isError && (
				<ReadFailed error={read.error} onRetry={() => void read.refetch()} />
			)}
			{declared.isError && !isApiNotFound(declared.error) && (
				<ReadFailed
					error={declared.error}
					onRetry={() => void declared.refetch()}
				/>
			)}
			<div className="flex flex-wrap gap-1.5">
				{run && (
					<>
						<Badge
							variant={run.status === "succeeded" ? "secondary" : "outline"}
							className={
								run.status === "succeeded"
									? "bg-success/12 text-success"
									: undefined
							}
						>
							{statuses[run.status]}
						</Badge>
						{typeof solver === "string" && (
							<Badge variant="outline">{solver}</Badge>
						)}
						{run.finished_at && (
							<Badge variant="outline">
								{t`Solved ${relative(run.finished_at)}`}
							</Badge>
						)}
						{seconds != null && (
							<Badge variant="outline">
								{t`Solve time ${duration(seconds)}`}
							</Badge>
						)}
						<Badge variant="outline">
							{plural(snapshots, {
								one: "# snapshot",
								other: "# snapshots",
							})}
						</Badge>
					</>
				)}
			</div>
			<div className="flex flex-wrap gap-5 rounded-xl border bg-card p-5 *:min-w-40 *:flex-1">
				<RunSummaryFigure label={t`Objective`} pending={read.isPending}>
					{typeof objective !== "number" ? undefined : power < 5 &&
						power >= -2 ? (
						i18n.number(objective, { maximumFractionDigits: 2 })
					) : (
						<>
							{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
							<Trans>
								{mantissa} × 10<sup>{exponent}</sup>
							</Trans>
							{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
						</>
					)}
				</RunSummaryFigure>
				{declared.isPending
					? // The names the app holds words for stand in until the read answers, so the
						// tiles do not arrive after the card has drawn.
						[...FIGURE_LABELS].map(([name, words]) => (
							<RunSummaryFigure key={name} label={i18n._(words)} pending />
						))
					: figures.map(({ figure, words }) => (
							<RunSummaryFormula
								key={figure.name}
								network={network}
								figure={figure}
								words={words}
							/>
						))}
			</div>
		</section>
	);
}

/**
 * One stored figure, read from the version the body reports. The write that produced the
 * data worked it out, so this starts no calculation and waits for nothing.
 */
function RunSummaryFormula({
	network,
	figure,
	words,
}: {
	network: Network;
	figure: FigureDescription;
	words: MessageDescriptor;
}) {
	const { t, i18n } = useLingui();
	const label = i18n._(words);
	const { unit, scale } = buildShownUnit(figure.unit);
	const stored = findStoredFigure(network, figure);
	if (stored === null)
		return (
			<RunSummaryFigureWithReason
				label={label}
				reason={t`This figure is not worked out yet. A background job is filling it.`}
			/>
		);
	const value = stored.value === null ? null : readFigureNumber(stored);
	if (value === null)
		return (
			<RunSummaryFigureWithReason
				label={label}
				reason={
					stored.value === null
						? t`This figure could not be worked out for this version.`
						: t`The network holds no values for this figure.`
				}
			/>
		);
	return (
		<RunSummaryFigure label={label} unit={unit}>
			{i18n.number(value * scale, { maximumFractionDigits: 1 })}
		</RunSummaryFigure>
	);
}

function RunSummaryFigureWithReason({
	label,
	reason,
}: {
	label: string;
	reason: string;
}) {
	const { t } = useLingui();
	return (
		<RunSummaryFigure label={label}>
			<Tooltip>
				<TooltipTrigger
					render={<button type="button" aria-label={t`${label}: ${reason}`} />}
				>
					—
				</TooltipTrigger>
				<TooltipContent className="max-w-xs">{reason}</TooltipContent>
			</Tooltip>
		</RunSummaryFigure>
	);
}

/** False for a network holding none of the component types the figure's formula names. */
function holdsAnyComponent(network: Network, figure: FigureDescription) {
	const counts = network.component_counts ?? {};
	return (
		figure.component_tokens.length === 0 ||
		figure.component_tokens.some((token) => (counts[token] ?? 0) > 0)
	);
}

function RunSummaryFigure({
	label,
	unit,
	pending = false,
	children,
}: {
	label: string;
	unit?: string;
	pending?: boolean;
	children?: ReactNode;
}) {
	const id = useId();
	return (
		<figure aria-labelledby={id} className="flex flex-col gap-1">
			<figcaption id={id} className="text-muted-foreground text-sm">
				{label}
			</figcaption>
			{pending ? (
				<Skeleton className="h-7 w-24 bg-foreground/8" />
			) : (
				<span className="font-semibold text-2xl tabular-nums">
					{children ?? "—"}
					{children != null && unit && (
						<>
							{" "}
							<span className="font-normal text-muted-foreground text-xs">
								{unit}
							</span>
						</>
					)}
				</span>
			)}
		</figure>
	);
}
