import { useLingui } from "@lingui/react/macro";
import {
	useIsMutating,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { getRouteApi, useMatchRoute, useRouter } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	createWorkflow,
	getGetWorkflowQueryKey,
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
	type SentDraft,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import {
	inOrder,
	storedWorkflowQueryOptions,
} from "@/features/workflows/utils";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export const saveMutationKey = (project: string, name: string) => [
	...getSaveWorkflowMutationKey(),
	project,
	name,
];

const INVALID_WORKFLOW = "/problems/invalid-workflow";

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
	const matchRoute = useMatchRoute();
	const router = useRouter();
	const key = historyKey(project, workflow, opens);
	const mutationKey = saveMutationKey(project, workflow);
	const isSaving = useIsMutating({ mutationKey }) > 0;
	const refuse = (description: string) =>
		toast.add({
			title: t`Could not save the workflow`,
			description,
			type: "error",
		});
	const mutation = useMutation({
		mutationKey,
		mutationFn: async (
			sending: SentDraft,
		): Promise<{ saved: StoredWorkflow; sending: SentDraft }> => {
			const stored = queryClient.getQueryData<StoredWorkflow>(
				getGetWorkflowQueryKey(project, workflow),
			);
			const saved = await inOrder(() =>
				opens === "draft" || stored === undefined
					? createWorkflow(project, {
							title: sending.form.name,
							workflow: sending.form,
						})
					: saveWorkflow(
							project,
							workflow,
							{
								title: stored.version.title,
								description: stored.version.description ?? "",
								workflow: sending.form,
							},
							{
								headers: {
									"If-Match": `"${sending.baseVersionId ?? stored.version.version_id}"`,
								},
							},
						),
			);
			return { saved, sending };
		},
		// The server holds the save whatever happens here: nothing below may fail it.
		onSuccess: async ({ saved, sending }) => {
			queryClient.setQueryData(
				getGetWorkflowQueryKey(project, workflow),
				saved,
			);
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowsQueryKey(project),
			});
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowVersionsQueryKey(project, workflow),
			});
			useWorkflowSaved.getState().settle(key);
			const params = { project, workflow };
			const to = "/projects/$project/workflows/$workflow";
			// Without `pending`, a navigation still loading matches the page it leaves.
			const pending = router.state.status === "pending";
			// Saved is said only in the editor the save came from, which forgets it on leaving.
			if (matchRoute({ to, params, pending }))
				useWorkflowSaved.getState().setSaved(project, workflow, {
					id: saved.version.version_id,
					number: saved.version.version_number,
				});
			// The draft's editor stays until the edits made meanwhile are moved, so none can
			// land in the stored slot first and leave the draft unmoved. Recorded wherever the
			// user is, so an editor reopened on the draft while they move follows it too.
			const { handOver, endHandover } = useWorkflowSaved.getState();
			if (opens === "draft") handOver(project, workflow, "moving");
			await useWorkflowDrafts
				.getState()
				.markSaved(project, workflow, opens, sending, saved.version.version_id)
				.catch(() => undefined);
			if (opens !== "draft") return;
			const draft = { to, params, search: { draft: true } };
			// The draft's editor stays shown while a navigation away from it loads.
			const hasEditor =
				matchRoute(draft) ||
				matchRoute({ ...draft, pending: router.state.status === "pending" });
			if (hasEditor) handOver(project, workflow, "moved");
			else endHandover(project, workflow);
		},
		onError: async (error, sending) => {
			if (error instanceof ApiError && error.status === 412) {
				try {
					// A read under way may have started before the save that made this one stale.
					await queryClient.cancelQueries({
						queryKey: getGetWorkflowQueryKey(project, workflow),
						exact: true,
					});
					const fetched = await queryClient.fetchQuery({
						...storedWorkflowQueryOptions(project, workflow),
						staleTime: 0,
					});
					// The cache keeps a newer version written while this was read over its answer.
					const read =
						queryClient.getQueryData<StoredWorkflow>(
							getGetWorkflowQueryKey(project, workflow),
						) ?? fetched;
					if (sending.baseVersionId !== undefined)
						useWorkflowSaved
							.getState()
							.setNewer(
								project,
								workflow,
								sending.baseVersionId,
								read.version.version_id,
							);
					return;
				} catch {}
			}
			const problem = problemOf(error);
			if (problem?.type === INVALID_WORKFLOW && problem.errors !== undefined)
				useWorkflowSaved.setState(({ refused }) => ({
					refused: {
						...refused,
						[key]: {
							revision: sending.revision,
							errors: problem.errors as PlaceableError[],
						},
					},
				}));
			if (typeof problem?.detail === "string") {
				refuse(problem.detail);
				return;
			}
			const isKept = await useWorkflowDrafts
				.getState()
				.flush()
				.catch(() => false);
			refuse(
				isKept
					? t`The server did not answer. Your changes are kept in this browser.`
					: t`The server did not answer.`,
			);
		},
	});
	const save = useCallback(() => {
		const sending = useWorkflowDrafts
			.getState()
			.sending(project, workflow, opens);
		if (sending !== undefined) mutation.mutate(sending);
	}, [project, workflow, opens, mutation.mutate]);
	const form = useWorkflowDrafts(
		(state) => workflowDraftOf(state.drafts, project, workflow, opens)?.form,
	);
	const revision = useWorkflowDrafts((state) =>
		Object.hasOwn(state.revisions, key)
			? state.revisions[key]?.last
			: undefined,
	);
	const refused = useWorkflowSaved((state) =>
		Object.hasOwn(state.refused, key) ? state.refused[key] : undefined,
	);
	const saveProblems = useMemo(
		() =>
			form === undefined ||
			refused === undefined ||
			revision !== refused.revision
				? []
				: refused.errors.map((error) => placeProblem(error, form, "save")),
		[form, refused, revision],
	);
	return { save, isSaving, saveProblems };
}
