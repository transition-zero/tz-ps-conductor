import { useLingui } from "@lingui/react/macro";
import {
	useIsMutating,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	createWorkflow,
	getGetWorkflowQueryKey,
	getGetWorkflowQueryOptions,
	getListWorkflowVersionsQueryKey,
	getSaveWorkflowMutationKey,
	saveWorkflow,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useCallback, useMemo } from "react";
import {
	type PlaceableError,
	placeProblem,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import {
	historyKey,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export const saveMutationKey = (project: string, name: string) => [
	...getSaveWorkflowMutationKey(),
	project,
	name,
];

const INVALID_WORKFLOW = "/problems/invalid-workflow";

interface Sending {
	form: WorkflowForm;
	text: string;
	edits: number;
}

/**
 * Save version for the editor's route: creates a workflow never saved, or stores a new
 * version of a stored one over the version its edits build on. A save refused as stale
 * re-reads the workflow, which raises the newer-version banner.
 */
export function useSaveWorkflow(): {
	save: () => void;
	isSaving: boolean;
	saveProblems: WorkflowProblem[];
} {
	const { t } = useLingui();
	const { project, workflow } = routeApi.useParams();
	const opens = routeApi.useRouteContext({
		select: (context) => context.opens,
	});
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const key = historyKey(project, workflow, opens);
	const mutationKey = saveMutationKey(project, workflow);
	const isSaving = useIsMutating({ mutationKey }) > 0;
	const refuse = (description: string) =>
		toast.add({
			title: t`Could not save the workflow`,
			description,
			type: "error",
		});
	const noAnswer = t`The server did not answer. Your changes are kept in this browser.`;
	const mutation = useMutation({
		mutationKey,
		mutationFn: async (
			sending: Sending,
		): Promise<{ saved: StoredWorkflow; sending: Sending }> => {
			const stored = queryClient.getQueryData<StoredWorkflow>(
				getGetWorkflowQueryKey(project, workflow),
			);
			const draft = workflowDraftOf(
				useWorkflowDrafts.getState().drafts,
				project,
				workflow,
				opens,
			);
			const saved =
				opens === "draft" || stored === undefined
					? await createWorkflow(project, {
							title: sending.form.name,
							workflow: sending.form,
						})
					: await saveWorkflow(
							project,
							workflow,
							{
								title: stored.version.title,
								description: stored.version.description ?? "",
								workflow: sending.form,
							},
							{
								headers: {
									"If-Match": `"${draft?.baseVersionId ?? stored.version.version_id}"`,
								},
							},
						);
			return { saved, sending };
		},
		onSuccess: async ({ saved, sending }) => {
			queryClient.setQueryData(
				getGetWorkflowQueryKey(project, saved.name),
				saved,
			);
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowsQueryKey(project),
			});
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowVersionsQueryKey(project, saved.name),
			});
			await useWorkflowDrafts
				.getState()
				.markSaved(
					project,
					saved.name,
					opens,
					sending,
					saved.version.version_id,
				);
			useWorkflowSaved
				.getState()
				.setNumber(project, saved.name, saved.version.version_number);
			if (opens === "draft")
				await navigate({
					to: ".",
					search: (previous) => ({ ...previous, draft: undefined }),
					replace: true,
				});
		},
		onError: async (error, sending) => {
			if (error instanceof ApiError && error.status === 412) {
				try {
					await queryClient.fetchQuery({
						...getGetWorkflowQueryOptions(project, workflow),
						staleTime: 0,
					});
					return;
				} catch {}
			}
			const problem = problemOf(error);
			if (problem?.type === INVALID_WORKFLOW && problem.errors !== undefined)
				useWorkflowSaved.setState(({ refused }) => ({
					refused: {
						...refused,
						[key]: {
							text: sending.text,
							errors: problem.errors as PlaceableError[],
						},
					},
				}));
			refuse(problem?.detail ?? noAnswer);
		},
	});
	const save = useCallback(() => {
		const draft = workflowDraftOf(
			useWorkflowDrafts.getState().drafts,
			project,
			workflow,
			opens,
		);
		if (draft === undefined) return;
		mutation.mutate({
			form: draft.form,
			text: JSON.stringify(draft.form),
			edits: draft.edits,
		});
	}, [project, workflow, opens, mutation.mutate]);
	const form = useWorkflowDrafts(
		(state) => workflowDraftOf(state.drafts, project, workflow, opens)?.form,
	);
	const refused = useWorkflowSaved((state) =>
		Object.hasOwn(state.refused, key) ? state.refused[key] : undefined,
	);
	const saveProblems = useMemo(
		() =>
			form === undefined ||
			refused === undefined ||
			JSON.stringify(form) !== refused.text
				? []
				: refused.errors.map((error) => placeProblem(error, form, "save")),
		[form, refused],
	);
	return { save, isSaving, saveProblems };
}
