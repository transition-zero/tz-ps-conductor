import { cn } from "cn";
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
import { changeDetails, OP_BADGE } from "./change-details";
import type { BatchRefusal } from "./draft/batch-problem";
import { type Draft, entryId } from "./draft/draft";
import { writeDraft } from "./draft/store";
import { RebaseDialog } from "./rebase/rebase-dialog";
import { SaveVersionDialog } from "./save/save-dialog";
import { type TypeNames, typeNameOf } from "./type-label";

export type DraftDialog = "save" | "rebase" | "discard";

export function changesLabel(count: number): string {
	return plural(count, "unsaved change");
}

export function DraftDialogs({
	project,
	network,
	framework,
	draft,
	typeNames,
	tokens,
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
	typeNames: TypeNames;
	tokens: ReadonlyMap<string, string>;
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
					typeNames={typeNames}
					tokens={tokens}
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
					tokens={tokens}
					onClose={() => onOpenChange(undefined)}
					onRebased={() => onOpenChange("save")}
					onDiscard={() => onOpenChange("discard")}
				/>
			)}
			<AlertDialog
				open={open === "discard"}
				onOpenChange={(next) => onOpenChange(next ? "discard" : undefined)}
			>
				<AlertDialogContent className="data-[size=default]:sm:max-w-xl">
					<AlertDialogHeader>
						<AlertDialogTitle>Discard the draft?</AlertDialogTitle>
						<AlertDialogDescription>
							Your {changesLabel(draft.entries.length)} to {network} are lost.
							The saved version stays as it is.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<ul
						aria-label="Changes to discard"
						className="max-h-64 divide-y overflow-auto rounded-md border"
					>
						{draft.entries.map((entry) => (
							<li
								key={entryId(entry)}
								className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
							>
								<span
									className={cn(
										"rounded px-1.5 py-0.5 font-medium text-xs",
										OP_BADGE[entry.op],
									)}
								>
									{entry.op}
								</span>
								<span className="shrink-0 font-mono">
									{typeNameOf(typeNames, entry.type)} {entry.name}
								</span>
								<span className="min-w-0 flex-1 break-words text-muted-foreground">
									{entry.op === "delete" && entry.referrers.length > 0
										? `and ${plural(entry.referrers.length, "referrer")}`
										: changeDetails(entry)}
								</span>
							</li>
						))}
					</ul>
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
