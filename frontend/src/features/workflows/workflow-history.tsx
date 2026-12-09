import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowQueryKey,
	getListWorkflowVersionsQueryKey,
	getListWorkflowVersionsQueryOptions,
	restoreWorkflowVersion,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import {
	buildDraftKey,
	useWorkflowDraft,
} from "@/features/workflows/use-workflow-draft";
import { problemOf } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

/** A workflow's versions, newest first, any of which can be restored as a new version. */
export function WorkflowHistory({
	project,
	name,
	currentVersionId,
	onRestored,
}: {
	project: string;
	name: string;
	currentVersionId: string | undefined;
	onRestored?: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const relative = useRelativeTime();
	const versions = useQuery(getListWorkflowVersionsQueryOptions(project, name));
	const restore = useMutation({
		mutationFn: (versionId: string) =>
			restoreWorkflowVersion(project, name, versionId, {}),
		onSuccess: (stored) => {
			queryClient.setQueryData(getGetWorkflowQueryKey(project, name), stored);
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowVersionsQueryKey(project, name),
			});
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowsQueryKey(project),
			});
			// The restored version is what the editor now opens, with no edits on it.
			if (stored.workflow != null)
				useWorkflowDraft
					.getState()
					.reset(
						buildDraftKey(project, name),
						stored.workflow,
						stored.version.version_id,
					);
			const number = stored.version.version_number;
			toast.add({ title: t`Restored as v${number}`, type: "success" });
			onRestored?.();
		},
		onError: (error) =>
			toast.add({
				title: t`Could not restore the version`,
				description: problemOf(error)?.detail ?? undefined,
				type: "error",
			}),
	});
	if (versions.isPending)
		return (
			<div className="grid gap-2 p-1">
				<Skeleton className="h-8 w-full" />
				<Skeleton className="h-8 w-full" />
			</div>
		);
	if (versions.error !== null)
		return (
			<p className="p-2 text-sm text-destructive">
				{problemOf(versions.error)?.detail ?? t`Could not read the history.`}
			</p>
		);
	const items = [...versions.data.items].reverse();
	return (
		<ScrollArea className="max-h-80">
			<ul className="grid p-1">
				{items.map((version) => {
					const isCurrent = version.version_id === currentVersionId;
					const number = version.version_number;
					return (
						<li
							key={version.version_id}
							className={cn(
								"flex items-center gap-3 rounded-md px-2 py-1.5 text-sm",
								isCurrent && "bg-brand-soft",
							)}
						>
							<span className="w-8 font-mono text-xs text-foreground-faint">{`v${number}`}</span>
							<span className="min-w-0 flex-1 truncate">{version.title}</span>
							<span className="shrink-0 text-xs text-foreground-faint">
								{relative(version.created_at)}
							</span>
							{isCurrent ? (
								<span className="w-16 text-end text-xs text-foreground-faint">{t`current`}</span>
							) : (
								<Button
									size="xs"
									variant="outline"
									className="w-16"
									disabled={restore.isPending}
									onClick={() => restore.mutate(version.version_id)}
								>
									{t`Restore`}
								</Button>
							)}
						</li>
					);
				})}
			</ul>
		</ScrollArea>
	);
}
