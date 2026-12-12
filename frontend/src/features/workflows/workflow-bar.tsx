import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { Button } from "@/ui/button";
import { toast } from "@/ui/toast";

export function WorkflowBar({
	project,
	workflow,
	opens,
}: {
	project: string;
	workflow: string;
	opens: "draft" | "stored";
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const matchRoute = useMatchRoute();
	const draft = useWorkflowDrafts((state) =>
		workflowDraftOf(state.drafts, project, workflow, opens),
	);
	const unsaved = draft !== undefined && (opens === "draft" || draft.edits > 0);
	return (
		<div className="flex h-11.5 shrink-0 items-center gap-3 border-b border-border/55 bg-card px-3">
			{unsaved && (
				<>
					<span className="flex items-center gap-2 text-sm font-medium text-warning-text">
						<span aria-hidden className="size-1.5 rounded-full bg-warning" />
						{draft.edits === 0
							? t`Unsaved`
							: t`${plural(draft.edits, {
									one: "Unsaved · # change",
									other: "Unsaved · # changes",
								})}`}
					</span>
					<Button
						variant="ghost"
						onClick={async () => {
							try {
								await useWorkflowDrafts
									.getState()
									.discard(project, workflow, opens);
							} catch {
								toast.add({
									title: t`Could not discard the workflow in this browser.`,
									type: "error",
								});
								return;
							}
							if (
								opens === "draft" &&
								matchRoute({
									to: "/projects/$project/workflows/$workflow",
									params: { project, workflow },
									search: { draft: true },
								})
							)
								void navigate({
									to: "/projects/$project",
									params: { project },
								});
						}}
					>
						{t`Discard`}
					</Button>
				</>
			)}
		</div>
	);
}
