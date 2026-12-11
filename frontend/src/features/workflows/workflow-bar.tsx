import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { Button } from "@/ui/button";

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
	const draft = useWorkflowDrafts((state) => {
		const found = workflowDraftOf(state.drafts, project, workflow);
		return found !== undefined &&
			(found.baseVersionId === undefined) === (opens === "draft")
			? found
			: undefined;
	});
	const unsaved =
		draft !== undefined &&
		(draft.baseVersionId === undefined || draft.edits > 0);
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
							await useWorkflowDrafts.getState().discard(project, workflow);
							if (draft.baseVersionId === undefined)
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
