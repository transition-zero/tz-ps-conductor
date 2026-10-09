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
	changesLabel,
	referrersLabel,
} from "./change-list";
import { type Draft, entryId } from "./draft/draft";
import { writeDraft } from "./draft/store";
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
	draft: Draft;
	typeNames: TypeNames;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="data-[size=default]:sm:max-w-xl">
				<AlertDialogHeader>
					<AlertDialogTitle>Discard the draft?</AlertDialogTitle>
					<AlertDialogDescription>
						Your {changesLabel(draft.entries.length)} to {network} are lost. The
						saved version stays as it is.
					</AlertDialogDescription>
				</AlertDialogHeader>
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
				<AlertDialogFooter>
					<AlertDialogCancel>Keep editing</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						onClick={() => writeDraft(project, network, undefined)}
					>
						Discard changes
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
