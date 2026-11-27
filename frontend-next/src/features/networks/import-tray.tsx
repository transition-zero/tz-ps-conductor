import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	getGetImportQueryKey,
	useCancelImport,
} from "@tz-ps-conductor/sdk/generated/imports/imports";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { Elapsed } from "@/components/elapsed";
import { CANT_CHECK_AFTER } from "@/features/networks/constants";
import { ImportMessageList } from "@/features/networks/import-message-list";
import { useImportFailureAction } from "@/features/networks/use-import-failure-action";
import { useImportFailureWords } from "@/features/networks/use-import-failure-words";
import { useImportQueue } from "@/features/networks/use-import-queue";
import {
	type TrayEntry,
	useImportTray,
} from "@/features/networks/use-import-tray";
import { useImportedSummary } from "@/features/networks/use-imported-summary";
import { useOpenImported } from "@/features/networks/use-open-imported";
import { isFinished, queuePosition } from "@/features/networks/utils";
import { problemOf } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	CircleAlertIcon,
	CircleCheckIcon,
	CircleDashedIcon,
	InfoIcon,
	Loader2Icon,
	TriangleAlertIcon,
	UploadIcon,
} from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";
import { toast } from "@/ui/toast";

const RANK: Record<NetworkImport["status"], number> = {
	running: 0,
	queued: 1,
	failed: 2,
	succeeded: 3,
	cancelled: 3,
};

const byRank = (a: TrayEntry, b: TrayEntry) =>
	RANK[a.status] - RANK[b.status] ||
	Date.parse(b.submitted_at) - Date.parse(a.submitted_at);

export function ImportTray() {
	const { t, i18n } = useLingui();
	const entries = useImportTray((state) => state.entries);
	const open = useImportTray((state) => state.open);
	const setOpen = useImportTray((state) => state.setOpen);
	const clearFinished = useImportTray((state) => state.clearFinished);
	const sending = useImportQueue((state) => state.sending);
	const unsent = useImportQueue(
		(state) =>
			state.rows.filter(
				(row) => row.status === "waiting" || row.status === "uploading",
			).length,
	);

	if (entries.length === 0 && !sending) return null;

	const running =
		entries.filter((entry) => !isFinished(entry.status)).length +
		(sending ? unsent : 0);
	const failed = entries.filter((entry) => entry.status === "failed").length;
	const runningCount = i18n.number(running);
	const failedCount = i18n.number(failed);
	const counts = [
		running > 0 ? t`${runningCount} running` : undefined,
		failed > 0 ? t`${failedCount} failed` : undefined,
	].filter((part) => part !== undefined);

	return (
		<Popover open={open} onOpenChange={(next) => setOpen(next, sending)}>
			<PopoverTrigger
				render={
					running > 0 ? (
						<Button variant="outline" />
					) : (
						<Button variant="ghost" size="icon" className="relative" />
					)
				}
				aria-label={
					counts.length > 0 ? t`Imports: ${counts.join(", ")}` : t`Imports`
				}
			>
				{running > 0 ? (
					<>
						<Loader2Icon className="animate-spin" />
						{t`Importing ${runningCount}`}
					</>
				) : (
					<>
						<UploadIcon strokeWidth={1.75} />
						{failed > 0 && (
							<span className="absolute end-1.5 top-1.5 size-2 rounded-full bg-destructive ring-2 ring-card" />
						)}
					</>
				)}
			</PopoverTrigger>
			<PopoverContent
				align="end"
				aria-label={t`Imports`}
				className="w-105 gap-0 p-0"
			>
				<div className="flex items-center gap-2 border-b px-4 py-3">
					<span className="font-semibold">{t`Imports`}</span>
					<span className="text-xs text-muted-foreground">
						{counts.length > 0 && `· ${counts.join(" · ")}`}
					</span>
					<Button
						variant="ghost"
						size="xs"
						className="ms-auto"
						onClick={clearFinished}
					>
						{t`Clear finished`}
					</Button>
				</div>
				<ScrollArea className="max-h-96">
					{/* ScrollArea's content is min-width fit-content; containment keeps a long name from widening it. */}
					<ul className="contain-inline-size">
						{sending && (
							<li className="border-b last:border-b-0">
								<UploadingRow />
							</li>
						)}
						{[...entries].sort(byRank).map((entry) => (
							<li key={entry.id} className="border-b last:border-b-0">
								<TrayRow entry={entry} />
							</li>
						))}
					</ul>
				</ScrollArea>
				<p className="flex items-start gap-2 rounded-b-lg border-t bg-muted/50 px-4 py-2.5 text-xs text-muted-foreground">
					<InfoIcon className="mt-0.5 size-3.5 shrink-0" />
					{t`Imports started in this browser. They carry on if you close the tab and show again when you come back.`}
				</p>
			</PopoverContent>
		</Popover>
	);
}

