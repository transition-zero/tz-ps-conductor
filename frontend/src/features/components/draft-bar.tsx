import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useState } from "react";
import {
	getGetNetworkQueryOptions,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
} from "#/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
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
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import type { BatchRefusal } from "./draft/batch-problem";
import { typeCounts } from "./draft/draft";
import { writeDraft } from "./draft/store";
import { RebaseDialog } from "./rebase/rebase-dialog";
import { SaveVersionDialog } from "./save/save-dialog";
import { useDraft } from "./use-draft";

export function changesLabel(count: number): string {
	return `${count} unsaved ${count === 1 ? "change" : "changes"}`;
}

export function DraftBar({
	project,
	network,
	onRefused,
	onGoTo,
}: {
	project: string;
	network: string;
	onRefused: (refusals: BatchRefusal[]) => void;
	onGoTo: (refusal: BatchRefusal) => void;
}) {
	const draft = useDraft(project, network);
	const [discarding, setDiscarding] = useState(false);
	const [open, setOpen] = useState<"save" | "rebase">();
	const queryClient = useQueryClient();
	const current = useQuery(getGetNetworkQueryOptions(project, network)).data;
	const framework = current?.framework;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework ?? ""),
		enabled: framework !== undefined,
	});
	const target = current?.version_id ?? undefined;
	const stale =
		draft !== undefined && target !== undefined && draft.baseVersion !== target;
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(project, network),
		enabled: stale,
	});
	const numberOf = (id: string | undefined) =>
		versions.data?.items.find((version) => version.version_id === id)
			?.version_number;
	const targetNumber = numberOf(target);
	const listed = versions.data !== undefined;
	useEffect(() => {
		if (stale && listed && targetNumber === undefined) {
			void queryClient.invalidateQueries({
				queryKey: getListNetworkVersionsQueryKey(project, network),
			});
		}
	}, [stale, listed, targetNumber, queryClient, project, network]);
	// The bar stays mounted while it renders nothing, so a dialog left open when the
	// draft emptied would reopen on the next edit.
	useEffect(() => {
		if (draft === undefined) {
			setDiscarding(false);
			setOpen(undefined);
		}
	}, [draft]);
	if (draft === undefined) {
		return null;
	}
	const baseNumber = numberOf(draft.baseVersion);
	const ready = framework !== undefined && types.data !== undefined;
	const names = new Map(
		types.data?.items.map((type) => [type.url_token, type.component_type]),
	);
	const byType = [...typeCounts(draft)]
		.map(([type, count]) => `${names.get(type) ?? type} ×${count}`)
		.join(" · ");
	const count = draft.entries.length;

	const onto = targetNumber === undefined ? "" : ` on v${targetNumber}`;
	return (
		<section
			aria-label="Draft"
			className={cn(
				"flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-5 py-2.5 text-sm",
				stale
					? "border-destructive/40 bg-destructive/10"
					: "border-warning/40 bg-warning/10",
			)}
		>
			{stale ? (
				<>
					<Badge
						variant="destructive"
						className="font-semibold text-[11px] tracking-wide"
					>
						STALE
					</Badge>
					<span className="font-medium">
						{network} changed
						{targetNumber === undefined ? "" : ` to v${targetNumber}`} while you
						edited
					</span>
					<span className="text-muted-foreground">
						Your {count === 1 ? "change was" : `${count} changes were`} drafted
						on{" "}
						{baseNumber === undefined ? "an earlier version" : `v${baseNumber}`}
						.
					</span>
				</>
			) : (
				<>
					<Badge className="border-warning/50 bg-warning/20 font-semibold text-[11px] text-warning tracking-wide">
						DRAFT
					</Badge>
					<span className="font-medium">{changesLabel(count)}</span>
					<span className="text-muted-foreground">
						{byType} — runs and results use the last saved version
					</span>
				</>
			)}
			<div className="ms-auto flex items-center gap-2">
				<Button
					variant="outline"
					size="sm"
					onClick={() => setOpen(stale ? "rebase" : "save")}
				>
					Review changes
				</Button>
				<Button variant="outline" size="sm" onClick={() => setDiscarding(true)}>
					Discard
				</Button>
				<Button
					size="sm"
					disabled={!ready}
					onClick={() => setOpen(stale ? "rebase" : "save")}
				>
					{stale ? `Re-apply${onto}…` : "Save version…"}
				</Button>
			</div>
			{open === "save" && ready && (
				<SaveVersionDialog
					project={project}
					network={network}
					framework={framework}
					draft={draft}
					componentTypes={names}
					onClose={() => setOpen(undefined)}
					onRefused={onRefused}
					onGoTo={(refusal) => {
						setOpen(undefined);
						onGoTo(refusal);
					}}
					onStale={() => setOpen("rebase")}
				/>
			)}
			{open === "rebase" && ready && (
				<RebaseDialog
					project={project}
					network={network}
					framework={framework}
					draft={draft}
					typeNames={names}
					onClose={() => setOpen(undefined)}
					onRebased={() => setOpen("save")}
					onDiscard={() => {
						setOpen(undefined);
						setDiscarding(true);
					}}
				/>
			)}
			<AlertDialog open={discarding} onOpenChange={setDiscarding}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Discard the draft?</AlertDialogTitle>
						<AlertDialogDescription>
							Your {changesLabel(count)} to {network} are lost. The saved
							version stays as it is.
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
		</section>
	);
}
