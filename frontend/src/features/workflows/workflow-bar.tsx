import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import { useSaveShortcut } from "@/features/drafts/use-save-shortcut";
import { useSaveWorkflow } from "@/features/workflows/use-save-workflow";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import {
	type DraftSlot,
	historyKey,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowHistoryShortcuts } from "@/features/workflows/use-workflow-history-shortcuts";
import { renameMutationKey } from "@/features/workflows/use-workflow-rename";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import {
	askingOf,
	useWorkflowRunStarts,
} from "@/features/workflows/use-workflow-run-starts";
import { useWorkflowRunTarget } from "@/features/workflows/use-workflow-run-target";
import {
	savedOf,
	useWorkflowSaved,
} from "@/features/workflows/use-workflow-saved";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
import { WorkflowCancelRunDialog } from "@/features/workflows/workflow-cancel-run-dialog";
import { WorkflowCollapseAll } from "@/features/workflows/workflow-collapse-all";
import { WorkflowDiscardDialog } from "@/features/workflows/workflow-discard-dialog";
import { WorkflowLiveRunStatus } from "@/features/workflows/workflow-live-run-status";
import { WorkflowMenu } from "@/features/workflows/workflow-menu";
import { WorkflowProblemsPill } from "@/features/workflows/workflow-problems-pill";
import { WorkflowRunButton } from "@/features/workflows/workflow-run-button";
import { WorkflowRunValuesDialog } from "@/features/workflows/workflow-run-values-dialog";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Redo2Icon, Undo2Icon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { toast } from "@/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const NO_ERRORS: Record<string, string> = {};