function TrayRow({ entry }: { entry: TrayEntry }) {
	if (!isFinished(entry.status))
		return entry.failedPolls >= CANT_CHECK_AFTER ? (
			<LostRow entry={entry} />
		) : (
			<RunningRow entry={entry} />
		);
	if (entry.status === "failed") return <FailedRow entry={entry} />;
	if (entry.status === "succeeded") return <SucceededRow entry={entry} />;
	return <CancelledRow entry={entry} />;
}

function Row({
	icon,
	title,
	fileName,
	children,
	action,
	className,
}: {
	icon: React.ReactNode;
	title: string;
	fileName?: string;
	children: React.ReactNode;
	action?: React.ReactNode;
	className?: string;
}) {
	return (
		<div className={cn("flex gap-3 px-4 py-3.5", className)}>
			<span className="mt-0.5 shrink-0 [&_svg]:size-4">{icon}</span>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
				<div className="flex items-baseline gap-2">
					<span className="truncate text-sm font-medium" title={title}>
						{title}
					</span>
					{fileName && (
						<span className="truncate text-muted-foreground">{fileName}</span>
					)}
				</div>
				{children}
			</div>
			{action && <div className="shrink-0 self-center">{action}</div>}
		</div>
	);
}

function UploadingRow() {
	const { t, i18n } = useLingui();
	const rows = useImportQueue((state) => state.rows);
	const stopping = useImportQueue((state) => state.stopping);
	const at = i18n.number(queuePosition(rows));
	const total = i18n.number(rows.length);

	return (
		<Row
			icon={<Loader2Icon className="animate-spin text-primary" />}
			title={t`Uploading ${at} of ${total}`}
			fileName={rows.find((row) => row.status === "uploading")?.file.name}
			action={
				<Button
					variant="outline"
					size="sm"
					disabled={stopping}
					onClick={() => useImportQueue.getState().stop()}
				>
					{stopping ? t`Stopping after this file` : t`Stop`}
				</Button>
			}
		>
			<span className="text-muted-foreground">
				{t`Keep this tab open until every file is uploaded.`}
			</span>
		</Row>
	);
}

function useStepLabel() {
	const { t } = useLingui();
	return (entry: TrayEntry) =>
		entry.status === "queued"
			? t`Waiting`
			: entry.phase === "saving"
				? t`Saving components`
				: t`Reading the file`;
}

function RunningRow({ entry }: { entry: TrayEntry }) {
	const { t } = useLingui();
	const step = useStepLabel();
	const queryClient = useQueryClient();
	const cancel = useCancelImport();
	const forget = useImportTray((state) => state.forget);

	const cancelImport = async () => {
		try {
			await cancel.mutateAsync({ id: entry.id });
			forget(entry.id);
		} catch (error) {
			if (problemOf(error)?.type === "/problems/import-finished")
				void queryClient.invalidateQueries({
					queryKey: getGetImportQueryKey(entry.id),
				});
			else
				toast.add({
					title: t`Could not cancel the import. Try again.`,
					type: "error",
				});
		}
	};

	const project = entry.project;
	return (
		<Row
			icon={
				entry.status === "queued" ? (
					<CircleDashedIcon className="text-muted-foreground" />
				) : (
					<Loader2Icon className="animate-spin text-primary" />
				)
			}
			title={entry.name}
			fileName={entry.file_name}
			action={
				<Button
					variant="outline"
					size="sm"
					disabled={cancel.isPending}
					onClick={() => void cancelImport()}
				>
					{t`Cancel`}
				</Button>
			}
		>
			<span className="text-foreground-secondary tabular-nums">
				{step(entry)} ·{" "}
				<Elapsed since={entry.started_at ?? entry.submitted_at} />
			</span>
			<span className="text-muted-foreground">{t`into ${project}`}</span>
		</Row>
	);
}

