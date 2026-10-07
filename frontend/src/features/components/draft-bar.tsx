import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getGetNetworkQueryOptions } from "#/sdk/generated/networks/networks";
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
	const [saving, setSaving] = useState(false);
	const framework = useQuery(getGetNetworkQueryOptions(project, network)).data
		?.framework;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework ?? ""),
		enabled: framework !== undefined,
	});
	// The bar stays mounted while it renders nothing, so a dialog left open when the
	// draft emptied would reopen on the next edit.
	useEffect(() => {
		if (draft === undefined) {
			setDiscarding(false);
			setSaving(false);
		}
	}, [draft]);
	if (draft === undefined) {
		return null;
	}
	const names = new Map(
		types.data?.items.map((type) => [type.url_token, type.component_type]),
	);
	const byType = [...typeCounts(draft)]
		.map(([type, count]) => `${names.get(type) ?? type} ×${count}`)
		.join(" · ");
	const count = draft.entries.length;

	return (
		<section
			aria-label="Draft"
			className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-warning/40 border-b bg-warning/10 px-5 py-2.5 text-sm"
		>
			<Badge className="border-warning/50 bg-warning/20 font-semibold text-[11px] text-warning tracking-wide">
				DRAFT
			</Badge>
			<span className="font-medium">{changesLabel(count)}</span>
			<span className="text-muted-foreground">
				{byType} — runs and results use the last saved version
			</span>
			<div className="ms-auto flex items-center gap-2">
				<Button variant="outline" size="sm" onClick={() => setSaving(true)}>
					Review changes
				</Button>
				<Button variant="outline" size="sm" onClick={() => setDiscarding(true)}>
					Discard
				</Button>
				<Button
					size="sm"
					disabled={framework === undefined || types.data === undefined}
					onClick={() => setSaving(true)}
				>
					Save version…
				</Button>
			</div>
			{saving && framework !== undefined && types.data !== undefined && (
				<SaveVersionDialog
					project={project}
					network={network}
					framework={framework}
					draft={draft}
					componentTypes={names}
					onClose={() => setSaving(false)}
					onRefused={onRefused}
					onGoTo={(refusal) => {
						setSaving(false);
						onGoTo(refusal);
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
