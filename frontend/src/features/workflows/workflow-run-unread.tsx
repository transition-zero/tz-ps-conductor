import { useLingui } from "@lingui/react/macro";
import type { WorkflowView } from "@/features/workflows/use-workflow-view";
import { WorkflowEditorNotice } from "@/features/workflows/workflow-editor-notice";
import { Button } from "@/ui/button";
import { Skeleton } from "@/ui/skeleton";

/** The designer while a run is read, once its read has failed, or when its graph cannot be read. */
export function WorkflowRunUnread({
	view,
}: {
	view: Extract<WorkflowView, { kind: "run" }>;
}) {
	const { t } = useLingui();
	if (view.isNotFound)
		return (
			<div className="flex h-full">
				<WorkflowEditorNotice>
					<h2 className="font-medium">{t`This run is not one of this workflow's runs.`}</h2>
				</WorkflowEditorNotice>
			</div>
		);
	if (view.isError)
		return (
			<div className="flex h-full">
				<WorkflowEditorNotice>
					<h2 className="font-medium">{t`Could not load this run.`}</h2>
					<Button variant="outline" onClick={view.retry}>
						{t`Try again`}
					</Button>
				</WorkflowEditorNotice>
			</div>
		);
	if (view.unreadable !== undefined)
		return (
			<div className="flex h-full">
				<WorkflowEditorNotice>
					<h2 className="font-medium">{t`This run cannot be shown as steps.`}</h2>
					<p className="text-sm text-foreground-secondary">{view.unreadable}</p>
				</WorkflowEditorNotice>
			</div>
		);
	return (
		<div
			aria-busy
			className="flex h-full flex-col gap-4 bg-background p-6 canvas-dots"
		>
			<Skeleton className="h-11 w-1/3 rounded-xl" />
			<Skeleton className="h-14 w-1/3 rounded-full" />
			<Skeleton className="h-14 w-1/3 rounded-full" />
			<Skeleton className="h-14 w-1/3 rounded-full" />
		</div>
	);
}
