import { useLingui } from "@lingui/react/macro";
import type { WorkflowView } from "@/features/workflows/use-workflow-view";
import { WorkflowEditorNotice } from "@/features/workflows/workflow-editor-notice";
import { Button } from "@/ui/button";
import { Skeleton } from "@/ui/skeleton";

/** The designer while an earlier version is read, or once its read has failed. */
export function WorkflowVersionUnread({
	view,
}: {
	view: Extract<WorkflowView, { kind: "version" }>;
}) {
	const { t } = useLingui();
	if (view.isNotFound)
		return (
			<div className="flex h-full">
				<WorkflowEditorNotice>
					<h2 className="font-medium">{t`This version is not in the workflow's history.`}</h2>
				</WorkflowEditorNotice>
			</div>
		);
	if (view.isError)
		return (
			<div className="flex h-full">
				<WorkflowEditorNotice>
					<h2 className="font-medium">{t`Could not load this version.`}</h2>
					<Button variant="outline" onClick={view.retry}>
						{t`Try again`}
					</Button>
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
