import { useQueryClient } from "@tanstack/react-query";
import type { StoredWorkflow } from "@tz-ps-composer/sdk/generated/model/storedWorkflow";
import type { StoredWorkflowVersion } from "@tz-ps-composer/sdk/generated/model/storedWorkflowVersion";
import {
	useListWorkflowVersions,
	useRestoreWorkflowVersion,
} from "@tz-ps-composer/sdk/generated/workflows/workflows";
import { readProblem } from "#/features/forms/problem";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { storedWorkflowQueryOptions } from "./stored-workflow";

const EXPLAINS =
	"Every save of this workflow, newest first. A restore writes the version's code as a new version on top of the current one.";
const NO_VERSION = "This workflow has no version yet.";
const REFUSED = "The version could not be restored.";
const CURRENT = "Current";

export function WorkflowVersionsDialog({
	project,
	name,
	currentVersionId,
	open,
	onOpenChange,
	onRestored,
}: {
	project: string;
	name: string;
	// The version the editor opened, as the entity tag the restore route takes.
	currentVersionId: string | undefined;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onRestored: (stored: StoredWorkflow) => void;
}) {
	const queryClient = useQueryClient();
	const { data } = useListWorkflowVersions(project, name, {
		query: { enabled: open },
	});
	const restore = useRestoreWorkflowVersion({
		request: { headers: { "If-Match": `"${currentVersionId ?? ""}"` } },
	});
	const held = [...(data?.items ?? [])].reverse();
	const settle = async (stored: StoredWorkflow) => {
		queryClient.setQueryData(
			storedWorkflowQueryOptions(project, stored.name).queryKey,
			stored,
		);
		onRestored(stored);
		onOpenChange(false);
	};
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Versions of {name}</DialogTitle>
					<DialogDescription>{EXPLAINS}</DialogDescription>
				</DialogHeader>
				<div className="flex max-h-80 flex-col gap-2 overflow-y-auto">
					{held.length === 0 ? (
						<p className="text-muted-foreground text-sm">{NO_VERSION}</p>
					) : (
						held.map((version) => (
							<VersionRow
								key={version.version_id}
								version={version}
								isCurrent={version.version_id === currentVersionId}
								isPending={restore.isPending}
								onRestore={() =>
									void restore
										.mutateAsync({
											project,
											name,
											versionId: version.version_id,
											data: {},
										})
										.then(settle)
										.catch(() => undefined)
								}
							/>
						))
					)}
				</div>
				{restore.isError && (
					<Alert variant="destructive">
						<AlertDescription>{readRefusal(restore.error)}</AlertDescription>
					</Alert>
				)}
				<DialogFooter>
					<DialogClose render={<Button variant="outline">Close</Button>} />
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function VersionRow({
	version,
	isCurrent,
	isPending,
	onRestore,
}: {
	version: StoredWorkflowVersion;
	isCurrent: boolean;
	isPending: boolean;
	onRestore: () => void;
}) {
	return (
		<div className="flex items-center justify-between gap-3 rounded-md border p-2">
			<div className="flex min-w-0 flex-col">
				<p className="truncate font-medium text-sm">
					{version.version_number}. {version.title}
				</p>
				<p className="text-muted-foreground text-xs">
					{new Date(version.created_at).toLocaleString()}
				</p>
			</div>
			{isCurrent ? (
				<p className="shrink-0 text-muted-foreground text-xs">{CURRENT}</p>
			) : (
				<Button
					variant="outline"
					size="sm"
					disabled={isPending}
					onClick={onRestore}
				>
					Restore
				</Button>
			)}
		</div>
	);
}

function readRefusal(error: unknown): string {
	return readProblem(error)?.detail ?? REFUSED;
}
