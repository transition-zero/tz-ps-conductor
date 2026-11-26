import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useId } from "react";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { RUN_FIGURES } from "@/features/visualisation/constants";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { Badge } from "@/ui/badge";
import { Skeleton } from "@/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export function RunSummary({ network }: { network: Network }) {
	const { t, i18n } = useLingui();
	const statuses = useRunStatusLabels();
	const relative = useRelativeTime();
	// The words of `RunStatusLabel`'s elapsed time.
	const duration = (seconds: number) => {
		const whole = Math.round(seconds);
		const h = i18n.number(Math.floor(whole / 3600));
		const m = i18n.number(Math.floor((whole % 3600) / 60));
		const s = i18n.number(whole % 60);
		return whole >= 3600
			? t`${h}h ${m}m`
			: whole >= 60
				? t`${m}m ${s}s`
				: t`${s}s`;
	};
	const run = useQuery({
		...getGetRunQueryOptions(network.results_run_id ?? ""),
		enabled: network.results_run_id != null,
	}).data;
	const solver = run?.solve_params.solver;
	const seconds = run?.solve_seconds;
	const snapshots = network.timesteps?.length ?? 0;
	const objective = run?.objective;
	// 4,716,000 as 4.716 × 10⁶; anything under a hundred thousand as it is.
	const power =
		typeof objective === "number" && objective !== 0
			? Math.floor(Math.log10(Math.abs(objective)))
			: 0;
	const mantissa =
		typeof objective === "number"
			? i18n.number(objective / 10 ** power, { maximumFractionDigits: 3 })
			: "";
	return (
		<section aria-label={t`Run summary`} className="flex flex-col gap-3">
			<div className="flex flex-wrap gap-1.5">
				{run && (
					<>
						<Badge
							variant={run.status === "succeeded" ? "secondary" : "outline"}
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
				<RunSummaryFigure label={t`Objective`}>
					{typeof objective !== "number" ? undefined : power < 5 ? (
						i18n.number(objective, { maximumFractionDigits: 2 })
					) : (
						<>
							{t`${mantissa} × 10`}
							<sup>{i18n.number(power)}</sup>
						</>
					)}
				</RunSummaryFigure>
				{RUN_FIGURES.map((figure) => (
					<RunSummaryFormula
						key={figure.expression}
						network={network}
						figure={figure}
					/>
				))}
			</div>
		</section>
	);
}

function RunSummaryFormula({
	network,
	figure,
}: {
	network: Network;
	figure: (typeof RUN_FIGURES)[number];
}) {
	const { t, i18n } = useLingui();
	const label = i18n._(figure.label);
	const answer = useQuery(
		valuesQueryOptions(network.project, network.name, network, {
			expression: figure.expression,
			group_by: [],
		}),
	);
	const value = answer.data?.series[0]?.values[0];
	if (answer.isError)
		return (
			<RunSummaryFigure label={label}>
				<Tooltip>
					<TooltipTrigger
						render={
							<button
								type="button"
								aria-label={t`${label} could not be worked out`}
							/>
						}
					>
						—
					</TooltipTrigger>
					<TooltipContent className="max-w-xs">
						{problemOf(answer.error)?.detail ??
							t`The figure could not be read.`}
					</TooltipContent>
				</Tooltip>
			</RunSummaryFigure>
		);
	return (
		<RunSummaryFigure
			label={label}
			unit={figure.unit}
			pending={answer.isPending}
		>
			{value == null
				? undefined
				: i18n.number(value * figure.scale, { maximumFractionDigits: 1 })}
		</RunSummaryFigure>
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
	children: ReactNode;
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
