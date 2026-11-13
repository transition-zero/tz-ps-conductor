import type { ReactNode } from "react";
import { DiscardDraftDialog } from "./discard-draft-dialog";
import type { BatchRefusal } from "./draft/batch-problem";
import type { DraftRecord } from "./draft/record";
import { RebaseDialog } from "./rebase/rebase-dialog";
import { SaveVersionDialog } from "./save/save-dialog";
import type { TypeMaps } from "./type-label";

export type DraftDialog = "save" | "rebase" | "discard";

// Shown in Save and run; `check` says whether they may be sent, and shows why not.
export interface RunOptions {
	fields: ReactNode;
	check: () => boolean;
}

export function DraftDialogs({
	project,
	network,
	framework,
	draft,
	types,
	open,
	onOpenChange,
	onRefused,
	onGoTo,
	run,
	runOptions,
}: {
	project: string;
	network: string;
	framework: string;
	draft: DraftRecord;
	types: TypeMaps;
	open: DraftDialog | undefined;
	onOpenChange: (open: DraftDialog | undefined) => void;
	onRefused: (refusals: BatchRefusal[]) => void;
	onGoTo: (refusal: BatchRefusal) => void;
	run?: (version: string) => Promise<void>;
	runOptions?: RunOptions;
}) {
	return (
		<>
			{open === "save" && (
				<SaveVersionDialog
					project={project}
					network={network}
					framework={framework}
					draft={draft}
					types={types}
					onClose={() => onOpenChange(undefined)}
					onRefused={onRefused}
					onGoTo={(refusal) => {
						onOpenChange(undefined);
						onGoTo(refusal);
					}}
					onStale={() => onOpenChange("rebase")}
					run={run}
					runOptions={runOptions}
				/>
			)}
			{open === "rebase" && (
				<RebaseDialog
					project={project}
					network={network}
					framework={framework}
					draft={draft}
					types={types}
					onClose={() => onOpenChange(undefined)}
					onRebased={() => onOpenChange("save")}
					onDiscard={() => onOpenChange("discard")}
				/>
			)}
			<DiscardDraftDialog
				project={project}
				network={network}
				draft={draft}
				typeNames={types.names}
				open={open === "discard"}
				onOpenChange={(next) => onOpenChange(next ? "discard" : undefined)}
			/>
		</>
	);
}
