import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { useEffect, useState } from "react";
import { TrayRowAction } from "@/components/tray-row";
import {
	CANT_CHECK_AFTER,
	KEEP_FINISHED_MS,
} from "@/features/networks/constants";
import { ExportTrayRow } from "@/features/networks/export-tray-row";
import {
	ImportTrayRow,
	UploadingRow,
} from "@/features/networks/import-tray-row";
import { useExportTray } from "@/features/networks/use-export-tray";
import { useImportQueue } from "@/features/networks/use-import-queue";
import { useImportTray } from "@/features/networks/use-import-tray";
import { isFinished } from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { isMcpServed } from "@/features/projects/list-poll";
import { RunTrayRow } from "@/features/runs/run-tray-row";
import { useDismissedRuns } from "@/features/runs/use-dismissed-runs";
import { useEndingNotices } from "@/features/runs/use-ending-notices";
import {
	activityRunsQueryOptions,
	isInFlight,
	isWithoutItsNetwork,
} from "@/features/runs/utils";
import { Button } from "@/ui/button";
import { InfoIcon, ListChecksIcon, TriangleAlertIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const RANK = { running: 0, queued: 1, failed: 2, succeeded: 3, cancelled: 3 };

const isRecent = (finishedAt: string) =>
	Date.now() - Date.parse(finishedAt) <= KEEP_FINISHED_MS;

export function ActivityTray() {
	const { t, i18n } = useLingui();
	const open = useImportTray((state) => state.open);
	const setOpen = useImportTray((state) => state.setOpen);
	const imports = useImportTray((state) => state.entries);
	const clearImports = useImportTray((state) => state.clearFinished);
	const exports = useExportTray((state) => state.entries);
	const clearExports = useExportTray((state) => state.clearFinished);
	const dismissed = useDismissedRuns((state) => state.ids);
	const dismissRuns = useDismissedRuns((state) => state.dismiss);
	const sweepDismissed = useDismissedRuns((state) => state.sweep);
	const sending = useImportQueue((state) => state.sending);
	const unsent = useImportQueue(
		(state) =>
			state.rows.filter(
				(row) => row.status === "waiting" || row.status === "uploading",
			).length,
	);
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const { data, dataUpdatedAt, errorUpdateCount, refetch } = useQuery(
		activityRunsQueryOptions(isMcpServed(capabilities)),
	);

	useEndingNotices(data?.items);

	useEffect(() => {
		if (open) void refetch();
	}, [open, refetch]);

	useEffect(() => {
		if (data) sweepDismissed(data.items.map((run) => run.id));
	}, [data, sweepDismissed]);

	const [answered, setAnswered] = useState({
		at: dataUpdatedAt,
		errors: errorUpdateCount,
	});
	if (answered.at !== dataUpdatedAt)
		setAnswered({ at: dataUpdatedAt, errors: errorUpdateCount });
	const cantCheck = errorUpdateCount - answered.errors >= CANT_CHECK_AFTER;

	const runs = (data?.items ?? []).filter(
		(run) =>
			!isWithoutItsNetwork(run) &&
			(isInFlight(run) || !dismissed.includes(run.id)),
	);
	const rows = [
		...imports.map((entry) => ({
			id: entry.id,
			status: entry.status,
			submitted_at: entry.submitted_at,
			finished_at: isFinished(entry.status)
				? (entry.finished_at ?? entry.submitted_at)
				: undefined,
			row: <ImportTrayRow entry={entry} />,
		})),
		...exports.map((entry) => ({
			id: entry.id,
			status: entry.status,
			submitted_at: entry.submitted_at,
			finished_at: isFinished(entry.status)
				? (entry.finished_at ?? entry.submitted_at)
				: undefined,
			row: <ExportTrayRow entry={entry} />,
		})),
		...runs.map((run) => ({
			id: run.id,
			status: run.status,
			submitted_at: run.submitted_at,
			finished_at: isInFlight(run)
				? undefined
				: (run.finished_at ?? run.started_at ?? run.submitted_at),
			row: <RunTrayRow run={run} onView={() => setOpen(false)} />,
		})),
	]
		.filter((row) => row.finished_at === undefined || isRecent(row.finished_at))
		.sort(
			(a, b) =>
				RANK[a.status] - RANK[b.status] ||
				Date.parse(b.submitted_at) - Date.parse(a.submitted_at),
		);

	const nextExpiry = Math.min(
		...rows.map((row) =>
			row.finished_at === undefined
				? Number.POSITIVE_INFINITY
				: Date.parse(row.finished_at) + KEEP_FINISHED_MS,
		),
	);
	const [, setExpired] = useState(0);
	useEffect(() => {
		if (!Number.isFinite(nextExpiry)) return;
		// One past the cutoff: isRecent still keeps an entry at exactly 24 hours.
		const timer = setTimeout(
			() => setExpired(nextExpiry),
			nextExpiry - Date.now() + 1,
		);
		return () => clearTimeout(timer);
	}, [nextExpiry]);

	const running =
		rows.filter((row) => RANK[row.status] < RANK.failed).length +
		(sending ? unsent : 0);
	const failed = rows.filter((row) => row.status === "failed").length;
	const runningCount = i18n.number(running);
	const failedCount = i18n.number(failed);
	const counts = [
		running > 0 ? t`${runningCount} running` : undefined,
		failed > 0 ? t`${failedCount} failed` : undefined,
	].filter((part) => part !== undefined);

	const finished = rows.some((row) => row.finished_at !== undefined);
	const footnote = t`Imports and solves carry on if you close this window. Finished ones clear after 24 hours.`;

	const clearFinished = () => {
		clearImports();
		clearExports();
		dismissRuns(
			runs
				.filter(
					(run) => run.status === "succeeded" || run.status === "cancelled",
				)
				.map((run) => run.id),
		);
	};

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				if (next && !open) track("activity_tray_opened", { running });
				setOpen(next);
			}}
		>
			<PopoverTrigger
				render={<Button variant="ghost" size="icon" className="relative" />}
				aria-label={
					counts.length > 0 ? t`Activity: ${counts.join(", ")}` : t`Activity`
				}
			>
				<ListChecksIcon strokeWidth={1.75} />
				{running > 0 ? (
					<span className="absolute -end-1 -top-1 h-4 min-w-4 rounded-full bg-brand px-1 text-center text-2xs leading-4 font-semibold text-brand-foreground tabular-nums ring-2 ring-card">
						{running > 99 ? t`99+` : runningCount}
					</span>
				) : (
					failed > 0 && (
						<span
							data-testid="activity-failed-dot"
							className="absolute end-0.75 top-0.75 size-2 rounded-full bg-destructive ring-2 ring-card"
						/>
					)
				)}
			</PopoverTrigger>
			<PopoverContent
				align="end"
				sideOffset={6}
				// A long list scrolls under the button; it does not slide up over the top bar.
				collisionAvoidance={{ side: "none" }}
				aria-label={t`Activity`}
				// The search palette's surface. 560px is the design's tallest tray.
				className="w-95 gap-0 rounded-2xl border-0 bg-card p-0 text-card-foreground shadow-menu"
				style={{ maxHeight: "min(560px, var(--available-height))" }}
			>
				<div className="flex h-12 shrink-0 items-center gap-2 ps-4 pe-2">
					<div className="flex min-w-0 items-baseline gap-2">
						<span className="text-base font-semibold">{t`Activity`}</span>
						{counts.length > 0 && (
							<span className="truncate text-xs text-muted-foreground">
								{`· ${counts.join(" · ")}`}
							</span>
						)}
					</div>
				</div>
				{cantCheck && (
					<p className="mx-1.5 flex items-center gap-3 px-3 py-2 text-xs text-foreground-secondary">
						<TriangleAlertIcon className="size-4 shrink-0 text-warning-text" />
						{t`Can't check on solves. Trying again.`}
					</p>
				)}
				{rows.length === 0 && !sending ? (
					<div className="flex flex-col px-4 pt-1 pb-5 text-xs text-muted-foreground">
						<span>{t`Nothing running`}</span>
						<span>
							{t`Imports, exports and solves show here while they run, whichever network you are in.`}
						</span>
					</div>
				) : (
					<>
						<ScrollArea className="flex min-h-0 flex-col">
							{/* ScrollArea's content is min-width fit-content; containment keeps a long name from widening it. */}
							<ul className="flex flex-col gap-0.5 px-1.5 pb-1.5 contain-inline-size">
								{sending && (
									<li>
										<UploadingRow />
									</li>
								)}
								{rows.map(({ id, row }) => (
									<li key={id}>{row}</li>
								))}
							</ul>
						</ScrollArea>
						<div className="flex h-11 shrink-0 items-center border-t px-2">
							{finished && (
								<TrayRowAction className="px-2.5" onClick={clearFinished}>
									{t`Clear finished`}
								</TrayRowAction>
							)}
							<Tooltip>
								<TooltipTrigger
									render={
										<Button
											variant="ghost"
											size="icon-sm"
											className="ms-auto text-muted-foreground hover:text-foreground"
										/>
									}
									aria-label={footnote}
								>
									<InfoIcon className="size-3.75" />
								</TooltipTrigger>
								<TooltipContent side="top" align="end" className="max-w-65">
									{footnote}
								</TooltipContent>
							</Tooltip>
						</div>
					</>
				)}
			</PopoverContent>
		</Popover>
	);
}
