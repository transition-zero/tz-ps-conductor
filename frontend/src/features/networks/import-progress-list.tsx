import {
	CheckCircleIcon,
	CircleIcon,
	SpinnerIcon,
	XCircleIcon,
} from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { projectLabel } from "#/features/projects/reserved-project";
import { plural } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import {
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { type FolderImportStatus, hasEnded } from "./folder-import";
import { closeImportNetworks } from "./import-networks-opener";

export interface FolderImportRow {
	shown: string;
	name: string;
	file: File;
	status: FolderImportStatus;
}

const STATUS_WORDS: Record<FolderImportStatus["state"], string> = {
	waiting: "Waiting",
	uploading: "Uploading",
	importing: "Importing",
	imported: "Imported",
	failed: "Failed",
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

export function ProgressList({
	project,
	rows,
}: {
	project: string;
	rows: readonly FolderImportRow[];
}) {
	const navigate = useNavigate();
	const ended = rows.filter((row) => hasEnded(row.status)).length;
	const done = ended === rows.length;
	const imported = rows.filter((row) => row.status.state === "imported").length;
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
						? `Imported ${imported} of ${plural(rows.length, "network")} into ${projectLabel(project)}`
						: `Importing ${plural(rows.length, "network")} into ${projectLabel(project)}`}
				</DialogTitle>
				<DialogDescription>
					{done
						? "Every import has ended."
						: `${ended} of ${rows.length} done.`}
				</DialogDescription>
			</DialogHeader>
			<ul
				aria-label="Imports"
				className="max-h-[min(28rem,55vh)] overflow-y-auto rounded-lg border"
			>
				{rows.map((row) => (
					<li
						key={row.shown}
						aria-label={row.name}
						className="grid grid-cols-[1rem_minmax(0,1fr)_minmax(0,1fr)_5.5rem_4rem] items-center gap-x-3 border-b px-3 py-2 last:border-b-0"
					>
						<StatusIcon status={row.status} />
						<span className="truncate font-medium">{row.name}</span>
						<span className="truncate font-mono text-muted-foreground text-xs">
							{row.shown}
						</span>
						<span
							className={
								row.status.state === "failed"
									? "text-destructive"
									: "text-muted-foreground"
							}
						>
							{STATUS_WORDS[row.status.state]}
						</span>
						<span className="text-right">
							{done && row.status.state === "imported" && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label={`Open ${row.status.imported.name}`}
									onClick={open(row.status.imported.name)}
								>
									Open
								</Button>
							)}
						</span>
						{row.status.state === "failed" && (
							<p className="col-start-2 col-end-6 text-muted-foreground text-xs">
								{row.status.reason}
							</p>
						)}
					</li>
				))}
			</ul>
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					disabled={!done}
					onClick={closeImportNetworks}
				>
					Done
				</Button>
			</DialogFooter>
		</>
	);
}
