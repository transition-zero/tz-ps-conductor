import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiUrl } from "@tz-ps-conductor/sdk/client";
import {
	getGetExportFileUrl,
	getGetExportQueryKey,
	getGetExportQueryOptions,
	useCancelExport,
} from "@tz-ps-conductor/sdk/generated/exports/exports";
import { useEffect, useState } from "react";
import { Elapsed } from "@/components/elapsed";
import { TrayRow } from "@/components/tray-row";
import { CANT_CHECK_AFTER } from "@/features/networks/constants";
import { useExportNetwork } from "@/features/networks/use-export-network";
import {
	type ExportEntry,
	useExportTray,
} from "@/features/networks/use-export-tray";
import { exportFailureWords } from "@/features/networks/utils";
import { problemOf } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { downloadFile } from "@/lib/save-file";
import { Button } from "@/ui/button";
import {
	CircleCheckIcon,
	CircleDashedIcon,
	CircleXIcon,
	Loader2Icon,
	TriangleAlertIcon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";

export function ExportTrayRow({ entry }: { entry: ExportEntry }) {
	switch (entry.status) {
		case "queued":
		case "running":
			return entry.failedPolls >= CANT_CHECK_AFTER ? (
				<LostRow entry={entry} />
			) : (
				<RunningRow entry={entry} />
			);
		case "failed":
			return <FailedRow entry={entry} />;
		case "cancelled":
			return <CancelledRow entry={entry} />;
		default:
			return entry.saved ? (
				<SavedRow entry={entry} />
			) : (
				<UnsavedRow entry={entry} />
			);
	}
}

function RunningRow({ entry }: { entry: ExportEntry }) {
	const { t } = useLingui();
	const title = entry.title;
	const queryClient = useQueryClient();
	const cancel = useCancelExport();

	const cancelExport = async () => {
		try {
			useExportTray
				.getState()
				.update(await cancel.mutateAsync({ id: entry.id }));
		} catch (error) {
			if (problemOf(error)?.type === "/problems/export-finished")
				void queryClient.invalidateQueries({
					queryKey: getGetExportQueryKey(entry.id),
				});
			else
				toast.add({
					title: t`Could not cancel the export. Try again.`,
					type: "error",
				});
		}
	};

	const queued = entry.status === "queued";
	return (
		<TrayRow
			icon={
				queued ? (
					<CircleDashedIcon className="text-muted-foreground" />
				) : (
					<Loader2Icon className="animate-spin text-brand" />
				)
			}
			title={entry.name}
			note={t`Exporting ${title}`}
			action={
				<Button
					variant="outline"
					size="sm"
					disabled={cancel.isPending}
					onClick={() => void cancelExport()}
				>
					{t`Cancel`}
				</Button>
			}
		>
			<span className="text-foreground-secondary tabular-nums">
				{queued ? t`Waiting` : t`Exporting`} ·{" "}
				<Elapsed since={entry.started_at ?? entry.submitted_at} />
			</span>
		</TrayRow>
	);
}

function LostRow({ entry }: { entry: ExportEntry }) {
	const { t } = useLingui();
	const ago = useRelativeTime()(entry.seenAt);
	const title = entry.title;
	return (
		<TrayRow
			className="bg-warning/10"
			icon={<TriangleAlertIcon className="text-warning-text" />}
			title={entry.name}
			note={t`Exporting ${title}`}
			action={
				<Button
					variant="outline"
					size="sm"
					onClick={() => useExportTray.getState().forget(entry.id)}
				>
					{t`Stop following`}
				</Button>
			}
		>
			<span className="text-warning-text">{t`Can't check on this export. Trying again.`}</span>
			<span className="text-muted-foreground">
				{entry.status === "queued"
					? t`Last seen waiting, ${ago}`
					: t`Last seen exporting, ${ago}`}
			</span>
		</TrayRow>
	);
}

function SavedRow({ entry }: { entry: ExportEntry }) {
	const { t, i18n } = useLingui();
	const ago = useRelativeTime();
	const number =
		entry.version_number === null
			? undefined
			: i18n.number(entry.version_number);
	return (
		<TrayRow
			icon={<CircleCheckIcon className="text-success" />}
			title={entry.name}
			note={entry.file_name}
			action={<ExportAgain entry={entry} />}
		>
			<span className="text-foreground-secondary">
				{[
					t`Exported`,
					number === undefined ? undefined : t`version ${number}`,
					entry.finished_at ? ago(entry.finished_at) : undefined,
				]
					.filter(Boolean)
					.join(" · ")}
			</span>
		</TrayRow>
	);
}

// The server deletes the file after a full download and at a restart, so the row reads
// the export again before it offers the file.
function UnsavedRow({ entry }: { entry: ExportEntry }) {
	const { t } = useLingui();
	const read = useQuery(
		getGetExportQueryOptions(entry.id, { query: { staleTime: 0 } }),
	);
	const confirmedGone =
		(read.isFetchedAfterMount && read.data?.has_file === false) ||
		problemOf(read.error)?.type === "/problems/export-not-found";
	// Stored, so Clear finished no longer keeps a row whose file is known to be gone.
	useEffect(() => {
		if (confirmedGone && entry.has_file)
			useExportTray.getState().markGone(entry.id);
	}, [confirmedGone, entry.has_file, entry.id]);
	if (confirmedGone || !entry.has_file) return <GoneRow entry={entry} />;
	// Any other failed read leaves the stored answer standing.
	const checked = read.isFetchedAfterMount || read.isError;

	// A full download elsewhere may have taken the file since the row was drawn.
	const download = async () => {
		const { data, error } = await read.refetch();
		if (
			data?.has_file === false ||
			problemOf(error)?.type === "/problems/export-not-found"
		)
			return;
		downloadFile(apiUrl(getGetExportFileUrl(entry.id)), entry.file_name);
		useExportTray.getState().markSaved(entry.id);
	};

	return (
		<TrayRow
			icon={<CircleCheckIcon className="text-success" />}
			title={entry.name}
			note={entry.file_name}
			action={
				<Button
					variant="outline"
					size="sm"
					disabled={!checked || read.isFetching}
					onClick={() => void download()}
				>
					{t`Download`}
				</Button>
			}
		>
			<span className="text-foreground-secondary">
				{t`Ready · finished while this tab was closed`}
			</span>
		</TrayRow>
	);
}

function ExportAgain({ entry }: { entry: ExportEntry }) {
	const { t } = useLingui();
	const start = useExportNetwork();
	const [starting, setStarting] = useState(false);

	const exportAgain = async () => {
		setStarting(true);
		const started = await start({
			project: entry.project,
			name: entry.name,
			format: entry.format,
			title: entry.title,
			version: entry.version_id,
		});
		if (started) useExportTray.getState().forget(entry.id);
		else setStarting(false);
	};

	return (
		<Button
			variant="outline"
			size="sm"
			disabled={starting}
			onClick={() => void exportAgain()}
		>
			{t`Export again`}
		</Button>
	);
}

function GoneRow({ entry }: { entry: ExportEntry }) {
	const { t } = useLingui();
	return (
		<TrayRow
			icon={<TriangleAlertIcon className="text-destructive" />}
			title={entry.name}
			note={entry.file_name}
			action={<ExportAgain entry={entry} />}
		>
			<span className="text-destructive">
				{t`The file is no longer on the server.`}
			</span>
		</TrayRow>
	);
}

function FailedRow({ entry }: { entry: ExportEntry }) {
	const { t } = useLingui();
	const title = entry.title;
	return (
		<TrayRow
			icon={<TriangleAlertIcon className="text-destructive" />}
			title={entry.name}
			note={t`Exporting ${title}`}
			action={<ExportAgain entry={entry} />}
		>
			<span className="text-destructive">{exportFailureWords(entry)}</span>
		</TrayRow>
	);
}

function CancelledRow({ entry }: { entry: ExportEntry }) {
	const { t } = useLingui();
	const title = entry.title;
	return (
		<TrayRow
			icon={<CircleXIcon className="text-muted-foreground" />}
			title={entry.name}
			note={t`Exporting ${title}`}
		>
			<span className="text-foreground-secondary">{t`Cancelled`}</span>
		</TrayRow>
	);
}
