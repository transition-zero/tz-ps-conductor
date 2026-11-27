import {
	CheckCircleIcon,
	CircleIcon,
	MinusCircleIcon,
	SpinnerIcon,
	XCircleIcon,
} from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { plural } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import {
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { showFailureDetail } from "./failure-opener";
import type { FolderImportStatus } from "./folder-import";
import {
	countRows,
	type FolderImportCounts,
	type FolderImportRow,
	retryFolderImport,
	stopFolderImport,
	useFolderImport,
} from "./folder-imports";
import { closeImportNetworks } from "./import-networks-opener";
import { buildImportFailureView } from "./network-import";

const STATUS_WORDS: Record<FolderImportStatus["state"], string> = {
	waiting: "Waiting",
	uploading: "Uploading",
	importing: "Importing",
	imported: "Imported",
	failed: "Failed",
	stopped: "Stopped",
};

function StatusIcon({ status }: { status: FolderImportStatus }) {
	switch (status.state) {
		case "imported":
			return (
				<CheckCircleIcon
					aria-hidden
					weight="fill"
					className="size-4 text-success"
				/>
			);
		case "failed":
			return (
				<XCircleIcon
					aria-hidden
					weight="fill"
					className="size-4 text-destructive"
				/>
			);
		case "stopped":
			return (
				<MinusCircleIcon aria-hidden className="size-4 text-muted-foreground" />
			);
		case "waiting":
			return (
				<CircleIcon aria-hidden className="size-4 text-muted-foreground" />
			);
		default:
			return (
				<SpinnerIcon
					aria-hidden
					className="size-4 animate-spin text-muted-foreground"
				/>
			);
	}
}

function doneWords({ failed, stopped }: FolderImportCounts): string {
	const words = [
		failed > 0 ? `${plural(failed, "import")} failed.` : "",
		stopped > 0 ? `${stopped} stopped.` : "",
	].filter(Boolean);
	return words.length > 0 ? words.join(" ") : "Every import has ended.";
}

export function ProgressList({ id }: { id: number }) {
	const navigate = useNavigate();
	const run = useFolderImport(id);
	if (run === undefined) {
		return null;
	}
	const { project } = run;
	const counts = countRows(run.rows);
	const { done, total } = counts;
	const rows = done
		? [
				...run.rows.filter((row) => row.status.state === "failed"),
				...run.rows.filter((row) => row.status.state !== "failed"),
			]
		: run.rows;
	const open = (name: string) => () => {
		closeImportNetworks();
		void navigate({
			to: "/projects/$project/networks/$name",
			params: { project, name },
		});
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>
					{done
						? `Imported ${counts.imported} of ${plural(total, "network")} into ${project}`
						: `Importing ${plural(total, "network")} into ${project}`}
				</DialogTitle>
				<DialogDescription>
					{done
						? doneWords(counts)
						: `${counts.ended} of ${total} done. The imports carry on if you close this dialog.`}
				</DialogDescription>
			</DialogHeader>
			<ul
				aria-label="Imports"
				className="max-h-[min(28rem,55vh)] overflow-y-auto rounded-lg border"
			>
				{rows.map((row) => (
					<ProgressRow
						key={row.shown}
						row={row}
						onRetry={(name) => retryFolderImport(id, row.shown, name)}
						onOpen={open}
					/>
				))}
			</ul>
			<DialogFooter>
				{done ? (
					<Button type="button" onClick={closeImportNetworks}>
						Done
					</Button>
				) : (
					<>
						<Button
							type="button"
							variant="outline"
							disabled={counts.waiting === 0}
							onClick={() => stopFolderImport(id)}
						>
							Stop the rest
						</Button>
						<Button type="button" onClick={closeImportNetworks}>
							Continue in background
						</Button>
					</>
				)}
			</DialogFooter>
		</>
	);
}

function ProgressRow({
	row,
	onRetry,
	onOpen,
}: {
	row: FolderImportRow;
	onRetry: (name?: string) => void;
	onOpen: (name: string) => () => void;
}) {
	const { status } = row;
	const failedImport = status.state === "failed" ? status.imported : undefined;
	return (
		<li
			aria-label={row.name}
			className="grid grid-cols-[1rem_minmax(0,1fr)_minmax(0,1fr)_5.5rem_4rem] items-center gap-x-3 border-b px-3 py-2 last:border-b-0"
		>
			<StatusIcon status={status} />
			<span className="truncate font-medium">{row.name}</span>
			<span className="truncate font-mono text-muted-foreground text-xs">
				{row.shown}
			</span>
			<span
				className={
					status.state === "failed"
						? "text-destructive"
						: "text-muted-foreground"
				}
			>
				{STATUS_WORDS[status.state]}
			</span>
			<span className="text-right">
				{status.state === "imported" && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-label={`Open ${status.imported.name}`}
						onClick={onOpen(status.imported.name)}
					>
						Open
					</Button>
				)}
				{status.state === "failed" && status.retryAs === undefined && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-label={`Retry ${row.name}`}
						onClick={() => onRetry()}
					>
						Retry
					</Button>
				)}
			</span>
			{status.state === "failed" && (
				<p className="col-start-2 col-end-6 flex flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
					<span>{status.reason}</span>
					{failedImport !== undefined && (
						<Button
							type="button"
							variant="outline"
							size="xs"
							aria-label={`Details of ${row.name}`}
							onClick={() =>
								showFailureDetail(buildImportFailureView(failedImport))
							}
						>
							Details
						</Button>
					)}
					{status.retryAs !== undefined && (
						<Button
							type="button"
							variant="outline"
							size="xs"
							onClick={() => onRetry(status.retryAs)}
						>
							Retry as {status.retryAs}
						</Button>
					)}
				</p>
			)}
		</li>
	);
}
