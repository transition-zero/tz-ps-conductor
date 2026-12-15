import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useState } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import {
	type DraftSlot,
	historyKey,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowHistoryShortcuts } from "@/features/workflows/use-workflow-history-shortcuts";
import { WorkflowDiscardDialog } from "@/features/workflows/workflow-discard-dialog";
import { Button } from "@/ui/button";
import { Redo2Icon, Undo2Icon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { toast } from "@/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

function WorkflowBarHistoryButton({
	label,
	shortcut,
	icon,
	onClick,
}: {
	label: string;
	shortcut: string;
	icon: ReactNode;
	onClick: () => void;
}) {
	return (
		<Tooltip>
			<TooltipTrigger render={<Button variant="ghost" onClick={onClick} />}>
				{icon}
				{label}
			</TooltipTrigger>
			<TooltipContent side="bottom">
				{label}
				<Kbd>{shortcut}</Kbd>
			</TooltipContent>
		</Tooltip>
	);
}

export function WorkflowBar({
	project,
	workflow,
	opens,
}: {
	project: string;
	workflow: string;
	opens: DraftSlot;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const matchRoute = useMatchRoute();
	const [asking, setAsking] = useState(false);
	const draft = useWorkflowDrafts((state) =>
		workflowDraftOf(state.drafts, project, workflow, opens),
	);
	const key = historyKey(project, workflow, opens);
	const canUndo = useWorkflowDrafts(
		(state) => (state.history[key]?.past.length ?? 0) > 0,
	);
	const canRedo = useWorkflowDrafts(
		(state) => (state.history[key]?.future.length ?? 0) > 0,
	);
	const undo = useCallback(
		() => useWorkflowDrafts.getState().undo(project, workflow, opens),
		[project, workflow, opens],
	);
	const redo = useCallback(
		() => useWorkflowDrafts.getState().redo(project, workflow, opens),
		[project, workflow, opens],
	);
	useWorkflowHistoryShortcuts({ undo, redo, canUndo, canRedo });
	const edits = Math.max(draft?.edits ?? 0, 0);
	const unsaved = draft !== undefined && (opens === "draft" || edits > 0);
	const discard = async () => {
		try {
			await useWorkflowDrafts.getState().discard(project, workflow, opens);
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
			void navigate({ to: "/projects/$project", params: { project } });
	};
	return (
		<div className="flex h-11.5 shrink-0 items-center gap-3 border-b border-border/55 bg-card px-3">
			{unsaved && (
				<span className="flex items-center gap-2 text-sm font-medium text-warning-text">
					<span aria-hidden className="size-1.5 rounded-full bg-warning" />
					{edits === 0
						? t`Unsaved`
						: t`${plural(edits, {
								one: "Unsaved · # change",
								other: "Unsaved · # changes",
							})}`}
				</span>
			)}
			{canUndo && (
				<WorkflowBarHistoryButton
					label={t`Undo`}
					shortcut={ON_MAC ? t`⌘Z` : t`Ctrl+Z`}
					icon={<Undo2Icon strokeWidth={1.75} />}
					onClick={undo}
				/>
			)}
			{canRedo && (
				<WorkflowBarHistoryButton
					label={t`Redo`}
					shortcut={ON_MAC ? t`⇧⌘Z` : t`Ctrl+Shift+Z`}
					icon={<Redo2Icon strokeWidth={1.75} />}
					onClick={redo}
				/>
			)}
			{unsaved && (
				<Button
					variant="ghost"
					onClick={() => {
						if (edits > 0) setAsking(true);
						else void discard();
					}}
				>
					{t`Discard`}
				</Button>
			)}
			<WorkflowDiscardDialog
				open={asking}
				onOpenChange={setAsking}
				name={workflow}
				edits={edits}
				onDiscard={() => void discard()}
			/>
		</div>
	);
}