function LostRow({ entry }: { entry: TrayEntry }) {
	const { t } = useLingui();
	const ago = useRelativeTime()(entry.seenAt);
	const forget = useImportTray((state) => state.forget);
	const lastSeen =
		entry.status === "queued"
			? t`Last seen waiting, ${ago}`
			: entry.phase === "saving"
				? t`Last seen saving components, ${ago}`
				: t`Last seen reading the file, ${ago}`;
	return (
		<Row
			className="bg-warning/10"
			icon={<TriangleAlertIcon className="text-warning-text" />}
			title={entry.name}
			fileName={entry.file_name}
			action={
				<Button variant="outline" size="sm" onClick={() => forget(entry.id)}>
					{t`Stop following`}
				</Button>
			}
		>
			<span className="text-warning-text">{t`Can't check on this import. Trying again.`}</span>
			<span className="text-muted-foreground">{lastSeen}</span>
		</Row>
	);
}

function FailedRow({ entry }: { entry: TrayEntry }) {
	const { t } = useLingui();
	const words = useImportFailureWords();
	const forget = useImportTray((state) => state.forget);
	const failureAction = useImportFailureAction();
	const names = useQuery({
		...getListNetworksQueryOptions(entry.project),
		enabled: entry.failure_reason === "network-exists",
	});
	// The name taken is the likeliest clash until the list loads; Import as checks again.
	const action = failureAction(
		entry,
		names.data?.items.map((network) => network.name) ?? [entry.name],
	);
	const name = entry.name;
	return (
		<Row
			className="bg-destructive/5"
			icon={<CircleAlertIcon className="text-destructive" />}
			title={t`Couldn't import ${name}`}
			fileName={entry.file_name}
		>
			{entry.problem ? (
				<ImportMessageList
					className="text-destructive"
					messages={[entry.problem]}
				/>
			) : (
				<span className="text-destructive">{words}</span>
			)}
			<div className="mt-1 flex gap-3">
				<button
					type="button"
					className="font-semibold underline underline-offset-2 disabled:opacity-50"
					disabled={names.isFetching || action.disabled}
					onClick={action.onClick}
				>
					{action.label}
				</button>
				<button
					type="button"
					className="font-medium text-foreground-secondary hover:text-foreground"
					onClick={() => forget(entry.id)}
				>
					{t`Dismiss`}
				</button>
			</div>
		</Row>
	);
}

function SucceededRow({ entry }: { entry: TrayEntry }) {
	const { t } = useLingui();
	const summary = useImportedSummary()(entry.counts);
	const ago = useRelativeTime();
	const open = useOpenImported();
	const forget = useImportTray((state) => state.forget);
	const name = entry.name;
	return (
		<Row
			icon={<CircleCheckIcon className="text-success" />}
			title={t`Imported ${name}`}
			action={
				<div className="flex gap-1">
					<Button variant="ghost" size="sm" onClick={() => forget(entry.id)}>
						{t`Dismiss`}
					</Button>
					<Button size="sm" onClick={() => void open(entry)}>
						{t`Open`}
					</Button>
				</div>
			}
		>
			<span className="text-foreground-secondary">
				{[summary, entry.finished_at ? ago(entry.finished_at) : undefined]
					.filter(Boolean)
					.join(" · ")}
			</span>
		</Row>
	);
}

function CancelledRow({ entry }: { entry: TrayEntry }) {
	const { t } = useLingui();
	const forget = useImportTray((state) => state.forget);
	return (
		<Row
			icon={<CircleDashedIcon className="text-muted-foreground" />}
			title={entry.name}
			fileName={entry.file_name}
			action={
				<Button variant="ghost" size="sm" onClick={() => forget(entry.id)}>
					{t`Dismiss`}
				</Button>
			}
		>
			<span className="text-foreground-secondary">{t`Cancelled`}</span>
		</Row>
	);
}
