import { DiscardDraftDialog } from "./discard-draft-dialog";
import type { BatchRefusal } from "./draft/batch-problem";
import type { Draft } from "./draft/draft";
import { RebaseDialog } from "./rebase/rebase-dialog";
import { SaveVersionDialog } from "./save/save-dialog";
import type { TypeNames } from "./type-label";

export type DraftDialog = "save" | "rebase" | "discard";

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
			<DiscardDraftDialog
				project={project}
				network={network}
				draft={draft}
				typeNames={typeNames}
				open={open === "discard"}
				onOpenChange={(next) => onOpenChange(next ? "discard" : undefined)}
			/>
		</>
	);
}
