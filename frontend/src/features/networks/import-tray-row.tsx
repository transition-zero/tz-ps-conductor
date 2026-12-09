import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	getGetImportQueryKey,
	getGetImportQueryOptions,
	useCancelImport,
} from "@tz-ps-conductor/sdk/generated/imports/imports";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { Elapsed } from "@/components/elapsed";
import { TrayRow } from "@/components/tray-row";
import { CANT_CHECK_AFTER } from "@/features/networks/constants";
import { ImportFailureNotice } from "@/features/networks/import-failure-notice";
import { ImportMessageList } from "@/features/networks/import-message-list";
import { useImportFailureAction } from "@/features/networks/use-import-failure-action";
import { useImportFailureWords } from "@/features/networks/use-import-failure-words";
import { useImportQueue } from "@/features/networks/use-import-queue";
import {
	reportImportEnd,
	type TrayEntry,
	useImportTray,
} from "@/features/networks/use-import-tray";
import { useImportedSummary } from "@/features/networks/use-imported-summary";
import { useOpenImported } from "@/features/networks/use-open-imported";
import { isFinished, queuePosition } from "@/features/networks/utils";
import { problemOf } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { Button } from "@/ui/button";
import {
	CircleAlertIcon,
	CircleCheckIcon,
	CircleDashedIcon,
	Loader2Icon,
	TriangleAlertIcon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";

export function ImportTrayRow({ entry }: { entry: TrayEntry }) {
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

export function UploadingRow() {
	const { t, i18n } = useLingui();
	const rows = useImportQueue((state) => state.rows);
	const stopping = useImportQueue((state) => state.stopping);
	const at = i18n.number(queuePosition(rows));
	const total = i18n.number(rows.length);

	return (
		<TrayRow
			icon={<Loader2Icon className="animate-spin text-primary" />}
			title={t`Uploading ${at} of ${total}`}
			note={rows.find((row) => row.status === "uploading")?.file.name}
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
		</TrayRow>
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
			const ended = await cancel.mutateAsync({ id: entry.id });
			reportImportEnd(ended);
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
		<TrayRow
			icon={
				entry.status === "queued" ? (
					<CircleDashedIcon className="text-muted-foreground" />
				) : (
					<Loader2Icon className="animate-spin text-brand" />
				)
			}
			title={entry.name}
			note={entry.file_name}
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
		</TrayRow>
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
		<TrayRow
			className="bg-warning/10"
			icon={<TriangleAlertIcon className="text-warning-text" />}
			title={entry.name}
			note={entry.file_name}
			action={
				<Button variant="outline" size="sm" onClick={() => forget(entry.id)}>
					{t`Stop following`}
				</Button>
			}
		>
			<span className="text-warning-text">{t`Can't check on this import. Trying again.`}</span>
			<span className="text-muted-foreground">{lastSeen}</span>
		</TrayRow>
	);
}

// The stored entry keeps the first problem only, so the import itself is read again for
// every problem and every warning.
function FailedRowReason({ entry }: { entry: TrayEntry }) {
	const words = useImportFailureWords();
	const { data: imported } = useQuery(
		getGetImportQueryOptions(entry.id, {
			query: {
				// Another tab can end an import this tab last read as running, so only a
				// finished record stays fresh.
				staleTime: (query) => {
					const held = query.state.data;
					return held && isFinished(held.status) ? Number.POSITIVE_INFINITY : 0;
				},
				// The rows unmount with the panel, so the record must outlive the five
				// minutes the default keeps it for.
				gcTime: Number.POSITIVE_INFINITY,
			},
		}),
	);
	if (imported && isFinished(imported.status))
		return (
			<ImportFailureNotice imported={imported} className="text-destructive" />
		);
	if (entry.problem)
		return (
			<ImportMessageList
				className="text-destructive"
				messages={[entry.problem]}
			/>
		);
	return <span className="text-destructive">{words}</span>;
}

function FailedRow({ entry }: { entry: TrayEntry }) {
	const { t } = useLingui();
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
		<TrayRow
			className="bg-destructive/5"
			icon={<CircleAlertIcon className="text-destructive" />}
			title={t`Couldn't import ${name}`}
			note={entry.file_name}
		>
			<FailedRowReason entry={entry} />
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
		</TrayRow>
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
		<TrayRow
			icon={<CircleCheckIcon className="text-success" />}
			title={t`Imported ${name}`}
			action={
				<>
					<Button variant="ghost" size="sm" onClick={() => forget(entry.id)}>
						{t`Dismiss`}
					</Button>
					<Button size="sm" onClick={() => void open(entry)}>
						{t`Open`}
					</Button>
				</>
			}
		>
			<span className="text-foreground-secondary">
				{[summary, entry.finished_at ? ago(entry.finished_at) : undefined]
					.filter(Boolean)
					.join(" · ")}
			</span>
		</TrayRow>
	);
}

function CancelledRow({ entry }: { entry: TrayEntry }) {
	const { t } = useLingui();
	const forget = useImportTray((state) => state.forget);
	return (
		<TrayRow
			icon={<CircleDashedIcon className="text-muted-foreground" />}
			title={entry.name}
			note={entry.file_name}
			action={
				<Button variant="ghost" size="sm" onClick={() => forget(entry.id)}>
					{t`Dismiss`}
				</Button>
			}
		>
			<span className="text-foreground-secondary">{t`Cancelled`}</span>
		</TrayRow>
	);
}
