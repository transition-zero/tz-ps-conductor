import { changedSeries } from "#/features/series/series-draft";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { changeDetails } from "./change-details";
import {
	ChangeList,
	ChangeRow,
	referrersLabel,
	SeriesChangeList,
} from "./change-list";
import { entryId } from "./draft/draft";
import { type DraftRecord, seriesPart } from "./draft/record";
import { writeDraftRecord } from "./draft/store";
import { draftLabel } from "./draft-bar";
import type { TypeNames } from "./type-label";

export function DiscardDraftDialog({
	project,
	network,
	draft,
	typeNames,
	open,
	onOpenChange,
}: {
	project: string;
	network: string;
	draft: DraftRecord;
	typeNames: TypeNames;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const series = changedSeries(seriesPart(draft));
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="data-[size=default]:sm:max-w-xl">
				<AlertDialogHeader>
					<AlertDialogTitle>Discard the draft?</AlertDialogTitle>
					<AlertDialogDescription>
						Your {draftLabel(draft.entries.length, series.length)} to {network}{" "}
						{draft.entries.length + series.length === 1 ? "is" : "are"} lost.
						The saved version stays as it is.
					</AlertDialogDescription>
				</AlertDialogHeader>
				{draft.entries.length > 0 && (
					<ChangeList aria-label="Changes to discard">
						{draft.entries.map((entry) => (
							<ChangeRow
								key={entryId(entry)}
								entry={entry}
								typeNames={typeNames}
								details={
									entry.op === "delete" && entry.referrers.length > 0
										? referrersLabel(entry.referrers.length)
										: changeDetails(entry)
								}
							/>
						))}
					</ChangeList>
				)}
				{series.length > 0 && (
					<SeriesChangeList
						aria-label="Series to discard"
						series={series}
						typeNames={typeNames}
					/>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel>Keep editing</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						onClick={() => writeDraftRecord(project, network, undefined)}
					>
						Discard changes
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
