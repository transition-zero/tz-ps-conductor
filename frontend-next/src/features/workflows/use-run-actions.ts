import { useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowRefusal } from "@tz-ps-conductor/sdk/generated/model/workflowRefusal";
import {
	cancelWorkflowRun,
	createWorkflowRun,
	getListWorkflowRunsQueryKey,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	createWorkflow,
	getGetWorkflowQueryKey,
	getListStoredWorkflowsQueryKey,
	getListWorkflowVersionsQueryKey,
	saveWorkflow,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { fromWireForm, toWireForm } from "@/features/workflows/functions";
import {
	type RunRequest,
	useEditorStore,
} from "@/features/workflows/use-editor-store";
import { useWorkflowDraft } from "@/features/workflows/use-workflow-draft";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

export class SaveConflictError extends Error {}

// A refused body lists each problem under `errors`, which says more than `detail`.
function readProblemText(error: unknown): string | undefined {
	const problem = problemOf(error);
	const first = problem?.errors?.[0]?.message;
	return first ?? problem?.detail ?? undefined;
}

interface RunActionsInput {
	project: string;
	name: string;
	draftKey: string;
	stored: StoredWorkflow | undefined;
	isDirty: boolean;
	refusal: WorkflowRefusal | null | undefined;
	liveRunId: string | undefined;
}

/** Save, Save and run, and Cancel, with what each says when it is refused. */
export function useRunActions({
	project,
	name,
	draftKey,
	stored,
	isDirty,
	refusal,
	liveRunId,
}: RunActionsInput) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const noAnswer = t`The server did not answer. Your draft is kept in this browser.`;

	const save = useMutation({
		mutationFn: async (): Promise<{ saved: StoredWorkflow; sent: string }> => {
			const draft = useWorkflowDraft.getState().drafts[draftKey];
			if (draft === undefined) throw new Error("No draft to save.");
			const body = {
				title: stored?.version.title || draft.form.name,
				description: stored?.version.description ?? "",
				workflow: toWireForm(draft.form),
			};
			try {
				const saved =
					draft.baseVersionId === undefined
						? await createWorkflow(project, body)
						: await saveWorkflow(project, name, body, {
								headers: { "If-Match": `"${draft.baseVersionId}"` },
							});
				return { saved, sent: JSON.stringify(draft.form) };
			} catch (error) {
				if (error instanceof ApiError && error.status === 412)
					throw new SaveConflictError();
				throw error;
			}
		},
		onSuccess: ({ saved, sent }) => {
			queryClient.setQueryData(
				getGetWorkflowQueryKey(project, saved.name),
				saved,
			);
			void queryClient.invalidateQueries({
				queryKey: getListStoredWorkflowsQueryKey(project),
			});
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowVersionsQueryKey(project, saved.name),
			});
			const held = useWorkflowDraft.getState();
			const draft = held.drafts[draftKey];
			// An edit made while the save was in flight stays a draft on the new version.
			// Compared with what was sent: the server normalises what it stores.
			if (draft !== undefined && JSON.stringify(draft.form) !== sent)
				held.rebase(draftKey, saved.version.version_id);
			else if (draft !== undefined && saved.workflow != null)
				held.markSaved(
					draftKey,
					fromWireForm(saved.workflow),
					saved.version.version_id,
				);
			else
				held.reset(
					draftKey,
					fromWireForm(saved.workflow) ?? { name, variables: [], steps: [] },
					saved.version.version_id,
				);
			useEditorStore.setState({ conflict: false });
		},
		onError: (error) => {
			if (error instanceof SaveConflictError) {
				useEditorStore.setState({ conflict: true });
				return;
			}
			toast.add({
				title: t`Could not save the workflow`,
				description: readProblemText(error) ?? noAnswer,
				type: "error",
			});
		},
	});

	const start = useMutation({
		mutationFn: async (
			request: RunRequest & { values?: Record<string, unknown> },
		) => {
			const saved =
				isDirty || stored === undefined
					? (await save.mutateAsync()).saved
					: stored;
			const missing = (saved.workflow?.variables ?? []).filter(
				(variable) =>
					variable.default === undefined &&
					request.values?.[variable.name] === undefined,
			);
			if (request.askValues || missing.length > 0) {
				if (request.values === undefined) {
					useEditorStore.setState({
						runRequest: { ...request, askValues: true },
					});
					return undefined;
				}
			}
			return createWorkflowRun(
				project,
				saved.name,
				{
					...(request.values !== undefined && { values: request.values }),
					...(request.upTo !== undefined && { up_to: request.upTo }),
					...(request.fromStepKey !== undefined && {
						from_step_key: request.fromStepKey,
						from_run_id: request.fromRunId,
					}),
				},
				{ headers: { "If-Match": `"${saved.version.version_id}"` } },
			);
		},
		onSuccess: (run) => {
			if (run === undefined) return;
			useEditorStore.getState().showRun(undefined);
			useEditorStore.setState({ runRequest: undefined });
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowRunsQueryKey(project),
			});
		},
		onError: (error) => {
			if (error instanceof SaveConflictError) return;
			if (error instanceof ApiError && error.status === 409) {
				toast.add({
					title: t`A run of this workflow is in progress`,
					description: t`Wait for it to end, or cancel it, and run again.`,
					type: "error",
				});
				return;
			}
			if (save.isError) return;
			toast.add({
				title: t`Could not start the run`,
				description: readProblemText(error) ?? noAnswer,
				type: "error",
			});
		},
	});

	const cancel = useMutation({
		mutationFn: () =>
			liveRunId === undefined
				? Promise.resolve(undefined)
				: cancelWorkflowRun(liveRunId),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: getListWorkflowRunsQueryKey(project),
			}),
		onError: (error) =>
			toast.add({
				title: t`Could not cancel the run`,
				description: readProblemText(error) ?? noAnswer,
				type: "error",
			}),
	});

	return {
		save: () => {
			if (refusal) return;
			save.mutate();
		},
		start: (request: RunRequest & { values?: Record<string, unknown> }) => {
			if (refusal) {
				toast.add({
					title: t`Fix the problem before you run`,
					description: refusal.message,
					type: "error",
				});
				return;
			}
			start.mutate(request);
		},
		cancel: () => cancel.mutate(),
		isSaving: save.isPending,
		isStarting: start.isPending,
		isCancelling: cancel.isPending,
	};
}
