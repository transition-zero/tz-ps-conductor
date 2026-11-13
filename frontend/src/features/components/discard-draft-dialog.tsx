import { useState } from "react";
import { changedSeries } from "#/features/series/series-draft";
import { plural } from "#/lib/format-number";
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
import { discardDraft } from "./draft/store";
import type { TypeNames } from "./type-label";

function lostLabel(changes: number, series: number): string {
	return [
		changes > 0 ? plural(changes, "change") : undefined,
		series > 0 ? plural(series, "series edit") : undefined,
	]
		.filter((part) => part !== undefined)
		.join(" and ");
}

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
	const [discarding, setDiscarding] = useState(false);
	const discard = async () => {
		setDiscarding(true);
		// Stored or refused, the draft is then empty, and its host closes this dialog.
		await discardDraft(project, network);
		setDiscarding(false);
	};
	return (
		<AlertDialog
			open={open}
			onOpenChange={(next) => {
				if (!discarding) {
					onOpenChange(next);
				}
			}}
		>
			<AlertDialogContent className="data-[size=default]:sm:max-w-xl">
				<AlertDialogHeader>
					<AlertDialogTitle>Discard the draft?</AlertDialogTitle>
					<AlertDialogDescription>
						Your {lostLabel(draft.entries.length, series.length)} to {network}{" "}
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
					<AlertDialogCancel disabled={discarding}>
						Keep editing
					</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						disabled={discarding}
						onClick={() => void discard()}
					>
						Discard changes
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
