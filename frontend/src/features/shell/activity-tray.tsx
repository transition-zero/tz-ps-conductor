import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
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
import { RunTrayRow } from "@/features/runs/run-tray-row";
import { useDismissedRuns } from "@/features/runs/use-dismissed-runs";
import { useEndingNotices } from "@/features/runs/use-ending-notices";
import { activityRunsQueryOptions, isInFlight } from "@/features/runs/utils";
import { Button } from "@/ui/button";
import { CircleCheckIcon, ListChecksIcon, TriangleAlertIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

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
	const { data, dataUpdatedAt, errorUpdateCount, refetch } = useQuery(
		activityRunsQueryOptions(),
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
		(run) => isInFlight(run) || !dismissed.includes(run.id),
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

	const inProgress = rows.filter((row) => row.finished_at === undefined);
	const finished = rows.filter((row) => row.finished_at !== undefined);
	const running = inProgress.length + (sending ? unsent : 0);
	const failed = rows.filter((row) => row.status === "failed").length;
	const runningCount = i18n.number(running);
	const failedCount = i18n.number(failed);
	const counts = [
		running > 0 ? t`${runningCount} running` : undefined,
		failed > 0 ? t`${failedCount} failed` : undefined,
	].filter((part) => part !== undefined);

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
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={<Button variant="ghost" size="icon" className="relative" />}
				aria-label={
					counts.length > 0 ? t`Activity: ${counts.join(", ")}` : t`Activity`
				}
			>
				<ListChecksIcon strokeWidth={1.75} />
				{running > 0 ? (
					<span className="absolute -end-1.25 -top-0.75 h-4 min-w-4 rounded-full bg-primary px-1 text-center text-2xs leading-4 font-semibold text-primary-foreground tabular-nums ring-2 ring-card">
						{running > 99 ? t`99+` : runningCount}
					</span>
				) : (
					failed > 0 && (
						<span
							data-testid="activity-failed-dot"
							className="absolute end-1.25 top-1.25 size-2 rounded-full bg-destructive ring-2 ring-card"
						/>
					)
				)}
			</PopoverTrigger>
			<PopoverContent
				align="end"
				// A long list scrolls under the button; it does not slide up over the top bar.
				collisionAvoidance={{ side: "none" }}
				aria-label={t`Activity`}
				className="w-96 gap-0"
			>
				<div className="flex items-baseline gap-2 px-2.5 pt-1.5 pb-2">
					<span className="font-semibold">{t`Activity`}</span>
					{counts.length > 0 && (
						<span className="text-xs text-muted-foreground">
							{`· ${counts.join(" · ")}`}
						</span>
					)}
				</div>
				{cantCheck && (
					<p className="mb-1 flex items-center gap-2 rounded-md bg-warning/10 px-2.5 py-2 text-xs text-warning-text">
						<TriangleAlertIcon className="size-3.5 shrink-0" />
						{t`Can't check on solves. Trying again.`}
					</p>
				)}
				{rows.length === 0 && !sending ? (
					<div className="flex flex-col items-center gap-1 px-8 pt-6 pb-8 text-center">
						<CircleCheckIcon className="mb-2 size-6 text-foreground-faint" />
						<span className="font-medium">{t`Nothing running`}</span>
						<span className="max-w-65 text-xs text-muted-foreground">
							{t`Imports, exports and solves show here while they run, whichever network you are in.`}
						</span>
					</div>
				) : (
					<>
						<ScrollArea className="flex min-h-0 flex-col">
							{/* ScrollArea's content is min-width fit-content; containment keeps a long name from widening it. */}
							<div className="contain-inline-size">
								{(sending || inProgress.length > 0) && (
									<ActivityTrayGroup label={t`In progress`}>
										{sending && (
											<li>
												<UploadingRow />
											</li>
										)}
										{inProgress.map(({ id, row }) => (
											<li key={id}>{row}</li>
										))}
									</ActivityTrayGroup>
								)}
								{finished.length > 0 && (
									<ActivityTrayGroup
										label={t`Finished`}
										hint={t`Cleared after 24 hours`}
									>
										{finished.map(({ id, row }) => (
											<li key={id}>{row}</li>
										))}
									</ActivityTrayGroup>
								)}
							</div>
						</ScrollArea>
						<div className="-mx-1 mt-1 flex items-center gap-2 border-t px-3.5 pt-1.5 pb-0.5">
							<span className="text-xs text-muted-foreground">
								{t`Keeps running if you close this window.`}
							</span>
							{finished.length > 0 && (
								<Button
									variant="ghost"
									size="xs"
									className="ms-auto"
									onClick={clearFinished}
								>
									{t`Clear finished`}
								</Button>
							)}
						</div>
					</>
				)}
			</PopoverContent>
		</Popover>
	);
}

export function ActivityTrayGroup({
	label,
	hint,
	children,
}: {
	label: string;
	hint?: string;
	children: React.ReactNode;
}) {
	return (
		<section className="not-first:mt-1.5">
			<div className="flex items-baseline justify-between gap-2 px-2.5 pt-1 pb-0.5 text-xs">
				<span className="font-medium text-muted-foreground">{label}</span>
				{hint && <span className="text-foreground-faint">{hint}</span>}
			</div>
			<ul>{children}</ul>
		</section>
	);
}