function WorkflowBarHistoryButton({
	label,
	shortcut,
	icon,
	onClick,
	disabled = false,
}: {
	label: string;
	shortcut: string;
	icon: ReactNode;
	onClick: () => void;
	disabled?: boolean;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button variant="ghost" onClick={onClick} disabled={disabled} />
				}
			>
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
	form,
	draftForm,
	isReadOnly = false,
	viewedRun,
	viewedVersionId,
}: {
	project: string;
	workflow: string;
	opens: DraftSlot;
	form: WorkflowForm | null | undefined;
	// The form the values dialog asks over, which a viewed run's form never is.
	draftForm: WorkflowForm | null | undefined;
	// An earlier version or a run is shown: the draft's count stays, its controls go.
	isReadOnly?: boolean;
	// A run is shown, which runs from its steps.
	viewedRun?: { step: string | undefined };
	// An earlier version is shown, which Make a copy copies.
	viewedVersionId?: string;
}) {
	const { t, i18n } = useLingui();
	const navigate = useNavigate();
	const matchRoute = useMatchRoute();
	const [asking, setAsking] = useState(false);
	// The run the cancel dialog asks about.
	const [cancelling, setCancelling] = useState<string>();
	if (asking && isReadOnly) setAsking(false);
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
	const { save, isSaving } = useSaveWorkflow();
	const isRenaming =
		useIsMutating({ mutationKey: renameMutationKey(project, workflow) }) > 0;
	const { live } = useWorkflowRunContext();
	// The dialog closes once its run is read as ended, whether or not it was cancelled.
	if (cancelling !== undefined && cancelling !== live?.id)
		setCancelling(undefined);
	const { start, savesFirst } = useStartWorkflowRun();
	const runTarget = useWorkflowRunTarget(viewedRun?.step);
	const runFrom =
		viewedRun?.step !== undefined && runTarget.from !== undefined
			? { id: viewedRun.step, from: runTarget.from }
			: undefined;
	const canRun = !isReadOnly || viewedRun !== undefined;
	const values = useWorkflowRunStarts((state) =>
		askingOf(state.asking, project, workflow),
	);
	const closeAsking = useCallback(
		() => useWorkflowRunStarts.getState().closeAsking(project, workflow),
		[project, workflow],
	);
	useEffect(() => {
		const starts = useWorkflowRunStarts.getState();
		starts.enter(project, workflow);
		return () => starts.leave(project, workflow);
	}, [project, workflow]);
	useWorkflowHistoryShortcuts({
		undo,
		redo,
		canUndo: canUndo && !isSaving && !isReadOnly,
		canRedo: canRedo && !isSaving && !isReadOnly,
	});
	const edits = Math.max(draft?.edits ?? 0, 0);
	const unsaved = draft !== undefined && (opens === "draft" || edits > 0);
	const canSave = unsaved && !isSaving && !isRenaming && !isReadOnly;
	useSaveShortcut(
		save,
		() => true,
		() => canSave,
	);
	const head = useQuery({
		...storedWorkflowQueryOptions(project, workflow),
		staleTime: "static",
		enabled: opens === "stored",
	}).data?.version.version_id;
	const saved = useWorkflowSaved((state) =>
		savedOf(state.saved, project, workflow),
	);
	useEffect(() => {
		if (unsaved) useWorkflowSaved.getState().forget(project, workflow);
	}, [unsaved, project, workflow]);
	const saveShortcut = ON_MAC ? t`⌘S` : t`Ctrl+S`;
	const discard = async () => {
		if (isReadOnly) return;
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
			{!unsaved && saved !== undefined && saved.id === head && (
				<span className="flex items-center gap-2 text-sm text-foreground-secondary">
					<Badge variant="secondary">{t`v${i18n.number(saved.number)}`}</Badge>
					<span>{t`Saved`}</span>
				</span>
			)}
			{canUndo && !isReadOnly && (
				<WorkflowBarHistoryButton
					label={t`Undo`}
					shortcut={ON_MAC ? t`⌘Z` : t`Ctrl+Z`}
					icon={<Undo2Icon strokeWidth={1.75} />}
					onClick={undo}
					disabled={isSaving}
				/>
			)}
			{canRedo && !isReadOnly && (
				<WorkflowBarHistoryButton
					label={t`Redo`}
					shortcut={ON_MAC ? t`⇧⌘Z` : t`Ctrl+Shift+Z`}
					icon={<Redo2Icon strokeWidth={1.75} />}
					onClick={redo}
					disabled={isSaving}
				/>
			)}
			{unsaved && !isReadOnly && (
				<Button
					variant="ghost"
					disabled={isSaving || isRenaming}
					onClick={() => {
						if (edits > 0) setAsking(true);
						else void discard();
					}}
				>
					{t`Discard`}
				</Button>
			)}
			<div className="ms-auto flex items-center gap-2">
				{form != null && <WorkflowCollapseAll form={form} />}
				{!isReadOnly && (
					<>
						<WorkflowProblemsPill />
						{(live === undefined || unsaved) && (
							<Tooltip>
								<TooltipTrigger
									render={
										<Button
											variant="outline"
											disabled={!canSave}
											onClick={save}
										/>
									}
								>
									{isSaving ? t`Saving…` : t`Save version`}
								</TooltipTrigger>
								<TooltipContent side="bottom">
									{t`Save version`}
									<Kbd>{saveShortcut}</Kbd>
								</TooltipContent>
							</Tooltip>
						)}
					</>
				)}
				{/* Mounted before a run starts, so its first status is announced. */}
				<span role="status" className="contents">
					{live !== undefined && <WorkflowLiveRunStatus run={live} />}
				</span>
				{live !== undefined ? (
					<>
						<Button
							variant="outline"
							disabled={live.is_cancel_requested}
							onClick={() => setCancelling(live.id)}
						>
							{t`Cancel run`}
						</Button>
						<WorkflowCancelRunDialog
							run={live}
							open={cancelling === live.id}
							onOpenChange={(next) => {
								const { id } = live;
								// A cancel answered late closes only its own run's dialog.
								if (!next)
									setCancelling((held) => (held === id ? undefined : held));
							}}
						/>
					</>
				) : (
					canRun && <WorkflowRunButton runFrom={runFrom} />
				)}
				<WorkflowMenu
					project={project}
					name={workflow}
					isDraft={opens === "draft"}
					versionId={viewedVersionId}
				/>
			</div>
			{canRun && draftForm !== undefined && (
				<WorkflowRunValuesDialog
					request={values?.request}
					form={draftForm ?? { name: workflow, variables: [], steps: [] }}
					errors={values?.errors ?? NO_ERRORS}
					detail={values?.detail}
					savesFirst={savesFirst}
					onRun={(sent) => {
						if (values !== undefined)
							start({ ...values.request, askValues: false, values: sent });
					}}
					onClose={closeAsking}
				/>
			)}
			<WorkflowDiscardDialog
				open={asking && !isReadOnly}
				onOpenChange={setAsking}
				name={workflow}
				edits={edits}
				onDiscard={() => void discard()}
			/>
		</div>
	);
}
