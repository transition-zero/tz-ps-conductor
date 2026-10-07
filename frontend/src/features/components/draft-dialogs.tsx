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
import type { BatchRefusal } from "./draft/batch-problem";
import type { Draft } from "./draft/draft";
import { writeDraft } from "./draft/store";
import { RebaseDialog } from "./rebase/rebase-dialog";
import { SaveVersionDialog } from "./save/save-dialog";

export type DraftDialog = "save" | "rebase" | "discard";

export function changesLabel(count: number): string {
	return `${count} unsaved ${count === 1 ? "change" : "changes"}`;
}

export function DraftDialogs({
	project,
	network,
	framework,
	draft,
	typeNames,
	open,
	onOpenChange,
	onRefused,
	onGoTo,
	run,
}: {
	project: string;
	network: string;
	framework: string;
	draft: Draft;
	// url token -> the type's singular name
	typeNames: ReadonlyMap<string, string>;
	open: DraftDialog | undefined;
	onOpenChange: (open: DraftDialog | undefined) => void;
	onRefused: (refusals: BatchRefusal[]) => void;
	onGoTo: (refusal: BatchRefusal) => void;
	run?: () => Promise<void>;
}) {
	return (
		<>
			{open === "save" && (
				<SaveVersionDialog
					project={project}
					network={network}
					framework={framework}
					draft={draft}
					componentTypes={typeNames}
					onClose={() => onOpenChange(undefined)}
					onRefused={onRefused}
					onGoTo={(refusal) => {
						onOpenChange(undefined);
						onGoTo(refusal);
					}}
					onStale={() => onOpenChange("rebase")}
					run={run}
				/>
			)}
			{open === "rebase" && (
				<RebaseDialog
					project={project}
					network={network}
					framework={framework}
					draft={draft}
					typeNames={typeNames}
					onClose={() => onOpenChange(undefined)}
					onRebased={() => onOpenChange("save")}
					onDiscard={() => onOpenChange("discard")}
				/>
			)}
			<AlertDialog
				open={open === "discard"}
				onOpenChange={(next) => onOpenChange(next ? "discard" : undefined)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Discard the draft?</AlertDialogTitle>
						<AlertDialogDescription>
							Your {changesLabel(draft.entries.length)} to {network} are lost.
							The saved version stays as it is.
						</AlertDialogDescription>
					</AlertDialogHeader>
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
		</>
	);
}
